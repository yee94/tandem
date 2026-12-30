"""Exercise raw TUN packets through the actual mobile connector and desktop CLI."""
import ctypes as c
import os
import socketserver
import struct
import time


def checksum(data):
    data += b'\0' * (len(data) % 2)
    total = sum(struct.unpack('!%dH' % (len(data) // 2), data))
    while total > 65535:
        total = (total >> 16) + (total & 65535)
    return total ^ 65535


def verify_http(lib, listen, share, config, peer):
    body = os.urandom(96000)
    response = b'HTTP/1.1 200 OK\r\nContent-Length: 96000\r\nConnection: close\r\n\r\n' + body

    class Site(socketserver.StreamRequestHandler):
        def handle(self):
            assert self.rfile.readline() == b'GET /probe HTTP/1.1\r\n'
            assert self.rfile.readline() == b'Host: portal.tandem\r\n'
            assert self.rfile.readline() == b'\r\n'
            self.wfile.write(response)

    port = listen(Site)
    share()
    route = b'portal.tandem\t198.18.1.1\tbob\t%d\tunknown\t%s\talias' % (port, peer)
    lib.td_tun_new.restype = c.c_void_p
    lib.td_tun_config.argtypes = [c.c_void_p, c.c_char_p, c.c_char_p, c.c_int64]
    lib.td_tun_input.argtypes = lib.td_tun_read.argtypes = [c.c_void_p, c.c_void_p, c.c_int]
    lib.td_tun_free.argtypes = [c.c_void_p]
    tun = lib.td_tun_new()
    assert tun
    seq, ack = 100, 0
    addresses = struct.pack('!II', 0xc6120002, 0xc6120101)

    def send(flags, payload=b''):
        nonlocal seq
        tcp = struct.pack('!HHIIBBHHH', 51000, 80, seq, ack, 80, flags, 32768, 0, 0) + payload
        check = checksum(addresses + struct.pack('!HH', 6, len(tcp)) + tcp)
        ip = struct.pack('!BBHHHBBH', 69, 0, len(tcp)+20, 1, 0, 64, 6, 0) + addresses
        packet = ip[:10] + struct.pack('!H', checksum(ip)) + addresses + tcp[:16] + struct.pack('!H', check) + tcp[18:]
        lib.td_tun_input(tun, packet, len(packet))
        seq += len(payload) + int(bool(flags & 2))

    try:
        lib.td_tun_config(tun, config, route, int(time.time())+30)
        send(2)
        received = bytearray()
        buf = c.create_string_buffer(2048)
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            n = lib.td_tun_read(tun, buf, len(buf))
            if not n:
                time.sleep(.003)
                continue
            pkt = buf.raw[:n]
            assert pkt[12:20] == addresses[4:] + addresses[:4] and not checksum(pkt[:20])
            assert not checksum(pkt[12:20] + struct.pack('!HH', 6, n-20) + pkt[20:])
            offset, end, flags = struct.unpack_from('!IIxB', pkt, 24)
            assert not flags & 4, 'unexpected TCP reset'
            if flags & 2:
                assert end == seq
                ack = (offset+1) & 0xffffffff
                send(16)
                send(24, b'GET /probe HTTP/1.1\r\nHost: portal.tandem\r\n\r\n')
                continue
            chunk = pkt[20 + 4*(pkt[32] >> 4):]
            if chunk or flags & 1:
                assert offset == ack
                received.extend(chunk)
                ack = (ack+len(chunk)+(flags & 1)) & 0xffffffff
                send(16)
                if flags & 1:
                    break
        assert received == response, f'incomplete HTTP response ({len(received)} bytes)'
        print('raw IPv4 TCP → TDP2 → desktop HTTP → TUN: 96000 random bytes matched')
    finally:
        lib.td_tun_free(tun)
