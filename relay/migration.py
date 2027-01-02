"""Called by migration.sh in a disposable Linux network namespace."""
import contextlib
import http.server
import os
import pathlib
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time

root = pathlib.Path(sys.argv[1])
assert root.is_absolute()
assert os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net')
os.umask(0o077)
ipv6 = os.environ.get('TDP_TEST_IPV6') == '1'
block_v6_tcp = ipv6 and os.environ.get('TDP_BLOCK_V6_TCP') == '1'
use_v6_tcp = ipv6 and not block_v6_tcp
tcp_only = os.environ.get('TDP_NO_UDP', '')
assert tcp_only in ('', 'share', 'connect')
endpoint = '[fd42::1]:38082' if ipv6 else '10.42.0.1:38082'
os.environ.update(TANDEM_LINK_ADDR=endpoint, NO_PROXY='*', no_proxy='*')


class Account(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        size = self.headers['Content-Length']
        reply = subprocess.check_output([root / 'authority.cgi'], input=self.rfile.read(int(size)),
                                        env=dict(os.environ, REQUEST_METHOD='POST', CONTENT_LENGTH=size))
        self.send_response(int(reply.split()[1]))
        self.end_headers()
        self.wfile.write(reply.split(b'\r\n\r\n')[1])

    def log_message(self, *_):
        pass


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while data := self.request.recv(65536):
            self.request.sendall(data)


def command(device, *args, **options):
    return subprocess.Popen(prefix[device] + ['unshare', '--uts', 'sh', '-ec', 'hostname "$1"; shift; exec "$@"',
                             'sh', device, root / 'tandem', *args],
                            env=dict(os.environ, HOME=str(base / device)), **options)


def cli(device, *args, data=None):
    with command(device, *args, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        result = p.communicate(data, timeout=8)[0]
        assert p.returncode == 0, args[:1]
        return result.decode().strip()


def job(device, *args):
    log = stack.enter_context((base / (device + args[-1])).open('w+'))
    if args[0] != 'serve' and tcp_only != args[0]:
        args = (*args, '--udp')
    p = command(device, 'link', *args, stdout=log)
    stack.callback(p.wait, 3)
    stack.callback(p.kill)
    return p, pathlib.Path(log.name)


def local_network():
    # Add a direct path between the two isolated clients, bypassing both routers.
    subprocess.run(prefix['alice'] + ['ip', 'link', 'add', 'local0', 'type', 'veth', 'peer',
                                      'name', 'local1', 'netns', prefix['bob'][2]], check=True)
    for i, device in enumerate(['alice', 'bob']):
        subprocess.run(prefix[device] + ['ip', 'addr', 'add', f'10.77.0.{i+1}/24', 'dev', f'local{i}'], check=True)
        subprocess.run(prefix[device] + ['ip', 'link', 'set', f'local{i}', 'up'], check=True)


def check_no_udp():
    for node in ['alice', 'bob']:
        assert not subprocess.check_output(prefix[node] + ['ss', '-Huan']), node
        for cmd in ['iptables', 'ip6tables']:
            counters = subprocess.check_output(prefix[node] + [cmd, '-nxvL', 'OUTPUT'], text=True)
            assert all(int(row.split()[0]) == 0 for row in counters.splitlines() if 'udp' in row), counters


def until(proc, status):
    p, log = proc
    end = time.monotonic() + (14 if status == 'lan' else 8)
    while time.monotonic() < end and p.poll() is None:
        if status in log.read_text():
            return
        time.sleep(0.03)
    raise AssertionError((status, log.read_text()))


def transfer(stream, length):
    data = os.urandom(length)
    stream.sendall(data)
    received = bytearray()
    while len(received) < length:
        part = stream.recv(length - len(received))
        assert part, 'unexpected EOF'
        received.extend(part)
    assert data == received


if len(sys.argv) == 3 and sys.argv[2] == 'services':
    for port in [38081, 38085]:
        echo = socketserver.ThreadingTCPServer(('127.0.0.1', port), Echo)
        threading.Thread(target=echo.serve_forever, daemon=True).start()
    http.server.HTTPServer(('127.0.0.1', 38080), Account).serve_forever()


def child(args):
    process = subprocess.Popen(args)
    stack.callback(process.wait, 3)
    stack.callback(process.kill)
    return process


def network():
    proc = child(['unshare', '--net', 'sleep', '120'])
    while os.readlink(f'/proc/{proc.pid}/ns/net') == os.readlink('/proc/self/ns/net'):
        time.sleep(0.01)
    return ['nsenter', '-t', str(proc.pid), '-n']


def setup(device, index):
    # Both clients have the same private address behind independent NATs.
    router, client = network(), network()
    prefix[device] = client
    wan = f'172.20.{index}'
    edge = f'edge{index}'
    cmds = [
        ([], f'ip link add {edge} type veth peer name wan netns {router[2]}'),
        ([], f'ip addr add {wan}.1/24 dev {edge}'), ([], f'ip link set {edge} up'),
        (router, f'ip link add lan type veth peer name eth0 netns {client[2]}'),
        (router, f'ip addr add {wan}.2/24 dev wan'), (router, 'ip link set wan up'),
        (router, f'ip route add default via {wan}.1'), (router, 'ip addr add 192.168.1.1/24 dev lan'),
        (router, 'ip link set lan up'), (router, 'sysctl -q -w net.ipv4.ip_forward=1'),
        (router, 'iptables -t nat -A POSTROUTING -o wan -j MASQUERADE'),
        (router, 'iptables -A INPUT -i wan -p udp -j DROP'),
        (router, 'iptables -A FORWARD -i wan -m conntrack ! --ctstate ESTABLISHED,RELATED -j DROP'),
        (client, 'ip link set lo up'), (client, 'ip link set eth0 up'),
        (client, 'ip addr add 192.168.1.2/24 dev eth0'), (client, 'ip route add default via 192.168.1.1'),
    ]
    for ns, cmd in cmds:
        subprocess.run(ns + cmd.split(), check=True)
    if ipv6:
        subnet = f'fd42:{index}'
        for ns, cmd in [
            ([], f'ip -6 addr add {subnet}::1/64 dev {edge} nodad'),
            (router, f'ip -6 addr add {subnet}::2/64 dev wan nodad'),
            (router, f'ip -6 addr add {subnet}:1::1/64 dev lan nodad'),
            (client, f'ip -6 addr add {subnet}:1::2/64 dev eth0 nodad'),
            (client, f'ip -6 route add default via {subnet}:1::1'),
            (router, f'ip -6 route add default via {subnet}::1'),
            ([], f'ip -6 route add {subnet}:1::/64 via {subnet}::2'),
            (router, 'sysctl -q -w net.ipv6.conf.all.forwarding=1'),
        ]:
            subprocess.run(ns + cmd.split(), check=True)
    child(client + [sys.executable, __file__, str(root), 'services'])


with contextlib.ExitStack() as stack:
    assert socket.if_nameindex() == [(1, 'lo')]
    prefix = {'admin': []}
    base = pathlib.Path(stack.enter_context(tempfile.TemporaryDirectory()))
    os.environ['TANDEM_SERVER_DIR'] = str(base / 'registry')
    for device in ['alice', 'bob', 'admin']:
        (base / device).mkdir()
    subprocess.run(['sysctl', '-q', '-w', 'net.ipv4.ip_forward=1'], check=True)
    if ipv6:
        subprocess.run(['ip', '-6', 'addr', 'add', 'fd42::1/128', 'dev', 'lo', 'nodad'], check=True)
        subprocess.run(['sysctl', '-q', '-w', 'net.ipv6.conf.all.forwarding=1'], check=True)
    setup('alice', 1)
    setup('bob', 2)
    if block_v6_tcp:
        subprocess.run(['ip6tables', '-A', 'FORWARD', '-p', 'tcp', '-j', 'REJECT'], check=True)
    if tcp_only:
        for node in prefix:
            for cmd in ['iptables', 'ip6tables']:
                subprocess.run(prefix[node] + [cmd, '-I', 'OUTPUT', '-p', 'udp', '-j', 'DROP'], check=True)
    time.sleep(0.2)
    pin = cli('admin', 'server', 'init')
    line = cli('alice', 'account', 'keygen', 'lab', 'https://test.invalid/account', pin)
    cli('admin', 'server', 'create', 'lab', cli('alice', 'account', 'public', data=line.encode()))
    login = ('http://127.0.0.1:38080/account ' + line.split(' ', 1)[1] + '\n').encode()
    for device in ['alice', 'bob']:
        cli(device, 'login', data=login)
        cli(device, 'traffic', 'on')
    a, b = cli('alice', 'identity'), cli('bob', 'identity')
    cli('alice', 'approve', b)
    assert cli('bob', 'whoami') == 'lab'
    server = job('admin', 'serve', endpoint)
    time.sleep(0.2)
    assert server[0].poll() is None, 'listener exited'
    streams = []
    jobs = []
    for port in [38081, 38085]:
        share = job('bob', 'share', a, str(port))
        until(share, 'waiting')
        client = job('alice', 'connect', b, str(port), str(port+10))
        until(client, 'local')
        try:
            expected = 'ipv6' if use_v6_tcp else 'relay' if tcp_only else 'udp'
            until(client, expected)
            until(share, expected)
            jobs.extend([share, client])
        except AssertionError:
            print(share[1].read_text())
            subprocess.run(['iptables', '-nvL'])
            for node in ['alice','bob']:
                subprocess.run(prefix[node] + ['ss', '-unl'])
            raise
        # Enter the client namespace only for the local TCP connect.
        old = os.open('/proc/self/ns/net', os.O_RDONLY)
        ns = os.open(f'/proc/{prefix["alice"][2]}/ns/net', os.O_RDONLY)
        os.setns(ns, 0)
        stream = stack.enter_context(socket.create_connection(('127.0.0.1', port+10), timeout=8))
        os.setns(old, 0)
        os.close(old)
        os.close(ns)
        streams.append(stream)
        transfer(stream, 262144)
    if tcp_only:
        check_no_udp()
    if not tcp_only and not use_v6_tcp:
        rule = ['FORWARD', '-p', 'udp', '-j', 'DROP']
        firewall = 'ip6tables' if ipv6 else 'iptables'
        subprocess.run([firewall, '-A', *rule], check=True)
        for stream in streams:
            transfer(stream, 262144)
        until(client, 'relay')
        subprocess.run([firewall, '-D', *rule], check=True)
        time.sleep(5)
        assert client[1].read_text().split('relay')[-1].strip().endswith('udp'), client[1].read_text()
        for stream in streams:
            transfer(stream, 262144)
        print('Two concurrent sessions survived direct -> relay -> direct with byte-exact echo.')
    local_network()
    for proc in jobs:
        until(proc, 'lan')
    for device in ['alice', 'bob']:
        log = cli(device, 'traffic')
        assert (' transfer udp ' in log) == (not tcp_only and not use_v6_tcp), log
        assert (' transfer ipv6 ' in log) == use_v6_tcp, log
    for stream in streams:
        transfer(stream, 262144)
    if tcp_only:
        check_no_udp()
    print('LAN took priority on live streams. UDP disabled by:', tcp_only or 'none')
    cli('admin', 'server', 'remove', 'lab', a)
    for stream in streams:
        stream.settimeout(20)
        assert stream.recv(1) == b''
    print('Revocation closed both active sessions.')
