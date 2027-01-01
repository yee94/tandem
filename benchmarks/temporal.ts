// Run against a release library with the real directory and sockets. The
// runner exits on the first mismatch, without retrying or advancing time.
import { strict as assert } from 'node:assert';
import { Tandem, TandemDirectoryServer, createMemoryKeyStore, type TandemNetwork } from '../sdk/network.ts';
import { getNativeLibrary } from '../sdk/native.ts';

const seeds = Number(process.env.SCHEDULES ?? 32);
assert.ok(Number.isInteger(seeds) && seeds > 0 && seeds <= 1000);
const lib = getNativeLibrary();
const rank = lib.networkOpen({ appId: 'bench', instanceId: 'ranking' });
const intent = { goal: 'interactive', direction: 'duplex' } as const;
const original = globalThis.fetch;
const wall = Date.now;
for (let seed = 0; seed < seeds; seed++) {
  const reverse = !!(seed & 1);
  const gap = (seed >> 1) & 1;
  const variant = reverse ? 'reverse' : 'forward';
  const kinds = gap ? [variant] : [variant, 'same_timestamp'];
  let clock = 0;
  let assertions = 0;
  const equal = (actual: unknown, expected: unknown) => {
    assert.deepEqual(actual, expected);
    assertions++;
  };
  const rejects = async (p: Promise<unknown>) => {
    await assert.rejects(p);
    assertions++;
  };
  const record = (id: string, description: string, variantKinds: string[], schedule: string[]) => {
    assert.ok(assertions > 0);
    console.log(
      JSON.stringify({
        kind: 'case',
        repo: 'tandem',
        id,
        variant: description,
        variantKinds,
        seed,
        testName: `${id} ${description}`,
        file: 'benchmarks/temporal.ts',
        status: 'passed',
        attempts: 1,
        assertions,
        schedule,
      }),
    );
    assertions = 0;
  };
  const accountId = `sample-${seed}`;
  const payload = new Uint8Array(32 + seed * 43).fill(seed % 256);
  let chain = false;
  const edges = new Set(['A-R1', 'R1-R2', 'R2-B']);
  const server = await TandemDirectoryServer.start({
    allowSelfRegistration: true,
    link: false,
    allowRelayEdge: (a, b) =>
      chain ? edges.has(`${a.instanceId}-${b.instanceId}`) : a.instanceId === 'R1' || b.instanceId === 'R1',
  });
  const nodes: TandemNetwork[] = [];
  try {
    const start = async (instanceId: string) => {
      const n = await Tandem.open(
        'test',
        {
          issuerId: server.issuerId,
          directoryUrl: server.directoryUrl,
          instanceId,
          monotonicNow: () => clock,
          interfaceWatchIntervalMs: 0,
          enableDirectListen: instanceId.startsWith('R'),
        },
        createMemoryKeyStore(),
      );
      nodes.push(n);
      return n;
    };
    const a = await start('A');
    const { networkId } = await a.account.register({ accountId, requestId: 'owner' });
    const b = await start('B'),
      r = await start('R1'),
      exit = await start('R2');
    let epoch = 1;
    for (const node of seed & 4 ? [r, b, exit] : [b, r, exit]) {
      const requestId = `join-${epoch}`;
      await node.account.signIn({ requestId, accountId, networkId });
      await a.account.approve({ requestId: `allow-${epoch}`, joinRequestId: requestId, expectedEpoch: epoch++ });
      await node.account.claimDecision(requestId);
    }
    let deliveries = 0;
    const lease = await b.publish(
      'echo',
      1,
      {},
      async (stream) => {
        for (let chunk; (chunk = await stream.read()) !== null; ) {
          deliveries++;
          await stream.write(chunk);
        }
        await stream.shutdownWrite();
      },
      { autoRenew: false },
    );
    const offers = () => a.refreshOffers('echo');
    const open = async (goal: 'bulk' | 'interactive' = 'interactive') =>
      a.openRoutes(a.select(await offers(), { intent: { ...intent, goal } }), 'seed', a.currentAppGrant);
    const s = await open();
    equal(s.route.relayCount, 1);
    await s.write(payload);
    equal(await s.read(), payload);
    equal(deliveries, 1);
    await s.shutdownWrite();
    equal(await s.read(), null);
    await s.close();
    record(
      'TR01',
      'default encrypted request',
      ['forward'],
      [`payload=${payload.length}`, 'write', 'echo', 'half-close'],
    );

    await r.updatePolicy({ serveRelay: false });
    equal(a.estimate(await offers(), intent).length, 0);
    equal(r.relayStatus().available, false);
    await r.updatePolicy({ serveRelay: true });
    equal(a.estimate(await offers(), intent).length, 1);
    record(
      'TR02',
      'disable and re-enable forwarding',
      ['forward', 'capability_disabled'],
      ['disabled', 'select', 'enabled', 'select'],
    );

    const stale = await offers();
    const before = a.select(stale, { intent });
    const disable = () => r.updatePolicy(seed & 8 ? { suspended: true } : { allowRelay: false });
    if (!reverse) {
      await disable();
      clock += gap;
      await rejects(a.openRoutes(before, 'seed', a.currentAppGrant));
    } else {
      const ready = await a.openRoutes(before, 'seed', a.currentAppGrant);
      const disconnected = rejects(ready.read());
      clock += gap;
      await disable();
      await disconnected;
      await rejects(ready.write(payload));
    }
    equal(r.relayStatus().activeFlows, 0);
    equal(deliveries, 1);
    await r.updatePolicy({ allowRelay: true, suspended: false });
    await rejects(a.openRoutes(before, 'seed', a.currentAppGrant));
    record(
      'TR03',
      'policy and admission',
      [...kinds, 'capability_disabled'],
      [reverse ? 'open then disable' : 'disable then open', `gap=${gap}`, 'reenable', 'replay stale route'],
    );

    chain = true;
    if (reverse) {
      const pair = await open();
      equal(pair.route.relayCount, 2);
      await pair.write(payload);
      equal(await pair.read(), payload);
      const drop = rejects(pair.read());
      await exit.setAllowRelay(false);
      await drop;
      equal(deliveries, 2);
    } else {
      const pair = a.select(await offers(), { intent });
      equal(pair[0]?.relayCount, 2);
      await exit.setAllowRelay(false);
      await rejects(a.openRoutes(pair, 'seed', a.currentAppGrant));
      equal(deliveries, 1);
    }
    await exit.setAllowRelay(true);
    record(
      'TR04',
      'exit disruption around dispatch',
      [variant],
      [reverse ? 'deliver then stop exit' : 'stop exit then open', 'restore exit'],
    );

    const routes = a.select(await offers(), { intent });
    const held = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      held.resolve();
      await release.promise;
      if (seed & 16) throw Error('late failure');
      return response;
    }, original);
    const interrupted = rejects(a.openRoutes(routes, 'seed', a.currentAppGrant));
    await held.promise;
    globalThis.fetch = original;
    await a.notifyNetworkChanged();
    if (!reverse) {
      release.resolve();
      await interrupted;
    }
    clock += gap;
    const fresh = await open();
    if (reverse) {
      release.resolve();
      await interrupted;
    }
    await fresh.write(payload);
    equal(await fresh.read(), payload);
    await fresh.close();
    record('TR05', 'old completion versus new route', kinds, [
      'hold',
      'invalidate',
      reverse ? 'new before old' : 'old before new',
      `gap=${gap}`,
      seed & 16 ? 'failure' : 'success',
      'echo',
    ]);

    for (const delta of [-1, 0, 1]) {
      const boundary = delta < 0 ? 'boundary_before' : delta ? 'boundary_after' : 'boundary_exact';
      for (const pct of [19, 20, 21])
        for (const streak of [0, 1, 2]) {
          const result = lib.networkOp(rank, {
            op: 'rank',
            goal: 'interactive',
            streak,
            nowMs: 30000 + delta,
            current: { rttMs: 100 * (seed + 1) },
            candidate: { rttMs: (100 - pct) * (seed + 1) },
          });
          equal(result.promote, pct >= 20 && delta >= 0 && streak === 2);
        }
      record(
        'TR06',
        `cooldown ${30000 + delta}`,
        ['forward', boundary],
        [`rtt=${100 * (seed + 1)}`, '19/20/21 percent', '1/2/3 windows'],
      );
    }

    const duplex = await open();
    await duplex.write(payload);
    equal(await duplex.read(), payload);
    if (reverse) {
      await duplex.cancel();
      clock += gap;
      await duplex.shutdownWrite();
    } else {
      await duplex.shutdownWrite();
      clock += gap;
      await duplex.cancel();
    }
    await duplex.close();
    equal(
      a.drainObserveEvents().filter((ev) => ev.streamId === duplex.streamId && ev.kind === 'closed').length,
      1,
    );
    await rejects(duplex.write(payload));
    record('TR07', 'half close versus cancel', kinds, [
      'echo',
      reverse ? 'cancel then half close' : 'half close then cancel',
      `gap=${gap}`,
      'closed once',
    ]);

    const sub = a.watch('echo');
    const it = sub[Symbol.asyncIterator]();
    equal((await it.next()).value.type, 'snapshot');
    let pulls = 0;
    globalThis.fetch = Object.assign((...args: Parameters<typeof fetch>) => {
      if (JSON.parse(String(args[1]?.body)).op === 'snapshot') pulls++;
      return original(...args);
    }, original);
    const min = wall() + 90000;
    await lease.renew(120000 + seed);
    const update = await it.next();
    equal(update.value.reason, 'renewed');
    equal(a.getCachedOffers('echo')[0]!.expiresAt >= min, true);
    equal(pulls, 0);
    globalThis.fetch = original;
    sub.close();
    record(
      'TR08',
      'change lease without pulling',
      ['forward'],
      ['watch', `renew=${120000 + seed}`, 'consume delta'],
    );

    const offer = (await offers())[0]!;
    const expires = wall() + seed + 100;
    for (const delta of [-1, 0, 1]) {
      const boundary = delta < 0 ? 'boundary_before' : delta ? 'boundary_after' : 'boundary_exact';
      Date.now = () => expires + delta;
      try {
        equal(a.estimate([{ ...offer, expiresAt: expires }], intent).length, delta < 0 ? 1 : 0);
      } finally {
        Date.now = wall;
      }
      record('TR09', `lease expiry ${delta}`, ['forward', boundary], [`expiry-offset=${delta}`, 'estimate']);
    }

    const first = await open(reverse ? 'interactive' : 'bulk');
    const second = await open(reverse ? 'bulk' : 'interactive');
    const [bulk, chat] = reverse ? [second, first] : [first, second];
    await bulk.write(payload, 'bulk');
    await chat.write(payload);
    if (reverse) equal(await chat.read(), payload);
    await bulk.cancel();
    if (!reverse) equal(await chat.read(), payload);
    await chat.write(payload);
    equal(await chat.read(), payload);
    await chat.close();
    record(
      'TR10',
      'bulk cancellation versus interactive response',
      [variant],
      [
        reverse ? 'interactive then bulk' : 'bulk then interactive',
        reverse ? 'echo then cancel' : 'cancel then echo',
        'echo again',
      ],
    );
  } finally {
    Date.now = wall;
    globalThis.fetch = original;
    await Promise.all(nodes.map((n) => n.close()));
    await server.close();
  }
}
lib.networkClose(rank);
