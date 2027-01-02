"""Run python3 mobile/tests/connect.py after the CLI and authority.cgi build.
macOS builds a disposable CLI with a deterministic screen device, never capturing the desktop.
"""
import contextlib
import ctypes as c
import hashlib
import http.server
import os
from pathlib import Path
import select
import shutil
import socket
import socketserver
import struct
import subprocess as sp
import sys
import tempfile
import threading
import time

root = Path(__file__).resolve().parents[2]
build = root / 'build'


def screen_cli():
    for name in ('cli', 'embedded', 'i18n', 'routes', 'lab/record', 'transport', 'desktop', 'web', 'updater', 'mobile/core'):
        shutil.copytree(root/name, base/name, ignore=shutil.ignore_patterns('*.a', 'build'))
    for name in ('workspace.blood', 'package.lock'):
        shutil.copy(root/name, base/name)
    native = base/'cli/native'
    shutil.copy(root/'cli/native/libsodium.a', native)
    sp.check_call(['cc', '-c', root/'mobile/tests/connect_screen.c', '-o', base/'screen.o'])
    sp.check_call(['ar', 'rcs', native/'libscreen.a', base/'screen.o'])
    blood = shutil.which('blood') or Path.home()/'.blood/bin/blood'
    sp.check_call([blood, 'build', 'tandem.main', '-o', base/'host'], cwd=base/'cli')
    return base/'host'


class Authority(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = self.headers['Content-Length']
        data = sp.check_output([build/'authority.cgi'], input=self.rfile.read(int(n)),
                               env=dict(env, REQUEST_METHOD='POST', CONTENT_LENGTH=n))
        self.send_response(int(data.split()[1]))
        self.end_headers()
        self.wfile.write(data.split(b'\r\n\r\n', 1)[1])

    def log_message(self, *_):
        pass


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(65536):
            self.request.sendall(data)


def listen(handler):
    server = stack.enter_context(socketserver.ThreadingTCPServer(('127.0.0.1', 0), handler))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)
    return server.server_address[1]


def run(name, *args, data=None, job=False, cli=build/'tandem'):
    options = dict(env=dict(env, HOME=str(base/name), TANDEM_HOSTNAME=name))
    if not job:
        return sp.check_output([cli, *args], input=data, timeout=10, **options).decode().strip()
    proc = sp.Popen([cli, *args], stdout=sp.PIPE, bufsize=0, **options)
    stack.callback(proc.wait, 5)
    stack.callback(proc.terminate)
    return proc


def line(proc):
    assert select.select([proc.stdout], [], [], 8)[0], 'CLI timeout'
    return proc.stdout.readline().strip()


def connect(config, port, lease=20):
    fd = lib.td_connect(config, bob, port, int(time.time())+lease)
    assert fd >= 0
    s = stack.enter_context(socket.socket(fileno=fd))
    s.settimeout(8)
    return s


def read(s, n):
    b = bytearray()
    while len(b)<n:
        chunk = s.recv(n-len(b))
        assert chunk, f'EOF after {len(b)} bytes'
        b.extend(chunk)
    return b


with contextlib.ExitStack() as stack:
    base = Path(stack.enter_context(tempfile.TemporaryDirectory()))
    host = screen_cli() if sys.platform == 'darwin' else build/'tandem'
    blood = shutil.which('blood') or str(Path.home()/'.blood/bin/blood')
    core_lib = base/'libtandem_mobile_core.a'
    sp.check_call([blood, 'build', 'tandem_mobile_core', '--emit', 'staticlib', '--rt-prefix', 'td_mob_rt', '--release', '-o', core_lib], cwd=root)
    flags = sp.check_output(['pkg-config', '--cflags', '--libs', 'libsodium']).decode().split()
    sp.check_call(['cc', '-shared', '-fPIC', '-Wall', '-Wextra', '-Werror', '-pthread',
                   '-I', root/'mobile/native',
                   root/'mobile/tests/connect_fault.c', core_lib, *flags, '-o', base/'connect.so'])
    lib = c.CDLL(str(base/'connect.so'))
    lib.td_connect.argtypes = [c.c_char_p, c.c_char_p, c.c_int, c.c_int64]
    lib.td_refresh.argtypes = [c.c_char_p, c.c_int64]
    lib.td_refresh.restype = None
    lib.drop_next_record.restype = None
    lib.disable_lan.restype = None
    for name in ('Alice', 'Bob', 'admin'):
        (base/name).mkdir()
    with socket.socket() as tmp:
        tmp.bind(('127.0.0.1', 0))
        addr = f'127.0.0.1:{tmp.getsockname()[1]}'
    env = dict(os.environ, TANDEM_SERVER_DIR=str(base/'registry'), TANDEM_LINK_ADDR=addr,
               NO_PROXY='*', no_proxy='*', TANDEM_SYSTEM_DOMAINS='0')
    authority, port = listen(Authority), listen(Echo)
    pin = run('admin', 'server', 'init')
    login = run('Alice', 'account', 'keygen', 'lab', 'https://example.org/account', pin)
    public = run('Alice', 'account', 'public', data=login.encode())
    run('admin', 'server', 'create', 'lab', public)
    login = (login.replace('https://example.org', f'http://127.0.0.1:{authority}')+'\n').encode()
    assert run('Alice', 'login', data=login)=='lab'
    assert run('Bob', 'login', data=login)=='pending lab'
    alice, bob = run('Alice','identity'), run('Bob','identity').encode()
    run('Alice', 'approve', bob)
    assert run('Bob', 'whoami')=='lab'
    home = base/'Alice/.tandem'
    seed = (home/'identity').read_bytes().hex()
    _, _, account, issuer, _, anchor = (home/'login').read_text().split()
    head = '\t'.join([addr,pin,account,issuer,anchor,alice,seed,'relay']).encode()
    config = head+b'\n'+bob+b'\n'
    registry = base/'registry'
    grants = [row for row in (registry/f'admission-lab-{issuer}').read_text().splitlines() if row.startswith('allow ')]
    for row in (registry/'accounts').read_text().splitlines():
        peer = row.split()[1]
        cert = (registry/f'cert-{peer[4:68]}').read_text()
        grants.append(f'join {peer} {cert}')
    digest = hashlib.blake2b('\n'.join(grants).encode(),digest_size=32).hexdigest().encode()
    packet = c.create_string_buffer(2048)
    n = lib.td_lease(config,digest,packet,None)
    assert 0 < n <= 1024
    reply = sp.check_output([build/'authority.cgi'],input=packet.raw[1024:1024+n],
                            env=dict(env, REQUEST_METHOD='POST', CONTENT_LENGTH=str(n))).split(b'\r\n\r\n')[1]
    assert lib.td_lease(config,digest,packet,reply)==1
    assert lib.td_lease(config,b'0'*64,packet,reply)==0
    assert lib.td_lease(config,digest,packet,None)>0 and lib.td_lease(config,digest,packet,reply)==0
    print('background lease signature, directory change and replay rejection passed')
    now = int(time.time())
    for bad in (head, config.replace(seed.encode(),b'0'*64), config.replace(bob,alice.encode()),
                config.replace(addr.encode(),b'bad:65536')):
        assert lib.td_connect(bad,bob,port,now+10)==-1
    assert lib.td_connect(config,bob,port,now)==-1
    run('admin','link','serve',addr,job=True)

    def share():
        proc = run('Bob','link','host',alice,job=True,cli=host)
        assert line(proc)==b'waiting'
        return proc

    from vpn_http import verify_http
    verify_http(lib, listen, share, config, bob)
    share()
    assert connect(config.replace(b'\tlab\t',b'\twrong\t'),port).recv(1)==b''
    active = []
    for _ in range(2):
        proc = share()
        s = connect(config,port)
        payload = os.urandom(130000)
        s.sendall(payload)
        assert read(s,len(payload))==payload
        assert line(proc)==b'relay'
        active.append(s)
    lib.td_refresh(config,int(time.time())+10)
    for s in active:
        s.sendall(b'ping')
        assert read(s,4)==b'ping'
    lib.td_refresh(head,int(time.time())+10)
    assert all(s.recv(1)==b'' for s in active)
    print('relay, signed identity, concurrency and peer removal passed')
    if sys.platform=='darwin':
        share()
        s = connect(config,0)
        s.sendall(struct.pack('<I4BIII B',12,10,0,1,0,1280,720,1,17))
        assert read(s,4)==struct.pack('<I',524289)
        assert read(s,524289)==b'\x01\xff\xd8'+b'*'*524286
        s.sendall(struct.pack('<IB',1,17))
        assert read(s,4)==struct.pack('<I',22)
        frame = read(s,22)
        assert frame[15:17] == bytes([1,0xa3]) and frame[17:] == b'\x00\x00\x00\x01\x67'
        s.close()
        print('screen-v1 viewport, input and fragmented frame passed')
        env['TD_TEST_DESKTOP_PAIR'] = '1'
        for flags in ([], ['--udp']):
            sender = run('Bob','link','host',alice,*flags,job=True,cli=host)
            assert line(sender) == b'waiting'
            viewer = run('Alice','link','desktop',bob,*flags,job=True,cli=host)
            for _ in range(10):
                event = line(viewer)
                assert event, 'desktop closed before input confirmation'
                if event == b'pair-ok':
                    break
            else:
                raise AssertionError('no desktop input confirmation')
            viewer.terminate()
            viewer.wait(5)
            sender.wait(5)
            print('desktop capability negotiation, frames and key release passed', flags)
        del env['TD_TEST_DESKTOP_PAIR']
    proc = share()
    s = connect(config.replace(b'\trelay',b'\tsplit'),port)
    s.sendall(b'hello')
    assert read(s,5)==b'hello'
    route = line(proc)
    print('preferred path:',route.decode())
    assert route in (b'lan',b'ipv6',b'relay')
    if route!=b'relay':
        lib.drop_next_record()
        payload = os.urandom(100000)
        s.sendall(payload)
        assert read(s,len(payload))==payload
        assert line(proc)==b'relay' or line(proc)==b'relay'
        print('direct write failure, relay replay and byte ordering passed')
    s.shutdown(socket.SHUT_WR)
    assert s.recv(1)==b''
    if route != b'relay':
        (base/'Carol').mkdir()
        run('Carol','login',data=login)
        carol = run('Carol','identity')
        run('Alice','approve',carol)
        assert run('Carol','whoami') == 'lab'
        assert carol in run('Bob','discover')
        via = run('Carol','link','host',bob,job=True,cli=host)
        assert line(via) == b'waiting'
        proc = share()
        lib.delay_open()
        s = connect(config.replace(b'\trelay',b'\tsplit')+carol.encode()+b'\n',port)
        s.sendall(b'ping')
        assert read(s,4) == b'ping'
        assert line(via) == b'connected'
        assert any(line(proc) == b'relay' for _ in range(3))
        for stage in ('transit','fallback'):
            if stage == 'fallback':
                via.terminate()
                via.wait(5)
            payload = os.urandom(160000)
            s.sendall(payload)
            assert read(s,len(payload)) == payload, stage
        s.close()
        print('mobile device relay, live fallback and byte ordering passed')
    lib.disable_lan()
    proc = share()
    s = connect(config.replace(b'\trelay',b'\tsplit'),port)
    s.sendall(b'ipv6')
    assert read(s,4)==b'ipv6'
    route = line(proc)
    assert route in (b'ipv6',b'relay')
    print('without IPv4 LAN:',route.decode())
    s.close()
    share()
    s = connect(config,port,2)
    s.sendall(b'a')
    assert read(s,1)==b'a'
    lib.td_refresh(config,int(time.time())+10)
    time.sleep(2)
    s.sendall(b'b')
    assert read(s,1)==b'b'
    lib.td_refresh(config.replace(b'\tlab\t',b'\tother\t'),int(time.time())+10)
    assert s.recv(1)==b''
    print('lease renewed beyond original expiry and account change passed')
    start = time.time()
    assert connect(config,port,2).recv(1)==b''
    assert 1<=time.time()-start<3
    s = connect(config,port)
    lib.td_refresh(None,0)
    assert s.recv(1)==b''
    print('FIN, handshake lease expiry and shutdown passed')
