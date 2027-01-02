"""Run against locally built tandem and authority.cgi with disposable identities."""
import contextlib
import http.server
import os
import pathlib
import platform
import socket
import socketserver
import subprocess
import tempfile
import threading
import time

build = pathlib.Path(__file__).resolve().parents[1] / 'build'


class Authority(http.server.BaseHTTPRequestHandler):
    drop_reply = False

    def do_POST(self):
        size = self.headers['Content-Length']
        reply = subprocess.check_output([build / ('authority.exe' if os.name == 'nt' else 'authority.cgi')], input=self.rfile.read(int(size)),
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
    def log_message(self, *_):
        pass

    def do_GET(self):
        assert self.client_address[0] == '127.0.0.1'
        assert not any(self.headers.get(h) for h in ('Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'Via'))
        assert self.headers['Host'].lower() in ('page.tandem', f'bob.tandem:{self.server.server_address[1]}')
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


class ThreadingTCPServerV6(socketserver.ThreadingTCPServer):
    address_family = socket.AF_INET6


def listen_v6(handler):
    server = stack.enter_context(ThreadingTCPServerV6(('::1', 0), handler))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)
    return server.server_address[1]


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def run(host, *args, data=None, job=False):
    options = dict(env=dict(env, HOME=str(base / host), LOCALAPPDATA=str(base / host), TANDEM_HOSTNAME=host), stdout=subprocess.PIPE)
    cmd = [build / os.environ.get('TANDEM_TEST_CLI', 'tandem'), *args]
    if not job:
        return subprocess.run(cmd, input=data, check=True, timeout=10, **options).stdout.decode().strip()
    child = subprocess.Popen(cmd, stdin=subprocess.PIPE, **options)
    stack.callback(child.wait, 5)
    stack.callback(child.terminate)
    return child


def connect(name, port, status=0, destination=None, *, echo=True):
    sock = stack.enter_context(socket.create_connection(('127.0.0.1', proxy), 8))
    stream = stack.enter_context(sock.makefile('rb'))
    sock.sendall(bytes([5, 1, 0]))
    assert stream.read(2) == bytes([5, 0])
    sock.sendall(bytes([5, 1, 0, 3, len(name)]) + name.encode() + port.to_bytes(2, 'big'))
    assert stream.read(10)[:2] == bytes([5, status])
    if not status and echo:
        assert stream.readline() == f'{destination or port}\n'.encode()
    return sock, stream


with contextlib.ExitStack() as stack:
    base = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
    for name in ('Alice', 'Bob', 'admin'):
        (base / name).mkdir()
    endpoint = f'127.0.0.1:{free_port()}'
    env = dict(os.environ, TANDEM_SERVER_DIR=str(base / 'registry'), TANDEM_LINK_ADDR=endpoint,
               NO_PROXY='*', no_proxy='*', TANDEM_SYSTEM_DOMAINS='0')
    account = listen(Authority)
    ports = [listen(Echo), listen(Echo)]
    pin = run('admin', 'server', 'init')
    def issue(action):
        login = run('Alice', 'account', 'keygen', 'lab', 'https://example.org/account', pin)
        public = run('Alice', 'account', 'public', data=login.encode())
        assert run('admin', 'server', action, 'lab', public) == public
        return login
    login = issue('create')
    line = (login.replace('https://example.org', f'http://127.0.0.1:{account}') + '\n').encode()
    assert run('Alice', 'login', data=line) == 'lab'
    assert run('Bob', 'login', data=line) == 'pending lab'
    bob = run('Bob', 'identity')
    def denied(host, *args):
        try:
            run(host, *args)
        except subprocess.CalledProcessError:
            return
        raise AssertionError(f'unexpected authorization: {args[0]}')

    registry = base / 'registry'
    assert run('Bob', 'whoami') == 'pending lab'
    assert run('Alice', 'requests') == 'pending ' + bob
    run('Bob', 'logout')
    assert not run('Alice', 'requests')
    assert run('Bob', 'login', data=line) == 'pending lab'
    assert not run('Alice', 'discover')
    denied('Alice', 'status', bob)
    denied('Bob', 'discover')
    denied('Bob', 'domain', 'list')
    denied('Bob', 'approve', bob)
    denied('Bob', 'revoke', run('Alice', 'identity'))
    # Even with a genuine login certificate and server signature, membership needs an approval.
    queue = next(registry.glob('admission-*-wait'))
    cert = queue.read_text().split()[2]
    directory = registry / 'accounts'
    original = directory.read_bytes()
    directory.write_bytes(original + f'\nlab {bob}'.encode())
    (registry / ('cert-' + bob[4:68])).write_text(cert)
    os.chmod(registry / ('cert-' + bob[4:68]), 0o600)
    assert not run('Alice', 'discover')
    denied('Alice', 'status', bob)
    denied('Bob', 'whoami')
    directory.write_bytes(original)
    run('Alice', 'reject', bob)
    assert run('Bob', 'whoami') == 'rejected lab'
    assert run('Bob', 'login', data=line) == 'pending lab'
    run('Alice', 'approve', bob)
    denied('Alice', 'approve', bob)
    assert run('Bob', 'whoami') == 'lab'
    assert not run('Alice', 'requests')
    # Removing the first device must not lock out the device it approved.
    (base / 'Founder').mkdir()
    (base / 'Member').mkdir()
    spare = run('Founder', 'account', 'keygen', 'spare', f'http://127.0.0.1:{account}/account', pin).encode()
    run('admin', 'server', 'create', 'spare', run('Founder', 'account', 'public', data=spare))
    run('Founder', 'login', data=spare)
    run('Member', 'login', data=spare)
    run('Founder', 'approve', run('Member', 'identity'))
    assert run('Member', 'whoami') == 'spare'
    denied('Member', 'revoke', bob)
    denied('Member', 'revoke', run('Member', 'identity'))
    run('Member', 'revoke', run('Founder', 'identity'))
    assert not run('Member', 'discover')
    (base / 'Successor').mkdir()
    assert run('Successor', 'login', data=spare) == 'pending spare'
    run('Member', 'approve', run('Successor', 'identity'))
    assert run('Successor', 'whoami') == 'spare'
    assert run('Member', 'identity') in run('Successor', 'discover')
    saved = registry.joinpath('account-lab').read_bytes()
    assert line.split()[-1] not in (base / 'Alice' / '.tandem' / 'login').read_bytes()
    # A compromised authority can register its own key and issue genuine server replies.
    (base / 'Stranger').mkdir()
    other = issue('rotate').replace('https://example.org', f'http://127.0.0.1:{account}')
    run('Stranger', 'login', data=other.encode())
    stranger = run('Stranger', 'identity')
    registry.joinpath('account-lab').write_bytes(saved)
    assert run('Alice', 'discover') == 'ready ' + bob
    for op in ['status', 'check']:
        denied('Alice', op, stranger)
    denied('Alice', 'link', 'presence', stranger)
    # A copied certificate does not authorize a different public key.
    (registry / ('cert-' + stranger[4:68])).write_bytes((registry / ('cert-' + bob[4:68])).read_bytes())
    assert run('Alice', 'discover') == 'ready ' + bob
    denied('Alice', 'status', stranger)
    run('admin', 'server', 'remove', 'lab', stranger)
    local = base / 'Alice' / '.tandem' / 'login'
    local.write_bytes(b' '.join(local.read_bytes().split()[:3]))
    denied('Alice', 'discover')
    denied('Alice', 'login', *login.split()[:2])
    run('Alice', 'login', data=line)
    run('Alice', 'domain', 'root', 'team.test')
    entry = run('Alice', 'domain', 'add', 'Portal', bob, '8000', 'portal')
    alias_id = entry.split('\t')[0]
    assert 'portal.team.test' in entry
    store = base / 'registry' / 'domains-lab'
    snapshot = store.read_text()
    store.write_text(snapshot[:-1] + ('a' if snapshot[-1] != 'a' else 'b'))
    try:
        run('Bob', 'domain', 'list')
        raise AssertionError('accepted a modified snapshot')
    except subprocess.CalledProcessError:
        assert not (base / 'Bob' / '.tandem' / 'domain-cache').exists()
    finally:
        store.write_text(snapshot)
    assert run('Bob', 'domain', 'root') == 'team.test'
    alice = run('Alice', 'identity')
    denied('Alice', 'domain', 'rename', bob, 'portal', 'team.test')
    denied('Alice', 'domain', 'rename', bob, 'bad.zone', 'team.test')
    denied('Alice', 'domain', 'rename', bob, 'Studio-2', 'tandem')
    run('Alice', 'domain', 'rename', bob, 'Studio-2', 'team.test')
    assert f'studio-2.team.test {bob}' in run('Bob', 'domain', 'machines').splitlines()
    assert f'@device\t{bob}\tStudio-2' in run('Bob', 'domain', 'directory').splitlines()
    assert 'Studio-2' not in store.read_text()
    denied('Bob', 'domain', 'add', 'Conflict', alice, '8080', 'studio-2')
    run('Bob', 'domain', 'edit', alias_id, 'Portal', alice, '8080', 'updated')
    assert f'{alias_id}\tPortal\t{alice}\thttp://127.0.0.1:8080\tupdated.team.test' in run('Alice', 'domain', 'snapshot')
    for file in [store, base / 'Alice' / '.tandem' / 'domain-cache']:
        raw = file.read_bytes()
        assert all(token not in raw for token in (b'team.test', b'Portal', alice.encode(), line.split()[-1]))
    rotated = issue('rotate')
    line = (rotated.replace('https://example.org', f'http://127.0.0.1:{account}') + '\n').encode()
    run('Alice', 'domain', 'unlock', data=line)
    assert run('Bob', 'login', data=line) == 'pending lab'
    run('Alice', 'approve', bob)
    assert run('Bob', 'whoami') == 'lab'
    assert 'updated.team.test' in run('Bob', 'domain', 'list')
    run('Alice', 'domain', 'remove', alias_id)
    assert not run('Bob', 'domain', 'list')
    run('Alice', 'domain', 'root', 'tandem')
    assert run('Bob', 'domain', 'root') == 'tandem'
    # This device never starts link up. Revocation must work while it is offline.
    (base / 'Offline').mkdir()
    run('Offline', 'login', data=line)
    offline = run('Offline', 'identity')
    run('Bob', 'approve', offline)
    assert run('Offline', 'whoami') == 'lab'
    assert offline in run('Alice', 'discover')
    assert f'studio-2.tandem {bob}' in run('Offline', 'domain', 'machines').splitlines()
    run('Offline', 'domain', 'rename', bob, 'Bob', 'tandem')
    assert f'bob.tandem {bob}' in run('Alice', 'domain', 'machines').splitlines()
    assert f'bob.tandem {bob}' in run('Bob', 'domain', 'machines').splitlines()
    before = (registry / 'accounts').read_bytes()
    run('Alice', 'revoke', offline)
    run('Alice', 'revoke', offline)
    assert offline not in run('Alice', 'discover')
    assert offline not in run('Bob', 'discover')
    after = (registry / 'accounts').read_bytes()
    issuer = (registry / 'account-lab').read_text()
    ledger = registry / f'admission-lab-{issuer}'
    records = ledger.read_text()
    record = next(row for row in records.splitlines() if row.startswith(f'revoke {offline} '))
    (registry / 'accounts').write_bytes(before)
    ledger.write_text(records.replace(f'{record}\n', ''))
    assert offline not in run('Bob', 'discover')
    denied('Bob', 'status', offline)
    (registry / 'accounts').write_bytes(after)
    ledger.write_text(records)
    for args, data in [(('status', bob), None), (('domain', 'list'), None), (('login',), line)]:
        try:
            run('Offline', *args, data=data)
        except subprocess.CalledProcessError:
            continue
        raise AssertionError('revoked device regained account access')
    assert run('Alice', 'discover') == 'ready ' + bob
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
    run('Alice', 'traffic', 'on')
    assert run('Alice', 'discover') == 'ready ' + bob
    assert run('Alice', 'discover') == 'ready ' + bob
    disc_rows = [r.split() for r in run('Alice', 'traffic').splitlines() if r.split()[1] == 'discover']
    assert len(disc_rows) >= 2 and int(disc_rows[0][4]) < 600 < int(disc_rows[1][4]), disc_rows[:2]
    assert 'bob.tandem ' + bob in run('Alice', 'domain', 'machines').splitlines()
    coordinator = run('admin', 'link', 'serve', endpoint, job=True)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.settimeout(0.2)
        challenge = b'TDO2' + os.urandom(20)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            assert coordinator.poll() is None
            try:
                udp.sendto(challenge + bytes(20), ('127.0.0.1', int(endpoint.split(':')[1])))
                reply = udp.recv(64)
            except (ConnectionResetError, ConnectionRefusedError):
                # Windows can report ICMP port unreachable before the child binds UDP.
                time.sleep(0.1)
                continue
            except socket.timeout:
                continue
            assert len(reply) == 44 and reply[:24] == challenge
            assert int.from_bytes(reply[40:], 'little') == udp.getsockname()[1]
            break
        else:
            raise AssertionError('default coordinator did not answer UDP mapping requests')
    env["TANDEM_SOCKS_PORT"] = str(free_port())
    assert run('Alice', 'link', 'presence', bob) == 'offline'
    run('Bob', 'link', 'up', '--attached', job=True)
    system_test = env.get('TANDEM_SYSTEM_TEST') == '1'
    proxy = free_port()
    if system_test:
        env['TANDEM_SYSTEM_DOMAINS'] = '1'
    env['TANDEM_SOCKS_PORT'] = str(proxy)
    client = run('Alice', 'link', 'up', '--attached', job=True)
    assert client.stdout.readline().strip() == b'ready'
    expected_platform = {'Darwin': 'macos', 'Linux': 'linux', 'Windows': 'windows'}[platform.system()]
    run('Alice', 'traffic', 'clear')
    assert run('Alice', 'link', 'presence', bob) == 'online ' + expected_platform
    assert bob in run('Alice', 'domain', 'directory')
    assert not any(r.split()[1] in ('status', 'inbox', 'discover') for r in run('Alice', 'traffic').splitlines()), run('Alice', 'traffic')
    run('Alice', 'domain', 'rename', bob, 'Studio-2', 'tandem')
    connect('studio-2.tandem', ports[0])
    connect('bob.tandem', ports[0], 2)
    run('Alice', 'domain', 'rename', bob, 'Bob', 'tandem')
    connect('other.tandem', ports[0], 2)
    connect('bob.tandem', free_port(), 5)
    streams = [connect('BOB.TANDEM', port) for port in ports]
    assert run('Alice', 'domain', 'root') == 'tandem'
    connect('web.tandem', 80, 2)
    run('Alice', 'domain', 'add', 'Test', bob, str(ports[0]), 'web')
    until = time.monotonic() + 24
    while 'web.tandem' not in run('Bob', 'domain', 'directory'):
        assert time.monotonic() < until, 'background domain sync timed out'
        time.sleep(.5)
    connect('web.tandem', 81, 2)
    connect('web.tandem', 443, 2)
    connect('bob.tandem', 443, 2)
    denied('Alice', 'link', 'access', 'bob.tandem', '443')
    page_port = listen(Page)
    page_rows = run('Alice', 'domain', 'add', 'Page', bob, str(page_port), 'page').splitlines()
    page_id = next(row.split('\t')[0] for row in page_rows if row.endswith('\tpage.tandem'))
    page_sock, page_stream = connect('page.tandem', 80, echo=False)
    page_sock.sendall(b'GET / HTTP/1.0\r\nHost: page.tandem\r\n\r\n')
    assert b'Tandem HTTP fixture' in page_stream.read()
    run('Alice', 'domain', 'remove', page_id)
    connect('web.tandem', 80, destination=ports[0])
    v6_port = listen_v6(Echo)
    remote_rows = run('Alice', 'domain', 'add', 'Remote', bob, f'http://[::1]:{v6_port}/', 'remote').splitlines()
    remote_id = next(row.split('\t')[0] for row in remote_rows if row.endswith('\tremote.tandem'))
    local_remote_rows = run('Alice', 'domain', 'add', 'LocalRemote', alice, f'http://[::1]:{v6_port}/', 'local-remote').splitlines()
    local_remote_id = next(row.split('\t')[0] for row in local_remote_rows if row.endswith('\tlocal-remote.tandem'))
    connect('remote.tandem', 81, 2)
    rsock, rstream = connect('remote.tandem', 80, destination=v6_port)
    rsock.sendall(b'via-peer-relay')
    assert rstream.read(14) == b'via-peer-relay'
    lsock, lstream = connect('local-remote.tandem', 80, destination=v6_port)
    lsock.sendall(b'via-local-host')
    assert lstream.read(14) == b'via-local-host'
    run('Alice', 'domain', 'remove', remote_id)
    run('Alice', 'domain', 'remove', local_remote_id)
    connect('remote.tandem', 80, 2)
    connect('local-remote.tandem', 80, 2)
    def direct(name, port, expected):
        until = time.monotonic() + 24
        while True:
            try:
                with socket.create_connection((name, port), timeout=7) as conn:
                    address = conn.getpeername()[0]
                    assert address.startswith('127.83.')
                    with conn.makefile('rb') as stream:
                        assert stream.readline() == f'{expected}\n'.encode()
                        conn.sendall(b'from-terminal')
                        assert stream.read(13) == b'from-terminal'
                print('Direct TCP passed', name, port, flush=True)
                return address
            except OSError as error:
                if time.monotonic() > until:
                    if os.name == 'nt':
                        print('TCP failed', name, port, error, flush=True)
                        subprocess.run(['powershell.exe', '-NoProfile', '-Command',
                                        f'Get-NetTCPConnection -LocalPort {port} -State Listen | Format-Table LocalAddress,LocalPort,OwningProcess'])
                    raise
                time.sleep(.4)
    if system_test:
        old_device = direct('bob.tandem', ports[0], ports[0])
        old_alias = direct('web.tandem', 80, ports[0])
        http = listen(Page)
        url = f'http://bob.tandem:{http}/'
        until = time.monotonic() + 24
        while True:
            page = subprocess.run(['curl', '-qfs', '--noproxy', '*', '--max-time', '10', url], stdout=subprocess.PIPE)
            if page.returncode == 0:
                assert b'Tandem HTTP fixture' in page.stdout
                break
            if time.monotonic() >= until:
                raise AssertionError('New HTTP port was not reachable')
            time.sleep(.5)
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
    until = time.monotonic() + 5
    while True:
        traffic = run('Alice', 'traffic')
        if ' transfer ' in traffic:
            break
        assert time.monotonic() < until, traffic
        time.sleep(.2)
    assert all(len(row.split()) == 7 for row in traffic.splitlines()), traffic
    run('Alice', 'traffic', 'off')
    if env.get('TANDEM_WEB_TEST'):
        if not system_test:
            url = f'http://bob.tandem:{listen(Page)}/'
        subprocess.run([build / 'web-test', url], env=env, check=True, timeout=20)
        print('WebKit page title verified', url, flush=True)
    run('Alice', 'domain', 'root', 'team.test')
    assert run('Alice', 'domain', 'root') == 'team.test'
    assert 'web.team.test' in run('Alice', 'domain', 'list')
    assert 'bob.team.test ' + bob in run('Alice', 'domain', 'machines').splitlines()
    connect('bob.tandem', ports[0], 2)
    connect('web.tandem', 80, 2)
    streams = [connect('bob.team.test', ports[0]), connect('web.team.test', 80, destination=ports[0])]
    assert run('Bob', 'domain', 'root') == 'team.test'
    assert 'web.team.test' in run('Bob', 'domain', 'list')
    if system_test:
        assert direct('bob.team.test', ports[1], ports[1]) != old_device
        assert direct('web.team.test', 80, ports[0]) != old_alias
        for old in [(old_device, ports[0]), (old_alias, 80)]:
            with socket.socket() as stale:
                stale.settimeout(2)
                assert stale.connect_ex(old) != 0, f'Old endpoint still listening: {old}'
    run('Alice', 'revoke', bob)
    assert not run('Alice', 'discover')
    for sock, stream in streams:
        sock.settimeout(22)
        assert stream.read(1) == b''
    print('Two TCP services, invalid domain, closed port and active revocation passed')
