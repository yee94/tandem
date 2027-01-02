import { expect, test } from 'bun:test';
import { dlopen, FFIType, ptr } from 'bun:ffi';
import { RelayChannel, type RawLeg } from './relay-channel.ts';
import {
  Tandem,
  TandemDirectoryServer,
  createMemoryKeyStore,
  type TandemNetwork,
  type NetworkPolicy,
  type Principal,
  TandemStream,
  type NetworkProfile,
} from './network.ts';
import { getNativeLibrary } from './native.ts';

const text = new TextEncoder();
async function until(events: AsyncIterable<unknown>, predicate: () => boolean) {
  const iterator = events[Symbol.asyncIterator]();
  for (let step = 0; step < 512; step++) {
    if (predicate()) return;
    if ((await iterator.next()).done) break;
  }
  throw Error('Network events did not converge in 512 dispatch steps');
}
const intent = { goal: 'interactive', direction: 'duplex' } as const;

test('TR08 retrying a short native output commits a mutation only once', () => {
  const lib = getNativeLibrary();
  const ffi = dlopen(lib.path, {
    tandem_network_op: {
      args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  const handle = lib.networkOpen({ appId: 'audit', instanceId: 'host' });
  try {
    const req = text.encode(JSON.stringify({ op: 'observe_push', event: { kind: 'selected' } }));
    const size = new BigUint64Array(1);
    const call = (out: Uint8Array) =>
      ffi.symbols.tandem_network_op(handle, ptr(req), req.length, ptr(out), out.length, ptr(size));
    expect(call(new Uint8Array(1))).toBe(-2);
    const out = new Uint8Array(Number(size[0]));
    expect(call(out)).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(out)).count).toBe(1);
    expect(lib.networkOp(handle, { op: 'observe_drain' }).events).toHaveLength(1);
    expect(call(out)).toBe(0);
    expect(lib.networkOp(handle, { op: 'observe_drain' }).events).toHaveLength(1);
  } finally {
    lib.networkClose(handle);
    ffi.close();
  }
});

test('TR08 revoked publishers disappear from live subscriptions and network close wakes readers', async () => {
  const f = await fixture(0);
  const watch = f.a.watch('echo');
  try {
    const it = watch[Symbol.asyncIterator]();
    await it.next();
    await f.a.account.revoke({ requestId: 'drop-B', targetDeviceId: f.b.self.deviceId, expectedEpoch: 2 });
    expect(watch.poll()).toMatchObject([{ type: 'snapshot', items: [] }]);
    const pending = it.next();
    await f.a.close();
    expect((await pending).done).toBe(true);
  } finally {
    watch.close();
    await f.close();
  }
});

test('TR10 a blocked inter-relay socket drains queued flows fairly and cancels only its own slot', () => {
  const frames: number[] = [];
  let drain = () => {},
    released = 0;
  const stub: RawLeg = {
    raw() {},
    pauseInput() {},
    send() {},
    close() {},
    pipeTo() {},
    setHandlers() {},
    pauseFrames() {},
    writeRaw() {
      return true;
    },
  };
  const socket = {
    ...stub,
    raw(_: unknown, d: () => void) {
      drain = d;
    },
    writeRaw(bytes: Uint8Array) {
      frames.push(bytes[8] ?? 0);
      return false;
    },
  };
  const channel = new RelayChannel(socket, () => released++);
  const flow = () => {
    const leg = channel.open();
    let feed: (b: Uint8Array) => void = () => {};
    const pauses: boolean[] = [];
    const peer = {
      ...stub,
      raw(fn: typeof feed) {
        feed = fn;
      },
      pauseInput(value: boolean) {
        pauses.push(value);
      },
    };
    leg.pipeTo(peer, () => true);
    return { leg, pauses, write: (n: number) => feed(Uint8Array.of(n)) };
  };
  const a = flow(),
    b = flow(),
    c = flow();
  a.write(1);
  a.write(2);
  a.write(3);
  b.write(4);
  c.write(5);
  c.leg.close();
  for (let i = 0; i < 5; i++) drain();
  expect(frames).toEqual([1, 0, 2, 4, 3]);
  expect(a.pauses.at(-1)).toBe(false);
  expect(b.pauses.at(-1)).toBe(false);
  expect(released).toBe(0);
  a.leg.close();
  b.leg.close();
  expect(released).toBe(1);
});

test('TR08 oversized native snapshots allocate one id across 9 to 10 and 99 to 100', async () => {
  const f = await fixture(0);
  try {
    await f.b.publish('large', 1, 'x'.repeat(8192), (s) => s.close(), { autoRenew: false });
    const snapshot = (service: string) =>
      f.server.handleOp({ op: 'snapshot', ...f.a.self, appGrant: f.a.currentAppGrant, service, major: 1 });
    for (let seq = 1; seq <= 101; seq++) {
      const large = [9, 10, 99, 100].includes(seq);
      const page = snapshot(large ? 'large' : 'empty');
      expect(page.ok).toBe(true);
      expect(String(page.snapshotId).split('-')[1]).toBe(String(seq));
      if (large) expect((page.items as { opaqueMetadata: string }[])[0]?.opaqueMetadata.length).toBe(8192);
    }
  } finally {
    await f.close();
  }
});

test('TR08 simultaneous watches of different major versions preserve independent expiry and cursors', async () => {
  const f = await fixture(0);
  const v1 = f.a.watch('echo', 1);
  try {
    const first = await v1[Symbol.asyncIterator]().next();
    const lease = await f.b.publish('echo', 2, {}, (s) => s.close(), { offerId: 'echo-two', autoRenew: false });
    const v2 = f.a.watch('echo', 2);
    await v2[Symbol.asyncIterator]().next();
    expect(f.a.getCachedOffers('echo')[0]?.major).toBe(1);
    expect(f.a.getCachedOffers('echo', 2)[0]?.major).toBe(2);
    const cut = Date.now() + 90000;
    await Promise.all([lease.renew(120000), f.lease.renew(120000)]);
    for (const [sub, major] of [
      [v1, 1],
      [v2, 2],
    ] as const) {
      await until(sub, () => (f.a.getCachedOffers('echo', major)[0]?.expiresAt ?? 0) > cut);
      expect(f.a.getCachedOffers('echo', major)[0]?.major).toBe(major);
    }
    expect(first.value.items[0].expiresAt).toBeLessThan(cut);
    v2.close();
  } finally {
    v1.close();
    await f.close();
  }
});

test('TR08 late renewal responses cannot shrink the publisher lease or overwrite a replacement', async () => {
  const f = await fixture(1);
  const real = globalThis.fetch;
  const held = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  try {
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const response = await real(...args);
      held.resolve();
      await release.promise;
      return response;
    }, real);
    const old = f.lease.renew(10000);
    await held.promise;
    globalThis.fetch = real;
    await f.lease.renew(120000);
    release.resolve();
    await old;
    const before = Date.now;
    const future = before() + 15000;
    try {
      Date.now = () => future;
      const s = await f.open();
      await s.close();
    } finally {
      Date.now = before;
    }
    expect(f.incoming).toHaveLength(1);
  } finally {
    release.resolve();
    globalThis.fetch = real;
    await f.close();
  }
});

test('TR08 an earlier snapshot cannot undo a renewal or resurrect a withdrawn lease', async () => {
  const f = await fixture(0);
  const original = globalThis.fetch;
  const sub = f.a.watch('echo');
  try {
    await sub[Symbol.asyncIterator]().next();
    for (const operation of ['renew', 'withdraw']) {
      const captured = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const response = await original(...args);
        captured.resolve();
        await resume.promise;
        return response;
      }, original);
      const old = f.a.refreshOffers('echo');
      await captured.promise;
      globalThis.fetch = original;
      const expires = Date.now() + 90000;
      if (operation === 'renew') await f.lease.renew(120000);
      else await f.lease.withdraw();
      const fresh = () =>
        operation === 'renew'
          ? (f.a.getCachedOffers('echo')[0]?.expiresAt ?? 0) > expires
          : f.a.getCachedOffers('echo').length === 0;
      await until(sub, fresh);
      resume.resolve();
      await old;
      expect(fresh()).toBe(true);
    }
  } finally {
    globalThis.fetch = original;
    sub.close();
    await f.close();
  }
});
async function fixture(
  count = 1,
  policy: NetworkPolicy = {},
  chain = false,
  clock?: () => number,
  extra: Partial<NetworkProfile> = {},
  coordinator = false,
) {
  const allowed = new Set(['A-R0', 'R0-R1', 'R1-B']);
  const server = await TandemDirectoryServer.start({
    allowSelfRegistration: true,
    link: coordinator ? undefined : false,
    allowRelayEdge: (a: Principal, b: Principal) => !chain || allowed.has(`${a.instanceId}-${b.instanceId}`),
  });
  const nets: TandemNetwork[] = [];
  const stores = new Map<string, ReturnType<typeof createMemoryKeyStore>>();
  async function start(id: string, options: NetworkPolicy = {}) {
    const store = stores.get(id) ?? createMemoryKeyStore();
    stores.set(id, store);
    const net = await Tandem.open(
      'test',
      {
        instanceId: id,
        issuerId: server.issuerId,
        directoryUrl: server.directoryUrl,
        enableDirectListen: id.startsWith('R'),
        interfaceWatchIntervalMs: 0,
        monotonicNow: clock,
        ...(id.startsWith('R') ? extra : {}),
      },
      store,
      options,
    );
    nets.push(net);
    return net;
  }
  const a = await start('A');
  const { networkId } = await a.account.register({ accountId: 'group', requestId: 'reg' });
  const relays: TandemNetwork[] = [];
  const b = await start('B');
  for (let i = 0; i < count; i++) relays.push(await start(`R${i}`, policy));
  let expectedEpoch = 1;
  for (const net of [b, ...relays]) {
    const requestId = `join-${expectedEpoch}`;
    await net.account.signIn({ requestId, accountId: 'group', networkId });
    await a.account.approve({
      requestId: `approval-${expectedEpoch}`,
      joinRequestId: requestId,
      expectedEpoch: expectedEpoch++,
    });
    await net.account.claimDecision(requestId);
  }
  const received: Uint8Array[] = [];
  const incoming: TandemStream[] = [];
  const lease = await b.publish('echo', 1, {}, async (s) => {
    incoming.push(s);
    for (let data; (data = await s.read()) !== null; ) {
      received.push(data);
      await s.write(data);
    }
    await s.shutdownWrite();
  });
  const offers = () => a.refreshOffers('echo');
  const select = async () => a.select(await offers(), { intent });
  const open = async () => a.openRoutes(await select(), 'invoke', a.currentAppGrant);
  return {
    a,
    b,
    relays,
    start,
    received,
    incoming,
    offers,
    select,
    open,
    lease,
    server,
    async close() {
      await Promise.all(nets.map((n) => n.close()));
      await server.close();
    },
  };
}

test('TR01 coordinator ingress reaches a device relay with a direct exit', async () => {
  const f = await fixture(1, {}, false, undefined, {}, true);
  try {
    await f.a.updatePolicy({ allowLan: false, allowIpv6: false });
    const route = (await f.select()).find(r => r.relayCount === 1);
    expect(route).toBeDefined();
    const stream = await f.a.open(route!, 'invoke', f.a.currentAppGrant);
    const payload = text.encode('mixed ingress');
    await stream.write(payload);
    expect(await stream.read()).toEqual(payload);
    expect(f.relays[0]!.relayStatus().wireBytesTx).toBeGreaterThan(payload.length);
    expect(f.received).toHaveLength(1);
    await stream.close();
  } finally { await f.close(); }
});

test('TR01 default device carries a single encrypted request without operator link', async () => {
  const f = await fixture();
  try {
    expect((await f.select()).map((r) => r.relayCount)).toEqual([1]);
    const s = await f.open();
    const msg = text.encode('only the endpoint may read this');
    await s.write(msg);
    await s.shutdownWrite();
    expect(await s.read()).toEqual(msg);
    expect(await s.read()).toBeNull();
    expect(f.received).toEqual([msg]);
    expect(f.relays[0]!.relayStatus().wireBytesTx).toBeGreaterThan(msg.length);
    expect(
      f.a
        .drainObserveEvents()
        .some((e) => e.kind === 'route_evaluated' && e.decision === 'adopted' && e.relayCount === 1),
    ).toBe(true);
    await s.close();
  } finally {
    await f.close();
  }
});

test('TR06 sharedBudgetRef groups the ingress across targets, isolates direction and expires on network change', async () => {
  const f = await fixture(2);
  try {
    await f.relays[1]!.publish('echo', 1, {}, (s) => s.close());
    const offers = await f.offers();
    const costs = f.a.estimate(offers, intent);
    const toB = costs.filter((c) => c.offerKey.instanceId === 'B');
    const toR = costs.filter((c) => c.offerKey.instanceId === 'R1');
    const ref = toB[0]!.sharedBudgetRef;
    expect(ref).toMatch(/^b-[a-f0-9]{16}$/);
    expect(toR.find((r) => r.relayCount === 1)?.sharedBudgetRef).toBe(ref);
    expect(toR.find((r) => r.relayCount === 0)).not.toHaveProperty('sharedBudgetRef');
    expect(toB.find((r) => r.relayCount === 2)?.sharedBudgetRef).toBe(ref);
    expect(toB[1]!.sharedBudgetRef).not.toBe(ref);
    const send = f.a.estimate(offers, { ...intent, direction: 'send' }).find((r) => r.offerKey.instanceId === 'B');
    expect(send?.sharedBudgetRef).not.toBe(ref);
    await f.a.notifyNetworkChanged();
    const newRef = f.a
      .estimate(await f.offers(), intent)
      .find((r) => r.offerKey.instanceId === 'B')!.sharedBudgetRef;
    expect(newRef).toMatch(/^b-[a-f0-9]{16}$/);
    expect(newRef).not.toBe(ref);
  } finally {
    await f.close();
  }
});

test('TR06 legacy exit shares a local budget across different targets', async () => {
  const f = await fixture();
  try {
    const [offer] = await f.offers();
    const candidates = [offer!, { ...offer!, key: { ...offer!.key, ...f.relays[0]!.self } }].map((o) => ({
      ...o,
      endpoints: [{ path: 'relay' as const, address: 'https://legacy.invalid' }],
    }));
    const costs = f.a.estimate(candidates, intent);
    expect(costs[0]!.sharedBudgetRef).toMatch(/^b-[a-f0-9]{16}$/);
    expect(costs[0]!.sharedBudgetRef).toBe(costs[1]!.sharedBudgetRef);
    expect(f.b.estimate(candidates, intent)[0]?.sharedBudgetRef).not.toBe(costs[0]!.sharedBudgetRef);
  } finally {
    await f.close();
  }
});

test('TR08 renewal updates every live watch without fetching snapshots or touching unrelated services', async () => {
  const original = globalThis.fetch;
  for (const count of [2, 5, 20]) {
    const f = await fixture(count - 2);
    const nodes = [f.a, f.b, ...f.relays];
    const watches: ReturnType<TandemNetwork['watch']>[] = [];
    try {
      const leases = await Promise.all(
        nodes.map((n) => n.publish('provider', 1, {}, (s) => s.close(), { autoRenew: false })),
      );
      for (const node of nodes) {
        const watch = node.watch('provider');
        watches.push(watch);
        const first = await watch[Symbol.asyncIterator]().next();
        expect(first.value.items).toHaveLength(count);
      }
      const unrelated = f.a.watch('echo');
      watches.push(unrelated);
      await unrelated[Symbol.asyncIterator]().next();
      const untouched = f.a.getCachedOffers('echo');
      const initial = f.a.getCachedOffers('provider');
      const ops: string[] = [];
      globalThis.fetch = Object.assign((...args: Parameters<typeof fetch>) => {
        ops.push(JSON.parse(String(args[1]?.body)).op);
        return original(...args);
      }, original);
      const threshold = Date.now() + 90000;
      await Promise.all(leases.map((lease) => lease.renew(120000)));
      const settled = (check: (node: TandemNetwork) => boolean) =>
        Promise.all(nodes.map((node, i) => until(watches[i]!, () => check(node))));
      await settled(
        (n) => ops.includes('snapshot') || n.getCachedOffers('provider').every((o) => o.expiresAt >= threshold),
      );
      expect(ops.filter((op) => op === 'snapshot')).toHaveLength(0);
      expect(ops).toHaveLength(count);
      for (const node of nodes)
        expect(node.getCachedOffers('provider').filter((o) => o.expiresAt >= threshold)).toHaveLength(count);
      expect(f.a.getCachedOffers('echo')).toBe(untouched);
      expect(initial.every((o) => o.expiresAt < threshold)).toBe(true);
      const shortened = Date.now() + 15000;
      await leases[1]!.renew(10000);
      await settled((n) =>
        n.getCachedOffers('provider').some((o) => o.key.instanceId === 'B' && o.expiresAt < shortened),
      );
      expect(ops.filter((op) => op === 'snapshot')).toHaveLength(0);
      const changed = leases[0]!;
      await changed.update({ revision: 2 });
      await settled((n) =>
        n.getCachedOffers('provider').some((o) => o.key.instanceId === 'A' && o.revision === '2'),
      );
      expect(f.a.getCachedOffers('echo')).toBe(untouched);
      await changed.withdraw();
      await settled((n) => n.getCachedOffers('provider').length === count - 1);
      const observers = nodes.map((n) => n.observe());
      await f.a.account.revoke({
        requestId: 'revoke-provider',
        targetDeviceId: f.b.self.deviceId,
        expectedEpoch: count,
      });
      await Promise.all(
        nodes.map((n, i) =>
          until(
            observers[i]!,
            () => n === f.b || !n.getCachedOffers('provider').some((o) => o.key.instanceId === 'B'),
          ),
        ),
      );
      for (const obs of observers) obs.close();
    } finally {
      globalThis.fetch = original;
      for (const watch of watches) watch.close();
      await f.close();
    }
  }
});

test('TR08 subscriptions and pull diagnostics expose the same redacted event', async () => {
  const f = await fixture();
  try {
    await f.b.publish('secret-service', 1, {}, (s) => s.close());
    const obs = f.a.observe();
    f.a.select(await f.a.refreshOffers('secret-service'));
    const pushed = obs.poll(),
      drained = f.a.drainObserveEvents();
    expect(pushed[0]!.service).toBe('redacted');
    expect(pushed).toEqual(drained);
    obs.close();
  } finally {
    await f.close();
  }
});

test('TR02 persisted disabled device is excluded until explicitly enabled', async () => {
  const f = await fixture(1, { allowRelay: false });
  try {
    await f.relays[0]!.close();
    const r = await f.start('R0');
    expect(() => f.a.select(f.a.getCachedOffers('echo'))).toThrow();
    const offers = await f.offers();
    expect(() => f.a.select(offers)).toThrow();
    await r.setAllowRelay(true);
    expect((await f.select()).length).toBe(1);
    await f.a.updatePolicy({ serveRelay: false });
    await (await f.open()).close();
  } finally {
    await f.close();
  }
});

test('TR03 withdrawal invalidates the previous reservation generation', async () => {
  const f = await fixture();
  try {
    const old = await f.select();
    await f.relays[0]!.updatePolicy({ serveRelay: false });
    await f.relays[0]!.updatePolicy({ serveRelay: true });
    await expect(f.a.openRoutes(old, 'invoke', f.a.currentAppGrant)).rejects.toThrow();
    await (await f.open()).close();
    expect(f.received).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('TR04 concurrent reservations share one inter-relay socket until the last flow exits', async () => {
  const f = await fixture(2, {}, true);
  const connect = Bun.connect;
  let connections = 0;
  try {
    const routes = await f.select();
    Bun.connect = ((...args: Parameters<typeof Bun.connect>) => {
      connections++;
      return connect(...args);
    }) as typeof Bun.connect;
    const open = () => f.a.openRoutes(routes, 'invoke', f.a.currentAppGrant);
    const [first, second] = await Promise.all([open(), open()]);
    expect(connections).toBe(5);
    const third = await open();
    expect(connections).toBe(7);
    const data = crypto.getRandomValues(new Uint8Array(60000));
    for (let i = 0; i < 16; i++) await first.write(data, 'bulk');
    await second.write(text.encode('unrelated'));
    expect(await second.read()).toEqual(text.encode('unrelated'));
    for (let i = 0; i < 16; i++) expect(Buffer.compare((await first.read())!, data)).toBe(0);
    await first.cancel();
    await second.shutdownWrite();
    expect(await second.read()).toBeNull();
    await third.write(text.encode('alive'));
    expect(await third.read()).toEqual(text.encode('alive'));
    await third.shutdownWrite();
    expect(await third.read()).toBeNull();
    await Promise.all([second.close(), third.close()]);
    const next = await f.open();
    expect(connections).toBe(10);
    await next.close();
  } finally {
    Bun.connect = connect;
    await f.close();
  }
});

test('TR04 directional adjacency travels on a real reservation and expires with the relay generation', async () => {
  const f = await fixture(2, {}, true);
  const original = globalThis.fetch;
  try {
    const reports: unknown[] = [];
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      if (JSON.parse(String(args[1]?.body)).op === 'snapshot') {
        const res = await response.clone().json();
        reports.push(res.relayCandidates[0]?.paths[0]?.adjacency);
      }
      return response;
    }, original);
    const first = await f.open();
    expect(reports[0]).toBeUndefined();
    const snapshot = await f.offers();
    expect(reports[1]).toMatchObject({
      setupBucket: expect.any(Number),
      pressure: expect.any(Number),
      ageMs: expect.any(Number),
    });
    const ref = f.a.estimate(snapshot, intent)[0]!.routeRef;
    expect(f.a.estimate(await f.offers(), intent)[0]!.routeRef).toBe(ref);
    await first.close();
    await f.relays[1]!.notifyNetworkChanged();
    await f.offers();
    expect(reports[3]).toBeUndefined();
  } finally {
    globalThis.fetch = original;
    await f.close();
  }
});

test('TR04 ordered two-hop file, no common exit, interruption after dispatch', async () => {
  const f = await fixture(2, {}, true);
  try {
    expect((await f.select()).map((r) => r.relayCount)).toEqual([2]);
    const s = await f.open();
    const bytes = crypto.getRandomValues(new Uint8Array(32768));
    await s.write(bytes, 'bulk');
    expect(await s.read()).toEqual(bytes);
    for (const r of f.relays) expect(r.relayStatus().wireBytesRx).toBeGreaterThan(bytes.length);
    await f.relays[1]!.setAllowRelay(false);
    await expect(s.read()).rejects.toMatchObject({ code: 'delivery_unknown' });
    expect(f.received).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('TR01 operator registration uses the configured service port without adding a listener', async () => {
  const { createServer } = await import('node:net');
  const portProbe = createServer();
  await new Promise<void>((resolve) => portProbe.listen(0, '0.0.0.0', resolve));
  const port = (portProbe.address() as { port: number }).port;
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));
  const f = await fixture(1, {}, false, undefined, { directListenPort: port });
  try {
    const endpoints = f.relays[0]!.getDirectEndpoints().filter((ep) => ep.path !== 'local');
    expect(endpoints.length).toBeGreaterThan(0);
    expect(endpoints.every((ep) => ep.address.endsWith(`:${port}`))).toBe(true);
    await (await f.open()).close();
  } finally {
    await f.close();
  }
});

test('TR09 zero capacity causes no target connection before exit admission', async () => {
  const f = await fixture(1, { relayMaxFlows: 0 });
  const original = Bun.connect;
  let tcp = 0;
  try {
    Bun.connect = ((...args: Parameters<typeof Bun.connect>) => {
      tcp++;
      return original(...args);
    }) as typeof Bun.connect;
    await expect(f.open()).rejects.toThrow();
    expect(tcp).toBeLessThanOrEqual(1);
    expect(f.a.drainObserveEvents().some((e) => e.decision === 'rejected' && e.reason === 'over_quota')).toBe(
      true,
    );
    expect(f.received).toHaveLength(0);
  } finally {
    Bun.connect = original;
    await f.close();
  }
});

test('TR05 invalidation prevents delayed opens from committing', async () => {
  const f = await fixture();
  try {
    const routes = await f.select();
    const pending = expect(f.a.openRoutes(routes, 'invoke', f.a.currentAppGrant)).rejects.toThrow();
    await f.a.notifyNetworkChanged();
    await pending;
    await (await f.open()).close();
  } finally {
    await f.close();
  }
});

test('TR06 native hysteresis accepts only the third consecutive qualifying window after cooldown', () => {
  const lib = getNativeLibrary(),
    handle = lib.networkOpen({ appId: 't', instanceId: 'a' });
  try {
    for (const improvement of [19, 20, 21])
      for (const elapsed of [29999, 30000, 30001])
        for (const streak of [0, 1, 2]) {
          const result = lib.networkOp(handle, {
            op: 'rank',
            nowMs: elapsed,
            goal: 'interactive',
            streak,
            current: { rttMs: 100 },
            candidate: { rttMs: 100 - improvement },
          });
          expect(result.promote).toBe(improvement >= 20 && elapsed >= 30000 && streak === 2);
          expect(result.streak).toBe(improvement >= 20 ? streak + 1 : 0);
        }
  } finally {
    lib.networkClose(handle);
  }
});

test('TR06 directional costs, expiry, media budgets and observation-only ranking', async () => {
  let time = 0;
  const f = await fixture(2, {}, false, () => time);
  try {
    const offers = await f.offers();
    const interactive = { ...intent, maxRelays: 1 as const };
    const bulk = { ...interactive, goal: 'bulk' as const, expectedBytes: 1000000 };
    const paths = f.a.select(offers, { intent: interactive });
    const [r1, r2] = paths;
    f.a.recordRouteFeedback(r1!, { rttMs: 100, goodputBps: 100000000 });
    const bulkPaths = f.a.select(offers, { intent: bulk });
    f.a.recordRouteFeedback(bulkPaths[0]!, { rttMs: 100, goodputBps: 100000000 });
    const first = () => f.a.select(offers, { intent: interactive })[0]!.routeRef;
    time = 30000;
    for (const rttMs of [80, 80, 81, 80, 80]) {
      f.a.recordRouteFeedback(r2!, { rttMs, goodputBps: 1000000 });
      expect(first()).toBe(r1!.routeRef);
    }
    await f.a.updatePolicy({ routingMode: 'adaptive' });
    expect(first()).toBe(r1!.routeRef);
    f.a.recordRouteFeedback(r2!, { rttMs: 80, goodputBps: 1000000 });
    expect(first()).toBe(r2!.routeRef);
    expect(f.a.select(offers, { intent: bulk })[0]!.routeRef).toBe(r1!.routeRef);
    expect(f.a.estimate(offers, { ...interactive, direction: 'send' })[0]!.confidence).toBe(0);
    await f.a.updatePolicy({ routingMode: 'observe' });
    expect(first()).toBe(r1!.routeRef);
    expect(
      f.a.estimate(offers, { ...interactive, goal: 'realtime', bitrateBps: 2000000, lossLimitMilli: 5 }),
    ).toHaveLength(0);
    time += 120000;
    expect(f.a.estimate(offers, interactive)[1]!.reason).toBe('stale');
  } finally {
    await f.close();
  }
});

test('TR03 policy commit during target authorization rejects late ready in both orders', async () => {
  for (const first of ['close', 'ready'])
    for (const offset of [0, 1]) {
      let now = 0;
      const f = await fixture(1, {}, false, () => now);
      try {
        let transition: Promise<void> | undefined;
        const turnOff = () => {
          now += offset;
          transition = f.relays[0]!.updatePolicy({ serveRelay: false });
        };
        await f.b.updatePolicy({
          authorizeOpen: () => {
            if (first === 'close') turnOff();
            return true;
          },
        });
        if (first === 'close') await expect(f.open()).rejects.toThrow();
        else {
          const s = await f.open();
          const dropped = expect(s.read()).rejects.toThrow();
          turnOff();
          await dropped;
        }
        await transition;
        expect(f.received).toHaveLength(0);
        expect(f.relays[0]!.relayStatus().activeFlows).toBe(0);
      } finally {
        await f.close();
      }
    }
});

test('TR03 closing the target inside authorization prevents the handler from starting', async () => {
  const f = await fixture();
  try {
    let close: Promise<void> | undefined;
    await f.b.updatePolicy({
      authorizeOpen: () => {
        close = f.b.setAllowRelay(false);
        return true;
      },
    });
    await expect(f.open()).rejects.toThrow();
    await close;
    expect(f.incoming).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('TR04 modified signed path, cursor and application do not reach target', async () => {
  const f = await fixture(2, {}, true);
  const fetchReal = globalThis.fetch;
  try {
    for (const mutation of ['loop', 'skip', 'app', 'generation', 'direction', 'expired']) {
      let changed = false;
      globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const result = await fetchReal(...args);
        if (JSON.parse(String(args[1]?.body ?? '{}')).op !== 'open_link') return result;
        const body = await result.json(),
          p = body.ticket.permit;
        if (mutation === 'loop') p.path[2] = p.path[1];
        if (mutation === 'skip') p.path.splice(1, 1);
        if (mutation === 'app') p.key.appId = 'other';
        if (mutation === 'generation') p.path[2].generation = crypto.randomUUID();
        if (mutation === 'direction') p.direction = 'send';
        if (mutation === 'expired') p.expiry = 0;
        changed = true;
        return Response.json(body);
      }, fetchReal);
      await expect(f.open()).rejects.toThrow();
      expect(changed).toBe(true);
      expect(f.incoming).toHaveLength(0);
      for (const relay of f.relays) expect(relay.relayStatus().activeFlows).toBe(0);
    }
  } finally {
    globalThis.fetch = fetchReal;
    await f.close();
  }
});

test('TR05 late success and late failure cannot commit over the new network', async () => {
  const real = globalThis.fetch;
  for (const failed of [false, true]) {
    const f = await fixture();
    const held = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    try {
      const routes = await f.select();
      globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const response = await real(...args);
        held.resolve();
        await release.promise;
        if (failed) throw Error('delayed failure');
        return response;
      }, real);
      const pending = expect(f.a.openRoutes(routes, 'invoke', f.a.currentAppGrant)).rejects.toMatchObject({
        code: 'cancelled',
      });
      await held.promise;
      globalThis.fetch = real;
      await f.a.notifyNetworkChanged();
      const fresh = await f.open();
      release.resolve();
      await pending;
      await fresh.write(text.encode('fresh'));
      expect(await fresh.read()).toEqual(text.encode('fresh'));
      expect(f.received).toHaveLength(1);
      await fresh.close();
    } finally {
      release.resolve();
      globalThis.fetch = real;
      await f.close();
    }
  }
});

test('TR06 measured receive throughput is shared across services and isolated by direction', async () => {
  const f = await fixture();
  try {
    await f.b.publish('second', 1, {}, async (s) => s.close());
    const receive = { ...intent, direction: 'receive' as const, goal: 'bulk' as const, expectedBytes: 1048576 };
    const route = f.a.select(await f.offers(), { intent: receive })[0]!;
    const s = await f.a.open(route, 'invoke', f.a.currentAppGrant);
    for (let i = 0; i < 8; i++) {
      await s.write(new Uint8Array(32768), 'bulk');
      expect((await s.read())?.byteLength).toBe(32768);
    }
    await s.shutdownWrite();
    expect(await s.read()).toBeNull();
    await s.close();
    const second = await f.a.refreshOffers('second');
    expect(f.a.estimate(second, receive)[0]?.goodputBps ?? 0).toBeGreaterThan(0);
    expect(f.a.estimate(second, { ...receive, direction: 'send' })[0]?.goodputBps).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('TR07 half-close releases peer stream once, no reads after cancel', async () => {
  const f = await fixture();
  try {
    const s = await f.open();
    await s.write(text.encode('one'));
    await s.shutdownWrite();
    expect(await s.read()).toEqual(text.encode('one'));
    expect(await s.read()).toBeNull();
    await s.cancel();
    await s.close();
    expect(f.a.drainObserveEvents().filter((e) => e.kind === 'closed' && e.streamId === s.streamId)).toHaveLength(
      1,
    );
    expect(f.relays[0]!.getDirectEndpoints().length).toBeGreaterThan(0);
    expect(s.route.relayCount).toBe(1);
  } finally {
    await f.close();
  }
});

test('TR07 same-kind rebind authenticates the new device path and preserves the original stream', async () => {
  const f = await fixture(2);
  try {
    const s = await f.open();
    const first = s.route.routeRef;
    await s.write(text.encode('before'));
    expect(await s.read()).toEqual(text.encode('before'));
    expect(await s.switchRoute('relay')).toBe(true);
    expect(s.route.routeRef).not.toBe(first);
    expect(s.route.relayCount).toBe(1);
    await s.write(text.encode('after'));
    expect(await s.read()).toEqual(text.encode('after'));
    expect(f.incoming).toHaveLength(1);
    expect(f.received.map((bytes) => new TextDecoder().decode(bytes))).toEqual(['before', 'after']);
    await s.close();
  } finally {
    await f.close();
  }
});

test('TR08 read-only selection caps candidates and does not open standby flows', async () => {
  for (const n of [2, 5, 20]) {
    const f = await fixture(n);
    try {
      const offers = await f.offers();
      expect(f.a.select(offers, { intent: { ...intent, maxRelays: 1 } })).toHaveLength(Math.min(n, 3));
      const obs = f.a.observe();
      for (let i = 0; i < 32; i++) {
        f.a.estimate(offers, intent);
        obs.poll();
      }
      obs.close();
      for (const r of f.relays) expect(r.relayStatus().activeFlows).toBe(0);
    } finally {
      await f.close();
    }
  }
});

test('TR09 quota is transient and offline directory cannot issue a new grant', async () => {
  const f = await fixture(1, { relayMaxFlows: 1 });
  try {
    const s = await f.open();
    await expect(f.open()).rejects.toThrow();
    await s.close();
    const routes = await f.select();
    f.a.setCoordinatorOfflineForTest(true);
    await expect(f.a.openRoutes(routes, 'invoke', f.a.currentAppGrant)).rejects.toThrow();
    f.a.setCoordinatorOfflineForTest(false);
    await (await f.open()).close();
  } finally {
    await f.close();
  }
});

test('TR10 bulk cancellation does not terminate an independent interactive flow', async () => {
  const f = await fixture();
  try {
    const [bulk, interactive] = await Promise.all([f.open(), f.open()]);
    await bulk.write(new Uint8Array(60000), 'bulk');
    await interactive.write(text.encode('ping'));
    await bulk.cancel();
    expect(await interactive.read()).toEqual(text.encode('ping'));
    expect(interactive.route.relayCount).toBe(1);
    await interactive.close();
  } finally {
    await f.close();
  }
});

test('TR10 reserve interactive capacity when bulk reaches its flow budget', async () => {
  const f = await fixture(1, { relayMaxFlows: 2 });
  try {
    const offers = await f.offers();
    const bulk = () =>
      f.a.openRoutes(f.a.select(offers, { intent: { ...intent, goal: 'bulk' } }), 'file', f.a.currentAppGrant);
    const transfer = await bulk();
    await expect(bulk()).rejects.toThrow();
    const interactive = await f.open();
    await interactive.write(text.encode('ping'));
    expect(await interactive.read()).toEqual(text.encode('ping'));
    await interactive.close();
    await transfer.cancel();
    await (await bulk()).close();
  } finally {
    await f.close();
  }
});

test('TR02 missing serve preference on old disabled configuration defaults only that preference', async () => {
  const store = createMemoryKeyStore();
  await store.set('tandem:relay:sample:issuer:legacy', text.encode('{"allowRelay":false}'));
  const node = await Tandem.open(
    'sample',
    { directoryUrl: 'http://127.0.0.1:1', issuerId: 'issuer', instanceId: 'legacy' },
    store,
  );
  try {
    expect(node.relayStatus()).toMatchObject({ allowRelay: false, serveRelay: true, available: false });
  } finally {
    await node.close();
  }
});

test('TR09 expired and foreign scoped offers are filtered before any connection', async () => {
  const f = await fixture();
  try {
    const offer = (await f.offers())[0]!;
    for (const field of ['accountId', 'appId', 'networkId', 'issuerId']) {
      expect(f.a.estimate([{ ...offer, key: { ...offer.key, [field]: 'other' } }], intent)).toHaveLength(0);
    }
    expect(f.a.estimate([{ ...offer, expiresAt: Date.now() - 1 }], intent)).toHaveLength(0);
    expect(f.a.estimate([offer], { ...intent, maxRelays: 0 })).toHaveLength(0);
    expect(f.relays[0]!.relayStatus().activeFlows).toBe(0);
  } finally {
    await f.close();
  }
});

test('TR03 cancelling after selection does not let stale direct or relay policy through', async () => {
  const f = await fixture(2, {}, true);
  try {
    const old = await f.select();
    await f.a.setAllowRelay(false);
    await expect(f.a.openRoutes(old, 'invoke', f.a.currentAppGrant)).rejects.toThrow();
    expect(f.a.estimate(await f.offers(), intent)).toHaveLength(0);
    await f.a.setAllowRelay(true);
    await f.b.updatePolicy({ suspended: true });
    await expect(f.select()).rejects.toThrow();
    await f.b.updatePolicy({ suspended: false });
    const s = await f.open();
    expect(s.route.relayCount).toBe(2);
    await s.close();
    expect(f.received).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('TR08 bounded redacted observations distinguish validation, adoption and rejection', async () => {
  const f = await fixture();
  try {
    const obs = f.a.observe();
    const s = await f.open();
    await s.close();
    const events = obs.poll().filter((e) => e.streamId === s.streamId);
    expect(events.filter((e) => e.kind === 'route_evaluated').map((e) => e.decision)).toEqual([
      'predicted',
      'validated',
      'adopted',
    ]);
    for (const e of events) {
      expect(JSON.stringify(e)).not.toContain(f.b.self.deviceId);
      expect(JSON.stringify(e)).not.toContain('http:');
    }
    expect(events.find((e) => e.decision === 'validated')?.rttMs).toBeGreaterThan(0);
    expect(events.filter((e) => e.kind === 'closed')).toHaveLength(1);
    obs.close();
  } finally {
    await f.close();
  }
});

test('TR02 disabled operator pool reports policy denial before advertising or accepting', async () => {
  const server = await TandemDirectoryServer.start({
    allowDeviceRelays: false,
    allowSelfRegistration: true,
    link: false,
  });
  const net = await Tandem.open(
    'test',
    { directoryUrl: server.directoryUrl, issuerId: server.issuerId, instanceId: 'device' },
    createMemoryKeyStore(),
  );
  try {
    await net.account.register({ accountId: 'tenant', requestId: 'reg' });
    expect(net.relayStatus()).toMatchObject({ available: false, reason: 'policy_denied', serveRelay: true });
  } finally {
    await net.close();
    await server.close();
  }
});

test('TR02 pending, failed and malformed preference reads fail closed', async () => {
  const store = createMemoryKeyStore(),
    gate = Promise.withResolvers<Uint8Array | null>();
  const profile = { directoryUrl: 'http://127.0.0.1:1', issuerId: 'isolated', instanceId: 'X' };
  const calls: string[] = [];
  const pending = Tandem.open('test', profile, {
    ...store,
    get(key) {
      calls.push(key);
      return gate.promise;
    },
  });
  expect(calls).toEqual(['tandem:relay:test:isolated:X']);
  gate.reject(Error('read failed'));
  await expect(pending).rejects.toThrow('read failed');
  await expect(
    Tandem.open('test', profile, {
      ...store,
      get() {
        return text.encode('{}');
      },
    }),
  ).rejects.toThrow();
});

test('TR03 suspend, disable and revoke stop a live reservation and reject late ready', async () => {
  for (const op of ['suspend', 'disable', 'revoke']) {
    const f = await fixture();
    try {
      const r = f.relays[0]!,
        s = await f.open();
      const drop = expect(s.read()).rejects.toMatchObject({ code: 'transportFailedBeforeDispatch' });
      if (op === 'revoke')
        await f.a.account.revoke({ requestId: 'cut', targetDeviceId: r.self.deviceId, expectedEpoch: 3 });
      else await r.updatePolicy(op === 'suspend' ? { suspended: true } : { allowRelay: false });
      await drop;
      expect(r.relayStatus().activeFlows).toBe(0);
      await expect(s.write(text.encode('late'))).rejects.toThrow();
      expect(f.received).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
});

test('TR04 rejected stale exit falls back before writing, no second handler delivery', async () => {
  const f = await fixture(2);
  try {
    const routes = await f.select();
    await f.relays[0]!.close();
    const s = await f.a.openRoutes(routes, 'invoke', f.a.currentAppGrant);
    await s.write(text.encode('one'));
    expect(await s.read()).toEqual(text.encode('one'));
    expect(f.received).toHaveLength(1);
    await s.close();
    await f.b.updatePolicy({ allowLan: false, allowIpv6: false });
    await expect(f.select()).rejects.toThrow();
  } finally {
    await f.close();
  }
});

test('TR05 an old route copy cannot become a legacy route after a network change', async () => {
  const f = await fixture();
  try {
    const r = (await f.select())[0]!;
    await f.a.notifyNetworkChanged();
    await expect(f.a.open({ ...r }, 'invoke', f.a.currentAppGrant)).rejects.toMatchObject({ code: 'cancelled' });
    const s = await f.open();
    f.a.recordRouteFeedback(r, { rttMs: 99999 });
    expect(f.a.estimate(await f.offers(), intent)[0]!.rttMs).not.toBe(99999);
    await s.close();
  } finally {
    await f.close();
  }
});

test('TR07 late buffered plaintext is discarded on cancel, terminal exactly once', async () => {
  const f = await fixture();
  try {
    const s = await f.open();
    await f.incoming[0]!.write(text.encode('queued'));
    await f.incoming[0]!.shutdownWrite();
    await s.write(text.encode('barrier'));
    await s.cancel();
    await expect(s.read()).rejects.toMatchObject({ code: 'cancelled' });
  } finally {
    await f.close();
  }
});

test('TR07 out-of-order and duplicate encrypted segments across a leg change, 32 replay schedules', async () => {
  const f = await fixture();
  try {
    const lib = getNativeLibrary(),
      route = (await f.select())[0]!;
    for (let seed = 0; seed < 32; seed++) {
      const key = crypto.getRandomValues(new Uint8Array(32));
      const wire = (n: number) => lib.sealFrame(key, 2, 1, BigInt(n), new Uint8Array([n]));
      let feed: (frame: Uint8Array) => void = () => {},
        closed = 0;
      const leg = () => ({
        send() {},
        close() {},
        pauseFrames() {},
        pipeTo() {},
        setHandlers(fn: typeof feed) {
          feed = fn;
        },
      });
      const s = new TandemStream({
        lib,
        streamId: `schedule-${seed}`,
        route,
        peer: f.b.self,
        txKey: key,
        rxKey: key,
        leg: leg(),
        onObserve: (e) => {
          if (e.kind === 'closed') closed++;
        },
      });
      const original = feed;
      const first = seed & 1 ? 1 : 2;
      feed(wire(first));
      if (seed & 2) feed(wire(first));
      let next: (frame: Uint8Array) => void = () => {};
      s.attachNewLeg(
        {
          ...leg(),
          setHandlers(fn) {
            next = fn;
          },
        },
        'relay',
      );
      if (seed & 4) original(wire(3));
      next(wire(3 - first));
      next(wire(2));
      expect(await s.read()).toEqual(new Uint8Array([1]));
      expect(await s.read()).toEqual(new Uint8Array([2]));
      next(wire(3));
      if (seed & 8) await s.shutdownWrite();
      await s.cancel();
      if (seed & 16) await s.shutdownWrite();
      next(wire(4));
      await s.close();
      await expect(s.read()).rejects.toMatchObject({ code: 'cancelled' });
      expect(closed).toBe(1);
    }
  } finally {
    await f.close();
  }
});

test('TR08 slow and fast observers retain independent terminal events and hide stable ids', async () => {
  const f = await fixture();
  try {
    const slow = f.a.observe(),
      fast = f.a.observe(),
      s = await f.open();
    await s.close();
    const offers = await f.offers();
    for (let n = 0; n < 300; n++) f.a.select(offers);
    for (const obs of [fast, slow]) {
      const events = obs.poll();
      expect(events.filter((e) => e.kind === 'closed' && e.streamId === s.streamId)).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain(f.b.self.deviceId);
      obs.close();
    }
  } finally {
    await f.close();
  }
});

test('TR09 bounded device allowance rejects large requests without consuming future preference', async () => {
  const f = await fixture(1, { relayByteLimit: 8192 });
  try {
    const s = await f.open();
    await s.write(new Uint8Array(8193));
    await expect(s.read()).rejects.toMatchObject({ code: 'delivery_unknown' });
    expect(f.received).toHaveLength(0);
    expect(f.relays[0]!.relayStatus().serveRelay).toBe(true);
    await (await f.open()).close();
  } finally {
    await f.close();
  }
});

test('TR10 actual media and ordered input survive competing bulk cancellation', async () => {
  const f = await fixture(2, {}, true);
  try {
    const bulk = await f.open(),
      media = await f.open();
    const frame = new Uint8Array(2400).fill(85);
    frame.set([2, 84, 82, 1, 1, 1, 85, 1, 64, 0, 180, 0, 0, 0, 1, 85, 85, 0, 0, 0, 1]);
    await bulk.write(new Uint8Array(60000), 'bulk');
    await media.sendMediaFrame(frame, 1);
    await media.sendInput(new Uint8Array([12, 1, 4, 0, 0]));
    await media.sendInput(new Uint8Array([12, 0, 4, 0, 0]));
    await bulk.cancel();
    await media.write(text.encode('barrier'));
    expect(await media.read()).toEqual(text.encode('barrier'));
    const peer = f.incoming[1]!;
    expect(peer.pollMediaFrames()).toEqual([frame]);
    expect(peer.pollInputEvents()).toHaveLength(2);
    await media.close();
  } finally {
    await f.close();
  }
});
