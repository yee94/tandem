"""Exercise device access over a slow, distant relay with disposable identities.

A shaping proxy sits between the accessing device and the coordinator. Set
TANDEM_CLIENT or TANDEM_HOST to an older binary to compare or check compatibility.
macOS only. TANDEM_TEST_TRANSIT=1 adds a third device with visible interfaces.
Use TANDEM_TEST_TRANSIT=legacy to check fallback with an older participant.
"""
import collections
import contextlib
import http.server
import os
import pathlib
import select
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time

build = pathlib.Path(__file__).resolve().parents[1] / 'build'
binaries = {'Alice': os.environ.get('TANDEM_CLIENT', build / 'tandem'),
            'Bob': os.environ.get('TANDEM_HOST', build / 'tandem'),
            'admin': build / 'tandem'}
if os.environ.get('TANDEM_TEST_TRANSIT'):
    binaries['Carol'] = os.environ.get('TANDEM_RELAY', binaries['Bob'])
HIDE_LAN = b"""
#include <ifaddrs.h>
#include <stdlib.h>
#include <errno.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <string.h>
static int limited(int fd, const struct sockaddr *a, socklen_t n) {
    if (getenv("TANDEM_TEST_TRANSIT") && !strcmp(getenv("TANDEM_TEST_TRANSIT"),"mixed") &&
        getenv("TANDEM_HOSTNAME") && !strcmp(getenv("TANDEM_HOSTNAME"),"Alice") &&
        (a->sa_family == AF_INET6 || (a->sa_family == AF_INET &&
        (ntohl(((const struct sockaddr_in *)a)->sin_addr.s_addr)>>24) != 127))) {
        errno=ENETUNREACH; return -1;
    }
    return connect(fd,a,n);
}
__attribute__((used, section("__DATA,__interpose"))) static struct { void *a, *b; } dial_hook = { (void *)limited, (void *)connect };
static int none(struct ifaddrs **list) { *list = 0; return 0; }
__attribute__((used, section("__DATA,__interpose"))) static struct { void *a, *b; } hook = { (void *)none, (void *)getifaddrs };
"""
RATE = int(os.environ.get('SLOW_RATE', 12000))
DELAY = float(os.environ.get('SLOW_DELAY', .085))
SECONDS = float(os.environ.get('SLOW_SECONDS', 30))


class Authority(http.server.BaseHTTPRequestHandler):
    down = False

    def do_POST(self):
        size = self.headers['Content-Length']
        body = self.rfile.read(int(size))
        if self.down:
            self.send_error(503)
            return
        reply = subprocess.check_output([build / 'authority.cgi'], input=body,
                                        env=dict(env, REQUEST_METHOD='POST', CONTENT_LENGTH=size))
        self.send_response(int(reply.split()[1]))
        self.end_headers()
        self.wfile.write(reply.split(b'\r\n\r\n')[1])

    def log_message(self, *_):
        pass


class Service(socketserver.BaseRequestHandler):
    """One request byte selects a reply: e echoes 100 bytes, b streams until closed."""
    def handle(self):
        with contextlib.suppress(OSError):
            kind = self.request.recv(1)
            if kind == b'e':
                self.request.sendall(b'e' * 100)
            if kind == b'h':
                while chunk := self.request.recv(8192):
                    self.request.sendall(chunk)
            while kind == b'b':
                self.request.sendall(bytes(65536))


class Shaper:
    """Forward TCP with a one-way delay and a shared rate towards the client."""
    def __init__(self, target):
        self.target, self.rate, self.free, self.lock = target, None, 0, threading.Lock()
        self.listener = socket.create_server(('127.0.0.1', 0), backlog=64)
        self.port = self.listener.getsockname()[1]
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            client = self.listener.accept()[0]
            server = socket.create_connection(self.target)
            for src, dst, shaped in [(client, server, False), (server, client, True)]:
                src.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
                dst.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                threading.Thread(target=self.pipe, args=(src, dst, shaped), daemon=True).start()

    def pipe(self, src, dst, shaped):
        queue, ready = collections.deque(), threading.Condition()

        def drain():
            while True:
                with ready:
                    while not queue:
                        ready.wait()
                    due, data = queue.popleft()
                    ready.notify_all()
                time.sleep(max(0, due - time.monotonic()))
                with contextlib.suppress(OSError):
                    if not data:
                        dst.shutdown(socket.SHUT_WR)
                        return
                    dst.sendall(data)
        threading.Thread(target=drain, daemon=True).start()
        while True:
            try:
                data = src.recv(1400)
            except OSError:
                data = b''
            due = time.monotonic()
            if shaped and self.rate:
                with self.lock:
                    self.free = due = max(self.free, due) + len(data) / self.rate
                time.sleep(max(0, due - time.monotonic()))
            with ready:
                queue.append((due + DELAY, data))
                ready.notify_all()
            if not data:
                return


def listen(handler):
    server = stack.enter_context(socketserver.ThreadingTCPServer(('127.0.0.1', 0), handler))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)
    return server.server_address[1]


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def run(host, *args, data=None, job=False):
    options = dict(env=dict(env, HOME=str(base / host), TANDEM_HOSTNAME=host), stdout=subprocess.PIPE)
    cmd = [binaries[host], *args]
    if not job:
        return subprocess.run(cmd, input=data, check=True, timeout=10, **options).stdout.decode().strip()
    child = subprocess.Popen(cmd, stdin=subprocess.PIPE, **options)
    stack.callback(child.wait, 5)
    stack.callback(child.terminate)
    return child


def connect(timeout):
    sock = stack.enter_context(socket.create_connection(('127.0.0.1', proxy), timeout))
    sock.sendall(b'\5\1\0')
    assert sock.recv(2) == b'\5\0'
    sock.sendall(b'\5\1\0\3\x0abob.tandem' + service.to_bytes(2, 'big'))
    reply = sock.recv(10)
    if reply[:2] != b'\5\0':
        raise OSError(f'SOCKS {reply!r}')
    return sock


def echo():
    start = time.monotonic()
    try:
        with connect(20) as sock:
            sock.sendall(b'e')
            size = 0
            while size < 100:
                part = sock.recv(200)
                if not part:
                    raise OSError('closed')
                size += len(part)
        return time.monotonic() - start
    except OSError as error:
        print(f'request failed after {time.monotonic()-start:.1f}s: {error}', flush=True)


def sample(seconds):
    until, times, failed = time.monotonic() + seconds, [], 0
    while time.monotonic() < until:
        took = echo()
        if took is None:
            failed += 1
        else:
            times.append(took)
        time.sleep(.3)
    times.sort()
    return times, failed


def report(name, times, failed):
    middle = f'median {times[len(times)//2]*1000:.0f} ms, max {times[-1]*1000:.0f} ms' if times else 'no reply'
    print(f'{name}: {len(times)} ok, {failed} failed, {middle}', flush=True)


with contextlib.ExitStack() as stack:
    base = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
    for name in binaries:
        (base / name).mkdir()
    endpoint = f'127.0.0.1:{free_port()}'
    env = dict(os.environ, TANDEM_SERVER_DIR=str(base / 'registry'), TANDEM_LINK_ADDR=endpoint,
               NO_PROXY='*', no_proxy='*', TANDEM_SYSTEM_DOMAINS='0')
    library = base / 'hide_lan.dylib'
    subprocess.run(['cc', '-dynamiclib', '-x', 'c', '-', '-o', library], input=HIDE_LAN, check=True)
    env['DYLD_INSERT_LIBRARIES'] = str(library)
    account, service = listen(Authority), listen(Service)
    pin = run('admin', 'server', 'init')
    login = run('Alice', 'account', 'keygen', 'lab', f'http://127.0.0.1:{account}/account', pin).encode()
    run('admin', 'server', 'create', 'lab', run('Alice', 'account', 'public', data=login))
    for host in ('Alice', 'Bob'):
        run(host, 'login', data=login)
    run('Alice', 'approve', run('Bob', 'identity'))
    assert run('Bob', 'whoami') == 'lab'
    run('admin', 'link', 'serve', endpoint, job=True)
    time.sleep(.5)
    if 'Carol' in binaries:
        # Only Carol advertises interfaces. Alice and Bob must both dial in.
        del env['DYLD_INSERT_LIBRARIES']
        run('Carol', 'login', data=login)
        run('Alice', 'approve', run('Carol', 'identity'))
        assert run('Carol', 'whoami') == 'lab'
        env['TANDEM_SOCKS_PORT'] = str(free_port())
        relay = run('Carol', 'link', 'up', '--attached', job=True)
        assert relay.stdout.readline().strip() == b'ready'
        env['DYLD_INSERT_LIBRARIES'] = str(library)
    shaper = Shaper(('127.0.0.1', int(endpoint.split(':')[1])))
    mixed = os.environ.get('TANDEM_TEST_TRANSIT') == 'mixed'
    env['TANDEM_SOCKS_PORT'] = str(free_port())
    if mixed:
        env['TANDEM_LINK_ADDR'] = f'127.0.0.1:{shaper.port}'
    run('Bob', 'link', 'up', '--attached', job=True)
    proxy = free_port()
    env.update(TANDEM_SOCKS_PORT=str(proxy), TANDEM_LINK_ADDR=endpoint if mixed else f'127.0.0.1:{shaper.port}')
    client = run('Alice', 'link', 'up', '--attached', *(['--live'] if mixed else []), job=True)
    assert client.stdout.readline().strip() == b'ready'
    until = time.monotonic() + 20
    while echo() is None:
        assert time.monotonic() < until, 'device never became reachable'

    if 'Carol' in binaries:
        held = connect(8)
        if mixed:
            held.sendall(b'h')
            reader = held.makefile('rb')
            def verify_stream(i):
                payload = i.to_bytes(4, 'big') + bytes(range(256)) * 8
                held.sendall(payload)
                assert reader.read(len(payload)) == payload
            for i in range(8):
                verify_stream(i)
        times, failed = sample(8)
        report('device relay', times, failed)
        assert not failed and len(times) >= 3
        if os.environ['TANDEM_TEST_TRANSIT'] == 'legacy':
            assert times[0] >= DELAY, times
        else:
            assert times[len(times)//2] < DELAY, times
        if mixed:
            assert select.select([client.stdout], [], [], 3)[0], 'no live samples'
            rows = os.read(client.stdout.fileno(), 8192).decode().splitlines()
            assert any(' transfer transit ' in r and int(r.split()[5]) > 0 for r in rows), rows
            assert ' transfer ' not in run('Alice', 'traffic')
        relay.terminate()
        relay.wait(5)
        if mixed:
            for i in range(8, 12):
                verify_stream(i)
        else:
            held.sendall(b'e')
            assert held.makefile('rb').read(100) == b'e' * 100
        times, failed = sample(3)
        report('after relay exit', times, failed)
        assert not failed and times[0] >= DELAY, times
        sys.exit(0)

    times, failed = sample(5)
    report('idle', times, failed)
    broken = failed

    # A 64 KiB record needs over four seconds at the default rate.
    shaper.rate = RATE
    bulk, received, alive = connect(20), [0], [True]

    def download():
        try:
            while data := bulk.recv(65536):
                received[0] += len(data)
        except OSError:
            pass
        alive[0] = False
    bulk.settimeout(None)
    bulk.sendall(b'b')
    threading.Thread(target=download, daemon=True).start()
    times, failed = sample(SECONDS)
    report(f'during a download at {RATE} B/s', times, failed)
    print(f'download: {received[0]} bytes, {"still running" if alive[0] else "DROPPED"}', flush=True)
    broken += failed + (not alive[0])

    # Losing the account directory briefly must not end verified sessions.
    shaper.rate = None
    # Let the congested queue drain first.
    until = time.monotonic() + 30
    while echo() is None:
        assert time.monotonic() < until, 'device did not recover'
    keep = connect(20)
    Authority.down = True
    time.sleep(32)
    try:
        keep.sendall(b'e')
        survived = keep.recv(100) != b''
    except OSError:
        survived = False
    Authority.down = False
    print('directory outage:', 'session survived' if survived else 'DROPPED', flush=True)
    broken += not survived
    with contextlib.suppress(OSError):
        bulk.shutdown(socket.SHUT_RDWR)
sys.exit(bool(broken))
