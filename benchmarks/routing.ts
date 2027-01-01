/** Run one cohort in a process. SDK_ENTRY can point at the previous Bun SDK. */
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import type { TandemNetwork, TandemStream, Principal } from '../sdk/network.ts';

const sdk: typeof import('../sdk/network.ts') = await import(resolve(process.env.SDK_ENTRY ?? 'sdk/network.ts'));
const old: typeof sdk = process.env.OLD_ENTRY ? await import(resolve(process.env.OLD_ENTRY)) : sdk;
const mode = process.argv[2] ?? 'observe';
const topology = process.argv[3] ?? 'device';
const n = Number(process.env.ROUNDS ?? 50);
const direct = topology === 'direct',
  native = topology === 'native',
  chain = topology === 'chain';
const edges = new Set(['A-R1', 'R1-R2', 'R2-B']);
const directory = process.env.OLD_DIRECTORY === '1' ? old : sdk;
const server = await directory.TandemDirectoryServer.start({
  allowSelfRegistration: true,
  nativeLibPath: process.env.OLD_DIRECTORY === '1' ? process.env.OLD_LIB : undefined,
  ...(!native && mode !== 'baseline' ? { link: false as const } : {}),
  allowRelayEdge: (a: Principal, b: Principal) => !chain || edges.has(`${a.instanceId}-${b.instanceId}`),
});
const nets: TandemNetwork[] = [];
const encoder = new TextEncoder();
const ping = encoder.encode('sample');
const data = crypto.getRandomValues(new Uint8Array(60000));
const frame = new Uint8Array(2400).fill(85);
frame.set([2, 84, 82, 1, 1, 1, 85, 1, 64, 0, 180, 0, 0, 0, 1, 85, 85, 0, 0, 0, 1]);
const input = new Uint8Array([12, 1, 4, 0, 0]);
const stats = (v: number[]) => {
  v.sort((a, b) => a - b);
  const q = (p: number) => +v[Math.ceil(p * v.length) - 1]!.toFixed(3);
  return { p50: q(0.5), p95: q(0.95), p99: q(0.99) };
};
const cpu = process.cpuUsage();
let connects = 0;
const connect = Bun.connect;
try {
  let networkId = '';
  const accountId = 'bench';
  for (const instanceId of ['A', 'B', ...(!direct && !native ? (chain ? ['R1', 'R2'] : ['R1']) : [])]) {
    const i = nets.length,
      legacy = process.env.OLD_PEER === instanceId;
    const module = legacy ? old : sdk;
    const node = await module.Tandem.open(
      'bench',
      {
        issuerId: server.issuerId,
        directoryUrl: server.directoryUrl,
        instanceId,
        nativeLibPath: legacy ? process.env.OLD_LIB : undefined,
        enableDirectListen: direct || instanceId.startsWith('R'),
        interfaceWatchIntervalMs: 0,
      },
      module.createMemoryKeyStore(),
      { routingMode: mode as 'adaptive' },
    );
    nets.push(node);
    const requestId = `request-${i}`;
    if (!i) ({ networkId } = await node.account.register({ requestId, accountId }));
    else {
      await node.account.signIn({ requestId, accountId, networkId });
      await nets[0]!.account.approve({ requestId: `approve-${i}`, joinRequestId: requestId, expectedEpoch: i });
      await node.account.claimDecision(requestId);
    }
  }
  let delivered = 0;
  const a = nets[0]!,
    b = nets[1]!;
  const lease = await b.publish('sample', 1, {}, async (s: TandemStream) => {
    for (let chunk; (chunk = await s.read()) !== null; ) {
      if (chunk.length === 1) {
        if (s.pollMediaFrames().length !== 1 || s.pollInputEvents().length !== 1)
          throw Error('Missing media or input');
      }
      delivered++;
      await s.write(chunk);
    }
    await s.shutdownWrite();
  });
  const offers = await a.refreshOffers('sample');
  Bun.connect = ((...args: Parameters<typeof Bun.connect>) => {
    connects++;
    return connect(...args);
  }) as typeof Bun.connect;
  const echo: number[] = [],
    media: number[] = [],
    bulk: number[] = [],
    setup: number[] = [];
  const open = async () => {
    const routes = a.select(offers, { intent: { goal: 'interactive', direction: 'duplex' } });
    const stream = await a.openRoutes(routes, 'bench', a.currentAppGrant);
    assert.equal(stream.route.path, direct ? 'lan' : 'relay');
    if (!native && !direct) assert.equal(stream.route.relayCount, chain ? 2 : 1);
    return stream;
  };
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const s = await open();
    setup.push(performance.now() - t);
    await s.write(ping);
    assert.deepEqual(await s.read(), ping);
    echo.push(performance.now() - t);
    const t1 = performance.now();
    await s.sendMediaFrame(frame, 1);
    await s.sendInput(input);
    await s.write(Uint8Array.of(1));
    assert.deepEqual(await s.read(), Uint8Array.of(1));
    media.push(performance.now() - t1);
    const t2 = performance.now();
    await s.write(data, 'bulk');
    assert.deepEqual(await s.read(), data);
    bulk.push((data.length * 16) / (performance.now() - t2) / 1000);
    await s.shutdownWrite();
    assert.equal(await s.read(), null);
    await s.close();
  }
  assert.equal(delivered, 3 * n);
  assert.equal(connects, n * (direct ? 1 : chain ? 3 : 2));
  const result = {
    oldDirectory: process.env.OLD_DIRECTORY === '1',
    mode,
    topology,
    oldPeer: process.env.OLD_PEER,
    n,
    connections: connects,
    delivered,
    setupMs: stats(setup),
    firstEchoMs: stats(echo),
    frameToAckMs: stats(media),
    echoMbps: stats(bulk),
    cpu: process.cpuUsage(cpu),
    maxRss: process.resourceUsage().maxRSS,
    relayWire: nets.slice(2).map((net) => net.relayStatus().wireBytesTx),
  };
  console.log(JSON.stringify(result));
  await lease.withdraw();
} finally {
  Bun.connect = connect;
  await Promise.all(nets.map((node) => node.close()));
  await server.close();
}
