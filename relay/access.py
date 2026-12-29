"""Run against locally built tandem and authority.cgi with disposable identities."""
import contextlib
import http.server
import os
import pathlib
import socket
import socketserver
import subprocess
import tempfile
import threading

build = pathlib.Path(__file__).resolve().parents[1] / 'build'


class Authority(http.server.BaseHTTPRequestHandler):
    drop_reply = False

    def do_POST(self):
        size = self.headers['Content-Length']
        reply = subprocess.check_output([build / 'authority.cgi'], input=self.rfile.read(int(size)),
                                        env=dict(env, REQUEST_METHOD='POST', CONTENT_LENGTH=size))
        if self.drop_reply:
            self.send_error(503)
            return
        self.send_response(int(reply.split()[1]))
        self.end_headers()
        self.wfile.write(reply.split(b'\r\n\r\n')[1])

    def log_message(self, *_):
        pass


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.sendall(str(self.server.server_address[1]).encode() + b'\n')
        while data := self.request.recv(65536):
            self.request.sendall(data)


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.headers['Host'].lower() == f'bob.tandem:{self.server.server_address[1]}'
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b'<title>Tandem HTTP fixture</title>')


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
    cmd = [build / 'tandem', *args]
    if not job:
        return subprocess.run(cmd, input=data, check=True, timeout=10, **options).stdout.decode().strip()
    child = subprocess.Popen(cmd, stdin=subprocess.PIPE, **options)
    stack.callback(child.wait, 5)
    stack.callback(child.terminate)
    return child


def connect(name, port, status=0):
    sock = stack.enter_context(socket.create_connection(('127.0.0.1', proxy), 8))
    stream = stack.enter_context(sock.makefile('rb'))
    sock.sendall(bytes([5, 1, 0]))
    assert stream.read(2) == bytes([5, 0])
    sock.sendall(bytes([5, 1, 0, 3, len(name)]) + name.encode() + port.to_bytes(2, 'big'))
    assert stream.read(10)[:2] == bytes([5, status])
    if not status:
        assert stream.readline() == f'{port}\n'.encode()
    return sock, stream


with contextlib.ExitStack() as stack:
    base = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
    for name in ('Alice', 'Bob', 'admin'):
        (base / name).mkdir()
    endpoint = f'127.0.0.1:{free_port()}'
    env = dict(os.environ, TANDEM_SERVER_DIR=str(base / 'registry'), TANDEM_LINK_ADDR=endpoint,
               NO_PROXY='*', no_proxy='*')
    account = listen(Authority)
    ports = [listen(Echo), listen(Echo)]
    run('admin', 'server', 'init')
    login = run('admin', 'server', 'create', 'lab', 'https://example.org/account')
    line = (login.replace('https://example.org', f'http://127.0.0.1:{account}') + '\n').encode()
    for name in ('Alice', 'Bob'):
        run(name, 'login', data=line)
    bob = run('Bob', 'identity')
    Authority.drop_reply = True
    try:
        run('Bob', 'logout')
        raise AssertionError('logout succeeded without a signed reply')
    except subprocess.CalledProcessError:
        pass
    finally:
        Authority.drop_reply = False
    assert run('Bob', 'settings') and 'leave' in run('Bob', 'traffic')
    assert not run('Alice', 'discover')
    run('Bob', 'logout')
    assert not run('Alice', 'discover') and not run('Bob', 'settings')
    run('Bob', 'login', data=line)
    assert run('Alice', 'discover') == 'ready ' + bob
    assert 'bob.tandem ' + bob in run('Alice', 'domain', 'machines').splitlines()
    run('admin', 'link', 'serve', endpoint, job=True)
    env["TANDEM_SOCKS_PORT"] = str(free_port())
    run('Bob', 'link', 'up', '--attached', '--no-udp', job=True)
    proxy = free_port()
    env['TANDEM_SOCKS_PORT'] = str(proxy)
    client = run('Alice', 'link', 'up', '--attached', job=True)
    assert client.stdout.readline() == b'ready\n'
    connect('other.tandem', ports[0], 2)
    connect('bob.tandem', free_port(), 5)
    streams = [connect('BOB.TANDEM', port) for port in ports]
    mapping = run('Alice', 'link', 'access', 'bob.tandem', str(ports[0]), job=True)
    route = None
    for line in mapping.stdout:
        if line.strip() in (b'lan', b'ipv6', b'udp', b'relay'):
            route = line.strip().decode()
        if line.startswith(b'local '):
            if env.get('TANDEM_EXPECT_ROUTE'):
                assert route == env['TANDEM_EXPECT_ROUTE'], route
                print('Authenticated path:', route, flush=True)
            local = stack.enter_context(socket.create_connection(('127.0.0.1', int(line.split()[1])), 8))
            assert local.recv(32).strip() == str(ports[0]).encode()
            break
    else:
        raise AssertionError('access while SOCKS is active failed')
    for sock, stream in streams:
        data = os.urandom(70000)
        sock.sendall(data)
        assert stream.read(len(data)) == data
    if env.get('TANDEM_WEB_TEST'):
        url = f'http://bob.tandem:{listen(Page)}/'
        subprocess.run([build / 'web-test', url], env=env, check=True, timeout=20)
    run('admin', 'server', 'remove', 'lab', bob)
    assert not run('Alice', 'discover')
    for sock, stream in streams:
        sock.settimeout(22)
        assert stream.read(1) == b''
    print('Two TCP services, invalid domain, closed port and active revocation passed')
