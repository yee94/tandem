import { describe, expect, test } from "bun:test";
import {
  Tandem,
  TandemError,
  TandemDirectoryServer,
  createYuriNetworkAdapter,
  createMemoryKeyStore,
  type TandemNetwork,
  type Offer,
  type Route,
} from "./network.ts";
import { Adaptive, type RelaySet, type RouteEstimate } from './adaptive.ts';
import { TandemBrowserClient } from "./browser.ts";
import { getNativeLibrary } from './native.ts';
import { startServiceLink } from './link-server.ts';
import { connect } from 'node:net';
import { join } from 'node:path';

const healthyRoute = (path: 'lan' | 'relay'): Route => ({
  offerKey: {
    issuerId: 'issuer',
    networkId: 'net',
    accountId: 'account',
    appId: 'app',
    deviceId: 'device',
    instanceId: 'target',
    service: 'echo',
    offerId: 'one',
  },
  path,
  endpoint: path === 'lan' ? '192.0.2.1:3000' : 'https://example.invalid',
  generation: 1,
  revision: '1',
  expiresAt: 1000,
  observedAt: 10,
  latencyMs: 2,
  stable: true,
  failureRateMilli: 0,
  loadMilli: 0,
});

test('Healthy routes reuse only identity work and take one clock reading per feedback', () => {
  for (const path of ['lan', 'relay'] as const) {
    let time = 1,
      clocks = 0,
      hashes = 0,
      encodes = 0,
      ranks = 0;
    class Measured extends Adaptive {
      override alias(value: string) {
        hashes++;
        return super.alias(value);
      }
    }
    const adaptive = new Measured(
      () => {
        ranks++;
        return {};
      },
      () => {
        clocks++;
        return time;
      },
    );
    const sets = new Map<string, RelaySet>();
    const intent = { direction: 'duplex', goal: 'interactive' } as const;
    const plan = (r = healthyRoute(path)) => adaptive.plan([r], sets, intent, 'adaptive')[0]!;
    const first = plan();
    const firstRef = first.routeRef;
    adaptive.feedback(first, { rttMs: 12 });
    const stringify = JSON.stringify;
    let current: Route;
    hashes = clocks = 0;
    try {
      JSON.stringify = ((v: unknown) => {
        encodes++;
        return stringify(v);
      }) as typeof stringify;
      current = plan({ ...healthyRoute(path), expiresAt: 2000, latencyMs: 17 });
    } finally {
      JSON.stringify = stringify;
    }
    expect({ hashes, encodes, clocks }).toEqual({ hashes: 0, encodes: 0, clocks: 1 });
    expect(current).not.toBe(first);
    expect(current).toMatchObject({ expiresAt: 2000, latencyMs: 17, routeRef: firstRef });
    const snapshot = adaptive.choice(current)!.estimate;
    clocks = 0;
    adaptive.feedback(current, { rttMs: 9 });
    expect({ clocks, ranks }).toEqual({ clocks: 1, ranks: 0 });
    expect(snapshot.rttMs).toBe(12);
    current.offerKey.deviceId = 'changed';
    expect(plan().routeRef).toBe(firstRef);
    expect(plan({ ...healthyRoute(path), generation: 2 }).routeRef).not.toBe(firstRef);
    expect(plan({ ...healthyRoute(path), revision: '2' }).routeRef).not.toBe(firstRef);
    expect(plan({ ...healthyRoute(path), endpoint: 'different' }).routeRef).not.toBe(firstRef);
    time += 120000;
    expect(adaptive.choice(plan())!.estimate.reason).toBe('stale');
    adaptive.clear();
    adaptive.feedback(first, { rttMs: 1 });
    const fresh = plan();
    expect(fresh.routeRef).not.toBe(firstRef);
    expect(adaptive.choice(fresh)!.estimate.confidence).toBe(0);
  }
});

test('Repeated estimates for twenty targets retain every candidate without rebuilding aliases', () => {
  let hashes = 0;
  class Measured extends Adaptive {
    override alias(value: string) {
      hashes++;
      return super.alias(value);
    }
  }
  const planner = new Measured(() => ({}));
  const sets = new Map<string, RelaySet>();
  const routes = Array.from({ length: 20 }, (_, i) => {
    const r = healthyRoute('relay');
    r.offerKey.instanceId = r.offerKey.offerId = `host-${i}`;
    sets.set(JSON.stringify(r.offerKey), {
      key: r.offerKey,
      endpoint: r.endpoint,
      legacy: true,
      paths: Array.from({ length: 9 }, (_, j) => ({ ids: [`relay-${j}`], generations: ['g'] })),
    });
    return r;
  });
  const plan = () => planner.plan(routes, sets, { goal: 'bulk', direction: 'receive' }, 'observe');
  const a = plan();
  hashes = 0;
  const b = plan();
  expect(b).toHaveLength(200);
  expect(b.map((r) => r.routeRef)).toEqual(a.map((r) => r.routeRef));
  expect(hashes).toBe(0);
  sets.clear();
  expect(plan()).toHaveLength(20);
});

test('One snapshot shares identical relay paths while retaining separate offers and generations', async () => {
  const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, link: false });
  const nodes: TandemNetwork[] = [];
  const original = globalThis.fetch;
  try {
    for (const instanceId of ['A', 'R', 'B', 'C']) {
      nodes.push(
        await Tandem.open(
          'app',
          {
            instanceId,
            issuerId: server.issuerId,
            directoryUrl: server.directoryUrl,
            interfaceWatchIntervalMs: 0,
            enableDirectListen: instanceId === 'R',
          },
          createMemoryKeyStore(),
        ),
      );
    }
    const a = nodes[0]!,
      accountId = 'group';
    const { networkId } = await a.account.register({ accountId, requestId: 'create' });
    for (let i = 1; i < nodes.length; i++) {
      const requestId = `join-${i}`;
      await nodes[i]!.account.signIn({ requestId, accountId, networkId });
      await a.account.approve({ requestId: `allow-${i}`, joinRequestId: requestId, expectedEpoch: i });
      await nodes[i]!.account.claimDecision(requestId);
    }
    for (const n of nodes.slice(2)) await n.publish('echo', 1, {}, (s) => s.close(), { autoRenew: false });
    let inline = 0;
    globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      const body = await response.clone().json();
      for (const item of body.relayCandidates ?? []) inline += item.paths?.length ?? 0;
      return response;
    }, original);
    const offers = await a.refreshOffers('echo');
    globalThis.fetch = original;
    if (a.capabilities === 0x3fn) {
      expect(inline).toBe(0);
      expect(offers).toHaveLength(2);
      expect(nodes[1]!.relayStatus().available).toBe(false);
      return;
    }
    expect(inline).toBe(1);
    const costs = a.estimate(offers);
    expect(costs).toHaveLength(2);
    expect(costs[0]!.sharedBudgetRef).toBe(costs[1]!.sharedBudgetRef);
    expect(costs[0]!.routeRef).not.toBe(costs[1]!.routeRef);
    const old = a.select(offers);
    await nodes[1]!.notifyNetworkChanged();
    await expect(a.open(old[1]!, 'echo', a.currentAppGrant)).rejects.toThrow();
    const fresh = a.select(await a.refreshOffers('echo', 1, 1));
    expect(fresh).toHaveLength(2);
    for (const route of fresh) await (await a.open(route, 'echo', a.currentAppGrant)).close();
  } finally {
    globalThis.fetch = original;
    await Promise.all(nodes.map((n) => n.close()));
    await server.close();
  }
});

test('Estimates and selectable routes agree across interleaved targets, failures and hold-down', () => {
  const planner = new Adaptive(() => ({ promote: false, streak: 0, reason: 'hold_down' }));
  const routes = ['slow', 'other', 'unknown', 'current'].map((endpoint) => {
    const r = healthyRoute('lan');
    if (endpoint === 'other') r.offerKey.instanceId = 'other';
    return { ...r, endpoint };
  });
  const sets = new Map<string, RelaySet>();
  const intent = { direction: 'duplex', goal: 'interactive' } as const;
  const before = planner.plan(routes, sets, intent, 'observe');
  planner.feedback(before[3]!, { rttMs: 5 });
  planner.feedback(before[0]!, { failed: true });
  const selected = planner.plan(routes, sets, intent, 'adaptive');
  const estimates: RouteEstimate[] = [];
  planner.plan(routes, sets, intent, 'adaptive', estimates);
  expect(selected.map(r => r.endpoint)).toEqual(['current', 'other', 'unknown', 'slow']);
  expect(selected.map(r => r.routeRef)).toEqual(estimates.map(r => r.routeRef));
  expect(planner.plan(routes, sets, intent, 'observe').map(r => r.endpoint)).toEqual(routes.map(r => r.endpoint));
});

test('Bulk dequeue returns owned bytes without copying through the polling buffer', () => {
  const lib = getNativeLibrary();
  const stream = lib.streamOpen('owned', 'lan');
  const slice = Uint8Array.prototype.slice;
  const input = new Uint8Array(60000).fill(73);
  let copied = 0;
  try {
    expect(lib.streamEnqueueLane(stream, 3, 1n, input)).toBe(0);
    Uint8Array.prototype.slice = function (this: Uint8Array, start?: number, end?: number) {
      const result = slice.call(this, start, end);
      copied += result.length;
      return result;
    };
    const first = lib.streamDequeueLane(stream, input.length)!;
    Uint8Array.prototype.slice = slice;
    expect(lib.streamDequeueLane(stream)).toBeNull();
    expect(lib.streamEnqueueLane(stream, 3, 2n, new Uint8Array(60000))).toBe(0);
    expect(lib.streamDequeueLane(stream, 1)!.data.length).toBe(60000);
    expect(Buffer.compare(first.data, input)).toBe(0);
    expect(copied).toBe(0);
  } finally {
    Uint8Array.prototype.slice = slice;
    lib.streamClose(stream);
  }
});

test('Native frame outputs own their exact bytes without a second payload copy', () => {
  const lib = getNativeLibrary();
  const key = crypto.getRandomValues(new Uint8Array(32));
  const payload = new Uint8Array(60000).fill(42);
  const slice = Uint8Array.prototype.slice;
  let copied = 0;
  try {
    Uint8Array.prototype.slice = function (this: Uint8Array, start?: number, end?: number) {
      const result = slice.call(this, start, end);
      if (result.length >= payload.length) copied += result.length;
      return result;
    };
    const wire = lib.sealFrame(key, 2, 1, 1n, payload);
    const plain = lib.openFrame(key, wire).payload;
    lib.openFrame(key, lib.sealFrame(key, 2, 1, 2n, new Uint8Array(60000)));
    expect(plain.byteLength).toBe(plain.buffer.byteLength);
    expect(wire.byteLength).toBe(wire.buffer.byteLength);
    expect(Buffer.compare(plain, payload)).toBe(0);
    expect(copied).toBe(0);
  } finally {
    Uint8Array.prototype.slice = slice;
  }
});

test('Native link: role, one-use grant, concurrent pairs, revocation and stream isolation', async () => {
  const binary = process.env.TANDEM_LINK_BIN ?? join(import.meta.dir,'../build', process.platform === 'win32' ? 'tandem-link.exe' : 'tandem-link');
  const broker = await startServiceLink({binary,bind:'127.0.0.1',port:0});
  const lib = getNativeLibrary();
  const a = lib.cryptoOp({op:'keygen'}), b = lib.cryptoOp({op:'keygen'});
  const sockets = new Set<ReturnType<typeof connect>>();
  const pair = () => broker.pair(String(a.pkHex),String(b.pkHex));
  async function dial(match: ReturnType<typeof pair>, sender: boolean, client = sender) {
    const socket = connect(match.port,'127.0.0.1');
    sockets.add(socket);
    socket.setTimeout(2000, () => socket.destroy(new Error('link timeout')));
    const iter = socket[Symbol.asyncIterator]();
    const challenge = await iter.next();
    const body = lib.cryptoOp({...match, op:'service_join',client,challengeHex:challenge.value.toString('hex'),
      skHex: sender ? a.skHex : b.skHex,deviceId:sender ? a.pkHex : b.pkHex,peerPkHex:sender ? b.pkHex : a.pkHex});
    socket.write(lib.encodeRecord('tcp',Buffer.from(String(body.cipherHex),'hex')));
    return {socket,iter};
  }
  try {
    const first = pair(), second = pair();
    expect((await (await dial(first,true,false)).iter.next()).done).toBe(true);
    const [a1,a2,b2,b1] = await Promise.all([dial(first,true),dial(second,true),dial(second,false),dial(first,false)]);
    for (const side of [a1,a2,b2,b1]) expect((await side.iter.next()).value.toString()).toBe('2');
    a1.socket.write('left'); a2.socket.write('right');
    expect((await b1.iter.next()).value.toString()).toBe('left');
    expect((await b2.iter.next()).value.toString()).toBe('right');
    expect((await (await dial(first,true)).iter.next()).done).toBe(true);
    const revoked = pair();
    broker.revoke(String(b.pkHex));
    expect((await (await dial(revoked,true)).iter.next()).done).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
    await broker.close();
  }
});

test('Blood decoder: arbitrary splits, coalesced packets, EOF, size and sequence guards', () => {
  const lib = getNativeLibrary();
  for (const format of ['tcp','service'] as const) {
    const head = format === 'tcp' ? 4 : 9;
    const frame = Buffer.alloc(head + 4096, 42);
    if (format === 'tcp') frame.writeUInt32LE(4096);
    else frame.set([1, 5, 0, 0, 0, 16, 0, 0, 0]);
    expect(frame.equals(lib.encodeRecord(format,frame.subarray(head),5))).toBe(true);
    for (const split of [1,2,3,4,5,6,7,8,9,10,43,4096]) {
      const decoder = lib.recordDecoder(format);
      expect(decoder.next(frame.subarray(0, split))).toBeNull();
      const result = decoder.next(Buffer.concat([frame.subarray(split),frame]))!;
      expect(result.consumed).toBe(frame.length-split);
      expect(Buffer.from(result.payload).equals(frame.subarray(head))).toBe(true);
      decoder.finish();
    }
    const decoder = lib.recordDecoder(format);
    expect(decoder.next(frame)!.payload.buffer).toBe(frame.buffer);
    if (format === 'service') expect(() => decoder.next(frame)).toThrow();
    const truncated = lib.recordDecoder(format);
    truncated.next(frame.subarray(0, head));
    expect(() => truncated.finish()).toThrow();
    expect(() => lib.recordDecoder(format).next(Buffer.alloc(head,255))).toThrow();
  }
  const service = lib.recordDecoder('service');
  const end = lib.encodeRecord('service',new Uint8Array(),6);
  expect(service.next(end)?.payload.length).toBe(0);
  expect(() => lib.encodeRecord('service',new Uint8Array(),8)).toThrow();
  expect(() => lib.encodeRecord('tcp',new Uint8Array())).toThrow();
});

describe("Tandem 001 Embedded Network SDK (Real Native Blood + Real Sockets)", () => {
  test("TN01: 5 devices join same account, founder shuts down, two apps publish same service name with strict isolation and spoofed appId rejection", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const mkProfile = (instanceId: string, displayName: string) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName,
      });

      // 1. Founder (device 1) registers account + personal network in app "yuri"
      const d1 = await Tandem.open("yuri", mkProfile("inst-1", "Node-1"), createMemoryKeyStore(), {});
      nets.push(d1);
      const reg = await d1.account.register({ requestId: "reg-tn01", accountId: "team-alpha", displayName: "Node-1" });
      expect(reg.membership.membershipEpoch).toBe(1);
      const networkId = reg.networkId;

      // 2. Join devices 2..5 via signIn -> pending -> approve -> claimDecision (no pairwise pairing!)
      const joinDevice = async (appId: string, idx: number, approver: TandemNetwork) => {
        const net = await Tandem.open(appId, mkProfile(`inst-${idx}`, `Node-${idx}`), createMemoryKeyStore(), {});
        nets.push(net);
        const si = await net.account.signIn({
          requestId: `join-${idx}`,
          accountId: "team-alpha",
          networkId,
          displayName: `Node-${idx}`,
        });
        expect(si.state).toBe("pending");
        const st = await approver.account.status();
        await approver.account.approve({
          requestId: `app-${idx}`,
          joinRequestId: `join-${idx}`,
          expectedEpoch: st.membershipEpoch,
        });
        const claimed = await net.account.claimDecision(`join-${idx}`);
        expect(claimed.state).toBe("active");
        expect(claimed.membership?.principal.appId).toBe(appId);
        return net;
      };

      const d2 = await joinDevice("yuri", 2, d1);
      const d3 = await joinDevice("yuri", 3, d2); // d2 approves d3!
      const d4 = await joinDevice("yuri", 4, d3);
      const d5 = await joinDevice("other-app", 5, d2); // Different app on same account!

      // 3. Shut down founder device 1 completely
      await d1.close();

      // 4. Both app "yuri" (d2) and app "other-app" (d5) publish the exact same service name "provider"
      const leaseYuri = await d2.publish(
        "provider",
        1,
        { tag: "yuri-secret" },
        async (stream, caller) => {
          const req = await stream.read();
          const text = new TextDecoder().decode(req ?? new Uint8Array());
          await stream.write(new TextEncoder().encode(`yuri-reply:${caller.principal.instanceId}:${text}`));
          await stream.shutdownWrite();
        },
      );
      const leaseOther = await d5.publish(
        "provider",
        1,
        { tag: "other-secret" },
        async (stream) => {
          await stream.write(new TextEncoder().encode("other-reply"));
          await stream.shutdownWrite();
        },
      );

      // 5. d4 (in app "yuri") watches "provider" -> MUST see ONLY d2's offer, NEVER d5's offer!
      const offersYuri = await d4.listOffers("provider", 1);
      expect(offersYuri.length).toBe(1);
      expect(offersYuri[0]!.key.appId).toBe("yuri");
      expect(offersYuri[0]!.key.instanceId).toBe("inst-2");

      // d5 (in app "other-app") watches "provider" -> sees ONLY its own app's offer
      const offersOther = await d5.listOffers("provider", 1);
      expect(offersOther.length).toBe(1);
      expect(offersOther[0]!.key.appId).toBe("other-app");

      // 6. Spoofed appId join attempt with wrong app grant MUST fail with denied!
      await expect(d5.join(networkId, d5.currentAppGrant, "yuri")).rejects.toThrow(/denied/);

      // 7. d4 calls d2 over real authenticated stream even though founder d1 is offline!
      const routes = d4.select(offersYuri, { preferLocal: true, preferDirect: true });
      expect(routes.length).toBeGreaterThan(0);
      const stream = await d4.open(routes[0]!, "invoke", d4.currentAppGrant);
      await stream.write(new TextEncoder().encode("hello-swarm"));
      await stream.shutdownWrite();
      const reply = await stream.read();
      expect(new TextDecoder().decode(reply ?? new Uint8Array())).toBe("yuri-reply:inst-4:hello-swarm");
      await stream.close();

      await leaseYuri.withdraw();
      await leaseOther.withdraw();
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("TN03 & TN05 & Yuri Adapter: local -> direct -> relay fallback, open reject stops reselection, zero payload before ready, route_changed, delivery_unknown", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const mkProfile = (instanceId: string, enableDirectListen = true) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName: instanceId,
        enableDirectListen,
      });

      const nodeA = await Tandem.open("yuri", mkProfile("inst-a", true), createMemoryKeyStore(), {});
      nets.push(nodeA);
      const reg = await nodeA.account.register({ requestId: "reg-tn03", accountId: "acct3" });

      const nodeB = await Tandem.open("yuri", mkProfile("inst-b", true), createMemoryKeyStore(), {});
      nets.push(nodeB);
      await nodeB.account.signIn({ requestId: "join-b", accountId: "acct3", networkId: reg.networkId });
      await nodeA.account.approve({ requestId: "app-b", joinRequestId: "join-b", expectedEpoch: 1 });
      await nodeB.account.claimDecision("join-b");

      // Node C disables direct listen so it is reachable ONLY via encrypted relay!
      const nodeC = await Tandem.open("yuri", mkProfile("inst-c", false), createMemoryKeyStore(), {});
      nets.push(nodeC);
      await nodeC.account.signIn({ requestId: "join-c", accountId: "acct3", networkId: reg.networkId });
      await nodeA.account.approve({ requestId: "app-c", joinRequestId: "join-c", expectedEpoch: 2 });
      await nodeC.account.claimDecision("join-c");

      // Yuri contracts.ts adapter test on all 3 nodes
      const yuriA = createYuriNetworkAdapter(nodeA);
      const yuriB = createYuriNetworkAdapter(nodeB);
      const yuriC = createYuriNetworkAdapter(nodeC);

      let bBusinessCalls = 0;
      const unsubA = yuriA.publish("echo", { role: "local" }, async (req, caller) => {
        return new Response(`from-A:${caller.principal.instanceId}:${await req.text()}`, { status: 200 });
      });
      const unsubB = yuriB.publish("echo", { role: "direct" }, async (req, caller) => {
        bBusinessCalls += 1;
        return new Response(`from-B:${caller.principal.instanceId}:${await req.text()}`, { status: 200 });
      });
      const unsubC = yuriC.publish("echo", { role: "relay" }, async (req, caller) => {
        return new Response(`from-C:${caller.principal.instanceId}:${await req.text()}`, { status: 200 });
      });

      await nodeA.refreshOffers("echo", 1);
      const allOffers = yuriA.list("echo");
      expect(allOffers.length).toBe(3);

      // 1. Prefer local -> hits A
      const resp1 = await yuriA.request(allOffers, new Request("http://tandem.local/ping", { method: "POST", body: "m1" }));
      expect(await resp1.text()).toBe("from-A:inst-a:m1");

      // 2. Remove A from eligible -> hits B over direct TCP (lan)!
      const withoutA = allOffers.filter((o) => o.instanceId !== "inst-a");
      const resp2 = await yuriA.request(withoutA, new Request("http://tandem.local/ping", { method: "POST", body: "m2" }));
      expect(await resp2.text()).toBe("from-B:inst-a:m2");

      // 3. Remove A and B -> hits C over encrypted service-v1 relay!
      const onlyC = allOffers.filter((o) => o.instanceId === "inst-c");
      const resp3 = await yuriA.request(onlyC, new Request("http://tandem.local/ping", { method: "POST", body: "m3" }));
      expect(await resp3.text()).toBe("from-C:inst-a:m3");

      // 4. Open rejection (purpose="forbidden") MUST stop immediately without delivering payload or auto-reselecting!
      const prevCalls = bBusinessCalls;
      const rawOffers = await nodeA.listOffers("echo", 1);
      const bOffer = rawOffers.find((o) => o.key.instanceId === "inst-b")!;
      const bRoutes = nodeA.select([bOffer], { preferLocal: false, preferDirect: true });
      let openErr: unknown = null;
      try {
        await nodeA.open(bRoutes[0]!, "forbidden-purpose", "invalid-grant-token");
      } catch (err) {
        openErr = err;
      }
      expect(openErr).toBeInstanceOf(TandemError);
      expect((openErr as TandemError).code).toBe("denied");
      expect(bBusinessCalls).toBe(prevCalls); // Zero business payload executed!

      // 5. Mid-stream route switch (direct -> relay) preserves order and zero duplicates, and drop after first write -> delivery_unknown
      const leaseStream = await nodeB.publish("stream-test", 1, {}, async (stream) => {
        const chunks: string[] = [];
        while (true) {
          const chunk = await stream.read();
          if (chunk === null) break;
          chunks.push(new TextDecoder().decode(chunk));
        }
        await stream.write(new TextEncoder().encode(chunks.join("|")));
        await stream.shutdownWrite();
      });
      const sOffers = await nodeA.listOffers("stream-test", 1);
      const sRoutes = nodeA.select(sOffers, { preferLocal: false, preferDirect: true });
      const st = await nodeA.open(sRoutes[0]!, "stream", nodeA.currentAppGrant);
      await st.write(new TextEncoder().encode("part1"));
      const switched = await st.switchRoute("relay");
      expect(switched).toBe(true);
      await st.write(new TextEncoder().encode("part2"));
      await st.shutdownWrite();
      const joined = await st.read();
      expect(new TextDecoder().decode(joined ?? new Uint8Array())).toBe("part1|part2");
      await st.close();

      // Verify delivery_unknown if transport fails after first business write
      const st2 = await nodeA.open(sRoutes[0]!, "stream", nodeA.currentAppGrant);
      await st2.write(new TextEncoder().encode("committed-bytes"));
      const failPhase = st2.simulateTransportDrop("connection_reset");
      expect(failPhase).toBe("delivery_unknown");
      await st2.close();

      // Verify observe events contain selected/ready/route_changed/closed and ZERO secrets/URLs
      const obsEvents = nodeA.drainObserveEvents(100);
      expect(obsEvents.some((e) => e.kind === "route_changed")).toBe(true);
      expect(obsEvents.some((e) => e.kind === "ready")).toBe(true);
      for (const ev of obsEvents) {
        expect(JSON.stringify(ev)).not.toContain("http://");
        expect(JSON.stringify(ev)).not.toContain("ws://");
      }

      await leaseStream.withdraw();
      unsubA();
      unsubB();
      unsubC();
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("TN04 & TN07 & TN10: offlineDirect survives coordinator outage, revocation immediately cuts access, LAN-denied falls back to relay, restricted browser WS interop", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const mkProfile = (instanceId: string) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName: instanceId,
      });

      const a = await Tandem.open("yuri", mkProfile("inst-a"), createMemoryKeyStore(), { allowOfflineDirect: true });
      nets.push(a);
      const reg = await a.account.register({ requestId: "reg-tn04", accountId: "acct4" });

      const b = await Tandem.open("yuri", mkProfile("inst-b"), createMemoryKeyStore(), { allowOfflineDirect: true });
      nets.push(b);
      await b.account.signIn({ requestId: "join-b4", accountId: "acct4", networkId: reg.networkId });
      await a.account.approve({ requestId: "app-b4", joinRequestId: "join-b4", expectedEpoch: 1 });
      await b.account.claimDecision("join-b4");

      const leaseOfflineOk = await b.publish("local-sync", 1, {}, async (s) => {
        const d = await s.read();
        await s.write(new TextEncoder().encode("direct:" + new TextDecoder().decode(d ?? new Uint8Array())));
        await s.shutdownWrite();
      });
      const leaseOnlineOnly = await b.publish("online-only-svc", 1, {}, async (s) => {
        await s.write(new TextEncoder().encode("online"));
        await s.shutdownWrite();
      }, { onlineOnly: true });

      const cachedSync = await a.listOffers("local-sync", 1);
      const cachedOnline = await a.listOffers("online-only-svc", 1);

      // Test restricted browser WebSocket client talking to b via encrypted relay (TN07)
      const browser = new TandemBrowserClient({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        appId: "yuri",
        accountId: "acct4",
        networkId: reg.networkId,
        deviceId: a.self.deviceId,
        instanceId: a.self.instanceId,
        appGrant: a.currentAppGrant,
        sign: (msg) => a.signAuthMessage(msg),
      });
      const wsReply = await browser.invokeOnce(cachedSync[0]!, "browser-call", new TextEncoder().encode("hi-from-browser"));
      expect(new TextDecoder().decode(wsReply)).toBe("direct:hi-from-browser");

      // Test LAN-denied policy (TN10): forces encrypted relay without modifying system network/VPN
      const lanDenied = await Tandem.open("yuri", mkProfile("inst-c"), createMemoryKeyStore(), {
        allowLocal: false,
        allowLan: false,
        allowIpv6: false,
        allowUdp: false,
        allowRelay: true,
      });
      nets.push(lanDenied);
      await lanDenied.account.signIn({ requestId: "join-c4", accountId: "acct4", networkId: reg.networkId });
      await a.account.approve({ requestId: "app-c4", joinRequestId: "join-c4", expectedEpoch: 2 });
      await lanDenied.account.claimDecision("join-c4");
      const cRoutes = lanDenied.select(cachedSync, { preferLocal: false, preferDirect: true });
      expect(cRoutes.length).toBe(1);
      expect(cRoutes[0]!.path).toBe("relay");
      const cStream = await lanDenied.open(cRoutes[0]!, "relay-only", lanDenied.currentAppGrant);
      await cStream.write(new TextEncoder().encode("via-relay"));
      await cStream.shutdownWrite();
      expect(new TextDecoder().decode((await cStream.read()) ?? new Uint8Array())).toBe("direct:via-relay");
      await cStream.close();

      // Simulate coordinator outage -> offlineDirect still connects to cachedSync over direct TCP,
      // while online-only-svc MUST fail closed!
      a.setCoordinatorOfflineForTest(true);
      const offlineRoute = a.select(cachedSync, { preferLocal: false, preferDirect: true })[0]!;
      const offStream = await a.open(offlineRoute, "offline-sync", a.currentAppGrant);
      await offStream.write(new TextEncoder().encode("offline-ok"));
      await offStream.shutdownWrite();
      expect(new TextDecoder().decode((await offStream.read()) ?? new Uint8Array())).toBe("direct:offline-ok");
      await offStream.close();

      const onlineOnlyRoute = a.select(cachedOnline, { preferLocal: false, preferDirect: true })[0]!;
      await expect(a.open(onlineOnlyRoute, "online-only", a.currentAppGrant)).rejects.toThrow(/unavailable/);
      a.setCoordinatorOfflineForTest(false);

      // Revoke b -> subsequent open to b MUST immediately fail with revoked!
      const stNow = await a.account.status();
      await a.account.revoke({ requestId: "rev-b4", targetDeviceId: b.self.deviceId, expectedEpoch: stNow.membershipEpoch });
      await expect(a.open(offlineRoute, "after-revoke", a.currentAppGrant)).rejects.toThrow(/revoked/);

      await leaseOfflineOk.withdraw();
      await leaseOnlineOnly.withdraw();
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("TN02, TN05, TN06, TN07: same-machine multi-instance isolation, concurrent cancel/close safety, media FEC + input over encrypted stream, ABI mismatch unsupported", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const { verifyAbiHandshake, TANDEM_ABI_MAJOR, TANDEM_CAP_ALL } = await import("./native.ts");

      // TN07: ABI major mismatch or missing capability MUST throw unsupported (never spawn CLI)
      expect(() => verifyAbiHandshake(TANDEM_ABI_MAJOR + 1, 0, TANDEM_CAP_ALL)).toThrow(/unsupported/);
      expect(() => verifyAbiHandshake(TANDEM_ABI_MAJOR, 0, 1n)).toThrow(/unsupported/);

      const mkProfile = (instanceId: string) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName: instanceId,
      });

      // Two instances on the same machine sharing an account do not hijack each other (TN02)
      const inst1 = await Tandem.open("yuri", mkProfile("host-inst-1"), createMemoryKeyStore(), {});
      nets.push(inst1);
      const reg = await inst1.account.register({ requestId: "reg-m", accountId: "acct-m" });

      const inst2 = await Tandem.open("yuri", mkProfile("host-inst-2"), createMemoryKeyStore(), {});
      nets.push(inst2);
      await inst2.account.signIn({ requestId: "join-m2", accountId: "acct-m", networkId: reg.networkId });
      await inst1.account.approve({ requestId: "app-m2", joinRequestId: "join-m2", expectedEpoch: 1 });
      await inst2.account.claimDecision("join-m2");

      const leaseA = await inst1.publish("svc-a", 1, { id: "a" }, async (s) => {
        await s.write(new TextEncoder().encode("A"));
        await s.shutdownWrite();
      });
      const leaseB = await inst1.publish("svc-b", 1, { id: "b" }, async (s) => {
        await s.write(new TextEncoder().encode("B"));
        await s.shutdownWrite();
      });
      // Withdrawing svc-a must NOT affect svc-b!
      await leaseA.withdraw();
      expect((await inst2.listOffers("svc-a", 1)).length).toBe(0);
      expect((await inst2.listOffers("svc-b", 1)).length).toBe(1);

      // TN06: Media frames + ordered input + interactive data over a real encrypted stream
      let serverReceivedFrames = 0;
      let serverReceivedInputs = 0;
      const leaseMedia = await inst2.publish("desktop-media", 1, {}, async (s) => {
        const msg = await s.read();
        if (msg) {
          await s.write(new TextEncoder().encode("ack:" + new TextDecoder().decode(msg)), "interactive");
        }
        await Bun.sleep(30);
        serverReceivedFrames = s.pollMediaFrames().length;
        serverReceivedInputs = s.pollInputEvents().length;
        await s.shutdownWrite();
      });

      const mOffers = await inst1.listOffers("desktop-media", 1);
      const mRoute = inst1.select(mOffers, { preferLocal: false, preferDirect: true })[0]!;
      const ms = await inst1.open(mRoute, "screen-v1", inst1.currentAppGrant);

      // Build valid H.264 synthetic frame matching transport.screen_valid
      const frame = new Uint8Array(2400).fill(0x55);
      frame[0] = 2;
      frame[1] = 84;
      frame[2] = 82;
      frame[3] = 1;
      frame[4] = 1;
      frame[5] = 1;
      frame[7] = 1;
      frame[8] = 64;
      frame[9] = 0;
      frame[10] = 180;
      frame[11] = 0;
      frame[12] = 0;
      frame[13] = 0;
      frame[14] = 1;
      frame[17] = 0;
      frame[18] = 0;
      frame[19] = 0;
      frame[20] = 1;

      await ms.sendMediaFrame(frame, 1);
      await ms.sendInput(new Uint8Array([12, 1, 4, 0, 0])); // key down
      await ms.sendInput(new Uint8Array([12, 0, 4, 0, 0])); // key up
      await ms.write(new TextEncoder().encode("ctrl-ping"), "interactive");
      await ms.shutdownWrite();
      const ack = await ms.read();
      expect(new TextDecoder().decode(ack ?? new Uint8Array())).toBe("ack:ctrl-ping");
      await Bun.sleep(40);
      expect(serverReceivedFrames).toBe(1);
      expect(serverReceivedInputs).toBe(2);

      // TN05: Concurrent cancel() and close() are idempotent with zero leaks or unhandled rejections
      await Promise.all([ms.cancel("user_stop"), ms.close(), ms.close()]);
      expect(ms.isClosed).toBe(true);

      await leaseB.withdraw();
      await leaseMedia.withdraw();
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("Login ticket end-to-end: createLoginTicket -> redeemLoginTicket -> pending (zero resources) -> approve/reject -> claimDecision", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const mkProfile = (instanceId: string, displayName: string) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName,
      });

      const d1 = await Tandem.open("yuri", mkProfile("inst-t1", "Owner-1"), createMemoryKeyStore(), {});
      nets.push(d1);
      const reg = await d1.account.register({ requestId: "reg-ticket-e2e", accountId: "acct-ticket" });

      // 1. Authorized owner creates short-lived random 64-hex login tickets
      const ticket1 = await d1.account.createLoginTicket();
      const ticket2 = await d1.account.createLoginTicket();
      expect(ticket1.ticket).toMatch(/^[0-9a-f]{64}$/);
      expect(ticket2.ticket).toMatch(/^[0-9a-f]{64}$/);
      expect(ticket1.ticket).not.toBe(ticket2.ticket);
      expect(ticket1.expiresAt).toBeGreaterThan(Date.now());
      expect(ticket1.expiresAt).toBeLessThanOrEqual(Date.now() + 10 * 60_000);

      // 2. New device redeems ticket1 without knowing accountId or networkId
      const d2 = await Tandem.open("yuri", mkProfile("inst-t2", "Joiner-2"), createMemoryKeyStore(), {});
      nets.push(d2);
      const redeemed = await d2.account.redeemLoginTicket({
        ticket: ticket1.ticket,
        requestId: "join-ticket-2",
        displayName: "Joiner-2",
      });
      expect(redeemed.accountId).toBe("acct-ticket");
      expect(redeemed.networkId).toBe(reg.networkId);
      expect(redeemed.state).toBe("pending");
      expect(redeemed.membership).toBeUndefined();
      expect(redeemed.appInstanceGrant).toBeUndefined();
      expect(redeemed.joinRequest?.requestId).toBe("join-ticket-2");
      expect(redeemed.joinRequest?.deviceIdentity).toBe(d2.self.deviceId);
      expect(redeemed.joinRequest?.accountId).toBe("acct-ticket");
      expect(redeemed.joinRequest?.networkId).toBe(reg.networkId);

      // 3. Before approval, d2 holds zero grant and zero listening/service resources
      expect(d2.currentAppGrant).toBe("");
      expect(d2.getDirectEndpoints().length).toBe(0);
      await expect(
        d2.publish("blocked-svc", 1, {}, async (s) => {
          await s.close();
        }),
      ).rejects.toThrow(/denied/);
      await expect(d2.refreshOffers("any-svc", 1)).rejects.toThrow(/denied/);
      await expect(d2.account.createLoginTicket()).rejects.toThrow(/denied/);

      // 4. Existing approve/claimDecision flow completes onboarding
      const pending = await d1.account.listPending();
      expect(pending.some((p) => p.requestId === "join-ticket-2" && p.deviceIdentity === d2.self.deviceId)).toBe(true);
      await d1.account.approve({
        requestId: "app-ticket-2",
        joinRequestId: "join-ticket-2",
        expectedEpoch: 1,
      });
      const claimed = await d2.account.claimDecision("join-ticket-2");
      expect(claimed.state).toBe("active");
      expect(claimed.membership?.principal.accountId).toBe("acct-ticket");
      expect(claimed.membership?.principal.networkId).toBe(reg.networkId);
      expect(claimed.appInstanceGrant).toBeTruthy();

      // Active d2 can now discover and call a service published by d1
      const lease = await d1.publish("greet", 1, {}, async (stream) => {
        const req = await stream.read();
        await stream.write(new TextEncoder().encode(`hi:${new TextDecoder().decode(req ?? new Uint8Array())}`));
        await stream.shutdownWrite();
      });
      const offers = await d2.listOffers("greet", 1);
      expect(offers.length).toBe(1);
      const routes = d2.select(offers, { preferLocal: false, preferDirect: true });
      const stream = await d2.open(routes[0]!, "greet.call", d2.currentAppGrant);
      await stream.write(new TextEncoder().encode("via-ticket"));
      await stream.shutdownWrite();
      expect(new TextDecoder().decode((await stream.read()) ?? new Uint8Array())).toBe("hi:via-ticket");
      await stream.close();
      await lease.withdraw();

      // 5. Reject path: ticket issued at new epoch, redeemed by d3, rejected by d2 (approver)
      const ticket3 = await d2.account.createLoginTicket();
      const d3 = await Tandem.open("yuri", mkProfile("inst-t3", "Rejected-3"), createMemoryKeyStore(), {});
      nets.push(d3);
      const redeemed3 = await d3.account.redeemLoginTicket({
        ticket: ticket3.ticket,
        requestId: "join-ticket-3",
        displayName: "Rejected-3",
      });
      expect(redeemed3.state).toBe("pending");
      expect(redeemed3.accountId).toBe("acct-ticket");
      const st2 = await d2.account.status();
      await d2.account.reject({
        requestId: "rej-ticket-3",
        joinRequestId: "join-ticket-3",
        expectedEpoch: st2.membershipEpoch,
      });
      const claimed3 = await d3.account.claimDecision("join-ticket-3");
      expect(claimed3.state).toBe("rejected");
      expect(d3.currentAppGrant).toBe("");
      expect(d3.getDirectEndpoints().length).toBe(0);
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });
});
