# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets==15.0.1"]
# ///
"""Expose a WSS coordinator to a local Tandem CLI via TANDEM_LINK_ADDR."""

import argparse
import asyncio
import sys
from urllib.parse import urlsplit

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException


async def bridge(reader, writer, ws):
    async def upload():
        while data := await reader.read(32768):
            await ws.send(data)

    async def download():
        async for data in ws:
            if not isinstance(data, bytes):
                await ws.close(1003)
                return
            writer.write(data)
            await writer.drain()

    tasks = [asyncio.create_task(upload()), asyncio.create_task(download())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        results = await asyncio.gather(*tasks, return_exceptions=True)
    for result in results:
        if isinstance(result, Exception):
            raise result


async def serve(url, port):
    async def handle(reader, writer):
        try:
            async with connect(url, compression=None, open_timeout=3, close_timeout=1,
                               max_size=65536, max_queue=4) as ws:
                await bridge(reader, writer, ws)
        except (OSError, WebSocketException) as exc:
            print(f"WSS: {exc}", file=sys.stderr)
        finally:
            writer.close()

    async with await asyncio.start_server(handle, '127.0.0.1', port) as server:
        print(f'TANDEM_LINK_ADDR=127.0.0.1:{server.sockets[0].getsockname()[1]}', flush=True)
        await server.serve_forever()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url')
    parser.add_argument('--port', type=int, default=18082)
    args = parser.parse_args()
    url = urlsplit(args.url)
    if url.scheme != 'wss' or not url.hostname or url.username or url.fragment:
        parser.error('Expected wss://HOST/link')
    try:
        asyncio.run(serve(args.url, args.port))
    except KeyboardInterrupt:
        pass
