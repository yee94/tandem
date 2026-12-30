# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets==15.0.1"]
# ///
"""uv run relay/test-link-wss.py [wss://HOST/link]"""

import asyncio
import os
import runpy
import sys
from pathlib import Path

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

bridge = runpy.run_path(str(Path(__file__).with_name('link-wss.py')))['bridge']


async def local_test():
    async def echo(ws):
        await ws.send(b'ready')
        async for message in ws:
            await ws.send(message)

    async def handle(reader, writer):
        try:
            async with connect(url, compression=None, proxy=None) as ws:
                await bridge(reader, writer, ws)
        finally:
            writer.close()

    async def exchange(port):
        reader, writer = await asyncio.open_connection('127.0.0.1', port)
        try:
            assert await reader.readexactly(5) == b'ready'
            data = os.urandom(1024 * 1024 + 13)
            writer.write(data)
            await writer.drain()
            assert await reader.readexactly(len(data)) == data
        finally:
            writer.close()
            await writer.wait_closed()

    async with serve(echo, '127.0.0.1', 0) as server:
        url = f'ws://127.0.0.1:{server.sockets[0].getsockname()[1]}'
        async with await asyncio.start_server(handle, '127.0.0.1', 0) as local:
            port = local.sockets[0].getsockname()[1]
            await asyncio.gather(*(exchange(port) for _ in range(4)))
    print('Concurrent binary round trips passed')


async def live_test(url):
    async with connect(url, compression=None) as ws:
        nonce = await ws.recv()
        assert isinstance(nonce, bytes) and len(nonce) == 32
        await (await ws.ping())
        await ws.send(b'\xff' * 4)
        await ws.wait_closed()
        assert ws.close_code == 1000
    print('Coordinator challenge, ping and invalid join rejection passed')


if __name__ == '__main__':
    asyncio.run(asyncio.wait_for(local_test(), 15))
    if len(sys.argv) == 2:
        asyncio.run(asyncio.wait_for(live_test(sys.argv[1]), 10))
