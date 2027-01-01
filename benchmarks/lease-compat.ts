// Exercise an actual older bundle without adding it to the release package.
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import * as sdk from '../sdk/network.ts';

const old: typeof sdk = await import(resolve(process.env.OLD_ENTRY!));
const oldLib = resolve(process.env.OLD_LIB!);
const fetchReal = globalThis.fetch;
for (const legacy of ['publisher', 'watcher', 'directory', 'native', 'none']) {
  const directory = legacy === 'directory' ? old : sdk;
  const server = await directory.TandemDirectoryServer.start({
    allowSelfRegistration: true,
    nativeLibPath: legacy === 'directory' || legacy === 'native' ? oldLib : undefined,
  });
  const start = (id: string) => {
    const module = legacy === id ? old : sdk;
    return module.Tandem.open(
      'lease',
      {
        instanceId: id,
        issuerId: server.issuerId,
        directoryUrl: server.directoryUrl,
        enableDirectListen: false,
        nativeLibPath: legacy === id || legacy === 'native' ? oldLib : undefined,
      },
      module.createMemoryKeyStore(),
    );
  };
  const a = await start('publisher'),
    b = await start('watcher');
  try {
    const accountId = 'compat';
    const { networkId } = await a.account.register({ accountId, requestId: 'reg' });
    await b.account.signIn({ accountId, networkId, requestId: 'join' });
    await a.account.approve({ requestId: 'approve', joinRequestId: 'join', expectedEpoch: 1 });
    await b.account.claimDecision('join');
    if (legacy === 'native') {
      await a.publish('large', 1, 'x'.repeat(8192), (s) => s.close(), { autoRenew: false });
      for (let i = 0; i < 51; i++) {
        const page = server.handleOp({
          op: 'snapshot',
          ...b.self,
          appGrant: b.currentAppGrant,
          service: 'large',
          major: 1,
        });
        assert.equal((page.items as sdk.Offer[])[0]!.opaqueMetadata.length, 8192);
      }
      for (let i = 0; i < 5; i++)
        await a.publish('pages', 1, 'p'.repeat(8192), (s) => s.close(), {
          offerId: `part-${i}`,
          autoRenew: false,
        });
      for (let i = 0; i < 2; i++) assert.equal((await b.refreshOffers('pages', 1, 1)).length, 5);
    }
    const l = await a.publish('provider', 1, {}, (s) => s.close(), { autoRenew: false });
    const sub = b.watch('provider');
    await sub[Symbol.asyncIterator]().next();
    let snapshot = 0,
      renew = 0;
    globalThis.fetch = Object.assign((...args: Parameters<typeof fetch>) => {
      const op = JSON.parse(String(args[1]?.body)).op;
      if (op === 'snapshot') snapshot++;
      if (op === 'renew') renew++;
      return fetchReal(...args);
    }, fetchReal);
    const expected = Date.now() + 90000;
    await l.renew(120000);
    for (let i = 0; i < 1024 && (b.getCachedOffers('provider')[0]?.expiresAt ?? 0) < expected; i++)
      await new Promise<void>((r) => setImmediate(r));
    assert.ok(b.getCachedOffers('provider')[0]!.expiresAt >= expected);
    assert.equal(snapshot, ['watcher', 'directory', 'native'].includes(legacy) ? 1 : 0);
    assert.equal(renew, 1);
    console.log(JSON.stringify({ legacy, renew, snapshot, expiryUpdated: true }));
    sub.close();
  } finally {
    globalThis.fetch = fetchReal;
    await b.close();
    await a.close();
    await server.close();
  }
}
