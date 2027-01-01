// Compare one mode per process. Instrument transport boundaries only, never log payloads.
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
const mode = process.argv[2] ?? 'observe';
const duration = Number(process.env.IDLE_MS ?? 1800000);
const sdk = await import(resolve(process.env.SDK_ENTRY ?? 'sdk/network.ts'));
const originalFetch = globalThis.fetch,
  originalConnect = Bun.connect,
  originalSend = WebSocket.prototype.send;
let measuring = false;
const metrics = { connections: 0, control: 0, controlBytes: 0, renew: 0, renewBytes: 0, periodic: 0, timers: 0 };
globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
  if (measuring) {
    const body = String(args[1]?.body ?? '{}');
    if (JSON.parse(body).op === 'renew') {
      metrics.renew++;
      metrics.renewBytes += Buffer.byteLength(body);
    } else {
      metrics.control++;
      metrics.controlBytes += Buffer.byteLength(body);
    }
  }
  return originalFetch(...args);
}, originalFetch);
Bun.connect = ((...args: Parameters<typeof Bun.connect>) => {
  if (measuring) metrics.connections++;
  return originalConnect(...args);
}) as typeof Bun.connect;
WebSocket.prototype.send = function (bytes) {
  if (measuring) {
    metrics.control++;
    metrics.controlBytes +=
      typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes instanceof Blob ? bytes.size : bytes.byteLength;
  }
  return originalSend.call(this, bytes);
};
const delay = globalThis.setTimeout,
  repeat = globalThis.setInterval;
globalThis.setTimeout = ((fn: Function, ms: number, ...args: unknown[]) =>
  delay(() => {
    if (measuring) metrics.timers++;
    fn(...args);
  }, ms)) as unknown as typeof setTimeout;
globalThis.setInterval = ((fn: Function, ms: number, ...args: unknown[]) =>
  repeat(() => {
    if (measuring) metrics.periodic++;
    fn(...args);
  }, ms)) as unknown as typeof setInterval;
const groups = [];
for (const n of [2, 5, 20])
  for (const panel of [false, true]) {
    const server = await sdk.TandemDirectoryServer.start({ allowSelfRegistration: true });
    const nodes = [];
    let networkId = '';
    for (let i = 0; i < n + 2; i++) {
      const node = await sdk.Tandem.open(
        'sample',
        {
          directoryUrl: server.directoryUrl,
          issuerId: server.issuerId,
          instanceId: `d${i}`,
          enableDirectListen: i >= 2,
        },
        sdk.createMemoryKeyStore(),
        mode === 'baseline' ? {} : { routingMode: mode },
      );
      nodes.push(node);
      const accountId = 'test',
        requestId = `req${i}`;
      if (!i) ({ networkId } = await node.account.register({ accountId, requestId }));
      else {
        await node.account.signIn({ accountId, requestId, networkId });
        await nodes[0].account.approve({ expectedEpoch: i, joinRequestId: requestId, requestId: `approve${i}` });
        await node.account.claimDecision(requestId);
      }
    }
    const lease = await nodes[1].publish('idle', 1, {}, async () => {}, {
      ttlMs: Math.min(600000, Math.max(500, duration / 2)),
    });
    const offers = await nodes[0].refreshOffers('idle');
    const observers = panel ? nodes.map((node) => node.observe()) : [];
    for (let i = 0; i < 32; i++) {
      nodes[0].estimate?.(offers);
      for (const o of observers) o.poll();
    }
    groups.push({ server, nodes, lease, observers, n, panel });
  }
const start = performance.now(),
  cpu = process.cpuUsage();
measuring = true;
await new Promise((resolve) => delay(resolve, duration));
measuring = false;
const evidence = {
  mode,
  duration: performance.now() - start,
  metrics,
  cpu: process.cpuUsage(cpu),
  maxRss: process.resourceUsage().maxRSS,
  groups: groups.map((g) => ({
    n: g.n,
    panel: g.panel,
    flows: g.nodes.reduce((n, node) => n + (node.relayStatus?.().activeFlows ?? 0), 0),
    available: g.nodes.filter((node) => node.relayStatus?.().available).length,
  })),
};
console.log(JSON.stringify(evidence));
for (const g of groups) {
  for (const o of g.observers) o.close();
  await Promise.all(g.nodes.map((n) => n.close()));
  await g.server.close();
}
assert.equal(metrics.connections + metrics.control + metrics.controlBytes, 0);
assert.ok(metrics.renew >= 12);
assert.ok(evidence.groups.every((g) => !g.flows));
