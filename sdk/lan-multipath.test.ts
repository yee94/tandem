import { describe, expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import {
  Tandem,
  TandemDirectoryServer,
  TandemError,
  createMemoryKeyStore,
  createYuriNetworkAdapter,
  isExcludedInterfaceName,
  isLoopbackAddress,
  selectDirectBindCandidates,
  type Offer,
  type Route,
  type TandemNetwork,
} from "./network.ts";

function parseHostPort(addr: string): { host: string; port: number } {
  if (addr.startsWith("[")) {
    const close = addr.indexOf("]");
    return { host: addr.slice(1, close), port: Number(addr.slice(close + 2)) };
  }
  const idx = addr.lastIndexOf(":");
  return { host: addr.slice(0, idx), port: Number(addr.slice(idx + 1)) };
}

async function canTcpConnect(host: string, port: number, timeoutMs = 300): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    Bun.connect({
      hostname: host,
      port,
      socket: {
        open(s) {
          done(true);
          s.end();
        },
        data() {},
        error() {
          done(false);
        },
        close() {
          done(false);
        },
      },
    }).catch(() => done(false));
  });
}

describe("Tandem T3/T4/T5 Real LAN Direct, Interface Selection, Lifecycle, Lease Auto-Renew & Multi-Path", () => {
  test("selectDirectBindCandidates excludes VPN/TUN/loopback/APIPA/Fake-IP/link-local and selects real LAN interfaces", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.83.233.103")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("localhost")).toBe(true);
    expect(isLoopbackAddress("10.9.82.66")).toBe(false);

    expect(isExcludedInterfaceName("utun4")).toBe(true);
    expect(isExcludedInterfaceName("tun0")).toBe(true);
    expect(isExcludedInterfaceName("wg0")).toBe(true);
    expect(isExcludedInterfaceName("tailscale0")).toBe(true);
    expect(isExcludedInterfaceName("awdl0")).toBe(true);
    expect(isExcludedInterfaceName("llw0")).toBe(true);
    expect(isExcludedInterfaceName("docker0")).toBe(true);
    expect(isExcludedInterfaceName("lo0")).toBe(true);
    expect(isExcludedInterfaceName("en0")).toBe(false);
    expect(isExcludedInterfaceName("en1")).toBe(false);
    expect(isExcludedInterfaceName("eth0")).toBe(false);
    expect(isExcludedInterfaceName("wlan0")).toBe(false);

    // Synthetic matrix covering macOS/Linux/Windows VPN + virtual + physical NICs
    const fakeIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      lo0: [
        { address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" },
        { address: "::1", netmask: "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", family: "IPv6", mac: "00:00:00:00:00:00", internal: true, cidr: "::1/128", scopeid: 0 },
      ],
      utun4: [
        { address: "192.168.255.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.168.255.10/24" },
      ],
      wg0: [
        { address: "10.200.0.2", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "10.200.0.2/24" },
      ],
      en14: [
        { address: "169.254.84.20", netmask: "255.255.0.0", family: "IPv4", mac: "02:00:00:00:00:01", internal: false, cidr: "169.254.84.20/16" },
        { address: "fe80::1c6b:1a92:f1e8:33ed", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "02:00:00:00:00:01", internal: false, cidr: "fe80::/64", scopeid: 4 },
      ],
      en5: [
        { address: "100.64.12.34", netmask: "255.192.0.0", family: "IPv4", mac: "02:00:00:00:00:02", internal: false, cidr: "100.64.12.34/10" },
        { address: "198.18.0.5", netmask: "255.254.0.0", family: "IPv4", mac: "02:00:00:00:00:02", internal: false, cidr: "198.18.0.5/15" },
      ],
      en0: [
        { address: "192.168.1.42", netmask: "255.255.255.0", family: "IPv4", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: "192.168.1.42/24" },
        { address: "fd12:3456:789a::42", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "aa:bb:cc:dd:ee:ff", internal: false, cidr: "fd12:3456:789a::42/64", scopeid: 0 },
      ],
    };

    const selected = selectDirectBindCandidates(fakeIfaces);
    expect(selected.lanIpv4).toEqual(["192.168.1.42"]);
    expect(selected.directIpv6).toEqual(["fd12:3456:789a::42"]);

    // Real host check: MUST NEVER include loopback, APIPA, or VPN utun addresses
    const realSelected = selectDirectBindCandidates();
    for (const ip of realSelected.lanIpv4) {
      expect(isLoopbackAddress(ip)).toBe(false);
      expect(ip.startsWith("169.254.")).toBe(false);
      expect(ip).not.toBe("192.168.255.10"); // utun4 VPN IP on host
    }
    for (const ip6 of realSelected.directIpv6) {
      expect(isLoopbackAddress(ip6)).toBe(false);
      expect(ip6.toLowerCase().startsWith("fe80:")).toBe(false);
    }
  });

  test("No TCP listener before sign-in, real non-loopback LAN direct connection between devices, loopback-as-LAN rejected, and listener reclaimed on signOut & revoke", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    const realCandidates = selectDirectBindCandidates();
    expect(realCandidates.lanIpv4.length).toBeGreaterThan(0);

    try {
      const mkProfile = (instanceId: string) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName: instanceId,
        interfaceWatchIntervalMs: 0,
      });

      // 1. Before sign-in: ZERO listening ports opened!
      const nodeA = await Tandem.open("yuri", mkProfile("lan-a"), createMemoryKeyStore(), {});
      const nodeB = await Tandem.open("yuri", mkProfile("lan-b"), createMemoryKeyStore(), {});
      const nodeC = await Tandem.open("yuri", mkProfile("lan-c"), createMemoryKeyStore(), {});
      nets.push(nodeA, nodeB, nodeC);

      expect(nodeA.getDirectEndpoints().length).toBe(0);
      expect(nodeB.getDirectEndpoints().length).toBe(0);

      // 2. Register A, join B & C -> listeners open automatically ONLY after authenticated membership!
      const reg = await nodeA.account.register({ requestId: "lan-reg-1", accountId: "lan-acct" });
      await nodeB.account.signIn({ requestId: "lan-join-b", accountId: "lan-acct", networkId: reg.networkId });
      await nodeA.account.approve({ requestId: "lan-app-b", joinRequestId: "lan-join-b", expectedEpoch: 1 });
      await nodeB.account.claimDecision("lan-join-b");

      await nodeC.account.signIn({ requestId: "lan-join-c", accountId: "lan-acct", networkId: reg.networkId });
      await nodeA.account.approve({ requestId: "lan-app-c", joinRequestId: "lan-join-c", expectedEpoch: 2 });
      await nodeC.account.claimDecision("lan-join-c");

      const bDirectEps = nodeB.getDirectEndpoints();
      const bLocalEp = bDirectEps.find((e) => e.path === "local");
      const bLanEp = bDirectEps.find((e) => e.path === "lan");
      expect(bLocalEp).toBeDefined();
      expect(bLanEp).toBeDefined();
      expect(isLoopbackAddress(parseHostPort(bLocalEp!.address).host)).toBe(true);
      // Critical: LAN endpoint MUST be a real non-loopback LAN IP (NEVER 127.0.0.1!)
      expect(isLoopbackAddress(parseHostPort(bLanEp!.address).host)).toBe(false);
      expect(realCandidates.lanIpv4).toContain(parseHostPort(bLanEp!.address).host);

      // 3. Publish on B -> A discovers B's real LAN IP and connects directly over LAN TCP!
      const leaseB = await nodeB.publish("lan-echo", 1, { real: true }, async (s, caller) => {
        const msg = await s.read();
        await s.write(new TextEncoder().encode(`lan-ok:${caller.principal.instanceId}:${new TextDecoder().decode(msg ?? new Uint8Array())}`));
        await s.shutdownWrite();
      });

      const offers = await nodeA.listOffers("lan-echo", 1);
      expect(offers.length).toBe(1);
      const advertisedLan = offers[0]!.endpoints.find((e) => e.path === "lan");
      expect(advertisedLan).toBeDefined();
      expect(isLoopbackAddress(parseHostPort(advertisedLan!.address).host)).toBe(false);

      const routes = nodeA.select(offers, { preferLocal: true, preferDirect: true });
      expect(routes[0]!.path).toBe("lan");
      expect(isLoopbackAddress(parseHostPort(routes[0]!.endpoint).host)).toBe(false);
      const stream = await nodeA.open(routes[0]!, "invoke", nodeA.currentAppGrant);
      await stream.write(new TextEncoder().encode("real-lan-hello"));
      await stream.shutdownWrite();
      expect(new TextDecoder().decode((await stream.read()) ?? new Uint8Array())).toBe("lan-ok:lan-a:real-lan-hello");
      await stream.close();

      // 4. Reject loopback-as-LAN from another device!
      const forgedWithRelay: Offer = {
        ...offers[0]!,
        endpoints: [
          { path: "lan", address: bLocalEp!.address }, // Forged 127.0.0.1 as LAN!
          { path: "ipv6", address: "[::1]:44444" }, // Forged ::1 as IPv6!
          { path: "relay", address: server.relayUrl },
        ],
      };
      const sanitizedRoutes = nodeA.select([forgedWithRelay], { preferLocal: true, preferDirect: true });
      expect(sanitizedRoutes.map((r) => r.path)).toEqual(["relay"]);

      const forgedOnlyLoopbackLan: Offer = {
        ...offers[0]!,
        endpoints: [{ path: "lan", address: bLocalEp!.address }],
      };
      expect(() => nodeA.select([forgedOnlyLoopbackLan], { preferLocal: true, preferDirect: true })).toThrow(/unavailable/);

      // Even manually bypassing select() and calling open() with loopback on path="lan" MUST be rejected!
      const manualForgedRoute: Route = {
        ...routes[0]!,
        path: "lan",
        endpoint: bLocalEp!.address,
      };
      await expect(nodeA.open(manualForgedRoute, "forged", nodeA.currentAppGrant)).rejects.toThrow(/denied/);

      // 5. Listener reclamation on signOut (C signs out -> TCP port closed immediately!)
      const cLanEp = nodeC.getDirectEndpoints().find((e) => e.path === "lan")!;
      const cHp = parseHostPort(cLanEp.address);
      expect(await canTcpConnect(cHp.host, cHp.port)).toBe(true);
      await nodeC.account.signOut();
      expect(nodeC.getDirectEndpoints().length).toBe(0);
      expect(await canTcpConnect(cHp.host, cHp.port)).toBe(false);

      // 6. Listener reclamation on revocation (A revokes B -> B closes its TCP listeners immediately!)
      const bHp = parseHostPort(bLanEp!.address);
      expect(await canTcpConnect(bHp.host, bHp.port)).toBe(true);
      const stA = await nodeA.account.status();
      await nodeA.account.revoke({ requestId: "lan-rev-b", targetDeviceId: nodeB.self.deviceId, expectedEpoch: stA.membershipEpoch });
      await Bun.sleep(60);
      expect(nodeB.getDirectEndpoints().length).toBe(0);
      expect(await canTcpConnect(bHp.host, bHp.port)).toBe(false);

      await leaseB.withdraw();

      // 7. Membership expiry automatically reclaims direct TCP listeners without manual signOut!
      const ksExp = createMemoryKeyStore();
      const expNode = await Tandem.open("yuri", mkProfile("lan-exp"), ksExp, {});
      nets.push(expNode);
      const regExp = await expNode.account.register({ requestId: "lan-reg-exp", accountId: "lan-exp-acct" });
      const expLanEp = expNode.getDirectEndpoints().find((e) => e.path === "lan")!;
      expect(expLanEp).toBeDefined();
      await expNode.close();

      // Rewrite persisted session with a short 120ms membershipExpiresAt and reopen
      const sessKey = `tandem:session:yuri:${server.issuerId}:lan-exp`;
      const savedSess = JSON.parse(new TextDecoder().decode((await ksExp.get(sessKey))!)) as Record<string, unknown>;
      savedSess.membershipExpiresAt = Date.now() + 120;
      await ksExp.set(sessKey, new TextEncoder().encode(JSON.stringify(savedSess)));

      const expNodeReopened = await Tandem.open("yuri", mkProfile("lan-exp"), ksExp, {});
      nets.push(expNodeReopened);
      const activeExpLan = expNodeReopened.getDirectEndpoints().find((e) => e.path === "lan")!;
      expect(activeExpLan).toBeDefined();
      const activeExpHp = parseHostPort(activeExpLan.address);
      expect(await canTcpConnect(activeExpHp.host, activeExpHp.port)).toBe(true);
      expect(regExp.networkId.length).toBeGreaterThan(0);

      // Wait past membershipExpiresAt -> listener MUST be reclaimed automatically!
      await Bun.sleep(220);
      expect(expNodeReopened.getDirectEndpoints().length).toBe(0);
      expect(await canTcpConnect(activeExpHp.host, activeExpHp.port)).toBe(false);
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("Wi-Fi interface switch updates listeners & published offers dynamically; dead LAN fails bounded and falls back to relay before dispatch; bidirectional multi-path switchRoute; 60s lease auto-renewal", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    const realLanIp = selectDirectBindCandidates().lanIpv4[0]!;
    let blackholeListener: ReturnType<typeof Bun.listen> | null = null;

    try {
      let wifiUp = true;
      const dynamicIfaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> =>
        wifiUp
          ? {
              lo0: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
              utun4: [{ address: "192.168.255.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.168.255.10/24" }],
              en1: [{ address: realLanIp, netmask: "255.255.255.0", family: "IPv4", mac: "02:00:00:00:00:01", internal: false, cidr: `${realLanIp}/24` }],
            }
          : {
              lo0: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
              utun4: [{ address: "192.168.255.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.168.255.10/24" }],
            };

      const nodeA = await Tandem.open(
        "yuri",
        {
          directoryUrl: server.directoryUrl,
          relayUrl: server.relayUrl,
          issuerId: server.issuerId,
          instanceId: "mp-a",
          interfaceWatchIntervalMs: 0,
        },
        createMemoryKeyStore(),
        { connectTimeoutMs: 300, maxParallelProbes: 2 },
      );
      const nodeB = await Tandem.open(
        "yuri",
        {
          directoryUrl: server.directoryUrl,
          relayUrl: server.relayUrl,
          issuerId: server.issuerId,
          instanceId: "mp-b",
          networkInterfacesProvider: dynamicIfaces,
          interfaceWatchIntervalMs: 0,
        },
        createMemoryKeyStore(),
        { connectTimeoutMs: 300 },
      );
      nets.push(nodeA, nodeB);

      const reg = await nodeA.account.register({ requestId: "mp-reg", accountId: "mp-acct" });
      await nodeB.account.signIn({ requestId: "mp-join-b", accountId: "mp-acct", networkId: reg.networkId });
      await nodeA.account.approve({ requestId: "mp-app-b", joinRequestId: "mp-join-b", expectedEpoch: 1 });
      await nodeB.account.claimDecision("mp-join-b");

      // 1. Auto-renewal test: publish with short 350ms TTL -> wait 650ms WITHOUT manual renew() -> MUST still be alive!
      let callCount = 0;
      const leaseAuto = await nodeB.publish(
        "auto-renew-svc",
        1,
        { mode: "auto" },
        async (s) => {
          callCount += 1;
          const d = await s.read();
          await s.write(new TextEncoder().encode("alive:" + new TextDecoder().decode(d ?? new Uint8Array())));
          await s.shutdownWrite();
        },
        { ttlMs: 350 },
      );

      await Bun.sleep(650);
      const stillAliveOffers = await nodeA.listOffers("auto-renew-svc", 1);
      expect(stillAliveOffers.length).toBe(1);
      expect(stillAliveOffers[0]!.expiresAt).toBeGreaterThan(Date.now());
      const aliveRoute = nodeA.select(stillAliveOffers, { preferLocal: false, preferDirect: true })[0]!;
      const aliveStream = await nodeA.open(aliveRoute, "check", nodeA.currentAppGrant);
      await aliveStream.write(new TextEncoder().encode("after-ttl"));
      await aliveStream.shutdownWrite();
      expect(new TextDecoder().decode((await aliveStream.read()) ?? new Uint8Array())).toBe("alive:after-ttl");
      await aliveStream.close();
      await leaseAuto.withdraw();
      // Wait past another renew interval -> withdrawn service MUST NOT be resurrected by auto-renew!
      await Bun.sleep(250);
      expect((await nodeA.listOffers("auto-renew-svc", 1)).length).toBe(0);

      // Verify default TTL is 60_000 ms (60s) when ttlMs is omitted
      const leaseDefaultTtl = await nodeB.publish("default-ttl-svc", 1, {}, async (s) => {
        await s.shutdownWrite();
      });
      const defOffers = await nodeA.listOffers("default-ttl-svc", 1);
      expect(defOffers.length).toBe(1);
      const ttlRemaining = defOffers[0]!.expiresAt - Date.now();
      expect(ttlRemaining).toBeGreaterThan(50_000);
      expect(ttlRemaining).toBeLessThanOrEqual(61_000);
      await leaseDefaultTtl.withdraw();

      // 2. Wi-Fi switch: drop Wi-Fi (only utun4 VPN + lo0 remain) -> LAN listener closes and offer drops lan endpoint!
      let handlerCalls = 0;
      const yuriA = createYuriNetworkAdapter(nodeA);
      const leaseSwitch = await nodeB.publish("wifi-svc", 1, { v: 1 }, async (s) => {
        handlerCalls += 1;
        const chunks: string[] = [];
        while (true) {
          const c = await s.read();
          if (c === null) break;
          chunks.push(new TextDecoder().decode(c));
        }
        await s.write(new TextEncoder().encode(chunks.join("+")));
        await s.shutdownWrite();
      });

      const beforeDrop = await nodeA.listOffers("wifi-svc", 1);
      expect(beforeDrop[0]!.endpoints.some((e) => e.path === "lan")).toBe(true);
      const oldLanHp = parseHostPort(beforeDrop[0]!.endpoints.find((e) => e.path === "lan")!.address);

      wifiUp = false;
      await nodeB.notifyNetworkChanged();
      expect(nodeB.getDirectEndpoints().some((e) => e.path === "lan")).toBe(false);
      expect(await canTcpConnect(oldLanHp.host, oldLanHp.port)).toBe(false);

      const afterDrop = await nodeA.listOffers("wifi-svc", 1);
      expect(afterDrop.length).toBe(1);
      expect(afterDrop[0]!.endpoints.some((e) => e.path === "lan")).toBe(false);
      expect(afterDrop[0]!.endpoints.some((e) => e.path === "relay")).toBe(true);

      // Restore Wi-Fi -> LAN listener re-opens & offer advertises new LAN endpoint again!
      wifiUp = true;
      await nodeB.notifyNetworkChanged();
      expect(nodeB.getDirectEndpoints().some((e) => e.path === "lan")).toBe(true);
      const afterRestore = await nodeA.listOffers("wifi-svc", 1);
      expect(afterRestore[0]!.endpoints.some((e) => e.path === "lan")).toBe(true);

      // 3. Bidirectional multi-path switchRoute: relay -> real LAN -> relay on the SAME stream with zero duplicates!
      const relayRoute = nodeA.select(afterRestore, { preferLocal: false, preferDirect: false }).find((r) => r.path === "relay")!;
      const mpStream = await nodeA.open(relayRoute, "multipath", nodeA.currentAppGrant);
      expect(mpStream.route.path).toBe("relay");
      await mpStream.write(new TextEncoder().encode("seg1-relay"));
      expect(await mpStream.switchRoute("lan")).toBe(true);
      expect(mpStream.route.path).toBe("lan");
      await mpStream.write(new TextEncoder().encode("seg2-lan"));
      expect(await mpStream.switchRoute("relay")).toBe(true);
      expect(mpStream.route.path).toBe("relay");
      await mpStream.write(new TextEncoder().encode("seg3-relay"));
      await mpStream.shutdownWrite();
      expect(new TextDecoder().decode((await mpStream.read()) ?? new Uint8Array())).toBe("seg1-relay+seg2-lan+seg3-relay");
      await mpStream.close();

      // 4. Bounded connect/handshake timeout on dead/stalled LAN -> automatic pre-dispatch failover to relay!
      // Start a stalled TCP listener on realLanIp that accepts TCP but NEVER sends handshake ready (simulates silent drop/firewall stall)
      blackholeListener = Bun.listen({
        hostname: realLanIp,
        port: 0,
        socket: {
          open() {},
          data() {},
        },
      });
      const yuriB = createYuriNetworkAdapter(nodeB);
      let httpHits = 0;
      const unsubHttp = yuriB.publish("failover-http", { role: "b" }, async (req) => {
        httpHits += 1;
        return new Response(`via-relay-fallback:${await req.text()}`, { status: 200 });
      });
      await Bun.sleep(40);
      const realHttpOffers = await nodeA.refreshOffers("failover-http", 1);
      expect(realHttpOffers.length).toBe(1);

      // Replace B's LAN endpoint in A's view with the stalled blackhole port while keeping real relay!
      const poisonedOffer: Offer = {
        ...realHttpOffers[0]!,
        endpoints: [
          { path: "lan", address: `${realLanIp}:${blackholeListener.port}` },
          { path: "relay", address: server.relayUrl },
        ],
      };
      const t0 = Date.now();
      const deadRoutes = nodeA.select([poisonedOffer], { preferLocal: false, preferDirect: true });
      expect(deadRoutes.map((r) => r.path)).toEqual(["lan", "relay"]);

      // Direct open on dead LAN MUST fail bounded within connectTimeoutMs with transportFailedBeforeDispatch
      let lanErr: unknown = null;
      try {
        await nodeA.open(deadRoutes[0]!, "yuri.http", nodeA.currentAppGrant);
      } catch (err) {
        lanErr = err;
      }
      const elapsedSingle = Date.now() - t0;
      expect(lanErr).toBeInstanceOf(TandemError);
      expect((lanErr as TandemError).code).toBe("transportFailedBeforeDispatch");
      expect(elapsedSingle).toBeLessThan(1500);

      // Multi-path openRoutes (used by Yuri adapter) automatically fails over from stalled LAN -> live relay BEFORE sending business payload!
      const t1 = Date.now();
      const fallbackStream = await nodeA.openRoutes(deadRoutes, "yuri.http", nodeA.currentAppGrant);
      expect(fallbackStream.route.path).toBe("relay");
      expect(Date.now() - t1).toBeLessThan(1500);
      await fallbackStream.close();

      // Also test true dead TCP port (ECONNREFUSED) -> immediate pre-dispatch failover to relay (< 150ms)!
      const tempDead = Bun.listen({ hostname: realLanIp, port: 0, socket: { data() {} } });
      const closedPort = tempDead.port;
      tempDead.stop(true);
      const refusedOffer: Offer = {
        ...realHttpOffers[0]!,
        endpoints: [
          { path: "lan", address: `${realLanIp}:${closedPort}` },
          { path: "relay", address: server.relayUrl },
        ],
      };
      const refusedRoutes = nodeA.select([refusedOffer], { preferLocal: false, preferDirect: true });
      const tRefused = Date.now();
      const fastFallbackStream = await nodeA.openRoutes(refusedRoutes, "yuri.http", nodeA.currentAppGrant);
      expect(fastFallbackStream.route.path).toBe("relay");
      expect(Date.now() - tRefused).toBeLessThan(500);
      await fastFallbackStream.close();

      // End-to-end Yuri adapter request with real offer (and verify handler called once)
      const origOffers = yuriA.list("failover-http");
      expect(origOffers.length).toBe(1);
      const resp = await yuriA.request(origOffers, new Request("http://tandem.local/test", { method: "POST", body: "payload1" }));
      expect(resp.status).toBe(200);
      expect(await resp.text()).toBe("via-relay-fallback:payload1");
      expect(httpHits).toBe(1);
      expect(callCount).toBe(1);
      expect(handlerCalls).toBe(1);

      // Policy changes republish endpoints. Never reuse a stale offer after re-enabling relay.
      await nodeB.setAllowRelay(false);
      await expect(nodeA.open(refusedRoutes[1]!, "yuri.http", nodeA.currentAppGrant)).rejects.toThrow(
        /transportFailedBeforeDispatch|denied|unavailable/,
      );
      await nodeB.setAllowRelay(true);
      await expect(nodeA.open(refusedRoutes[1]!, "yuri.http", nodeA.currentAppGrant)).rejects.toThrow(/stale_offer/);
      const restored = nodeA.select(await nodeA.refreshOffers('failover-http',1), {preferLocal:false,preferDirect:true});
      const restoredRelayStream = await nodeA.open(restored.find(r => r.path === 'relay')!, "yuri.http", nodeA.currentAppGrant);
      expect(restoredRelayStream.route.path).toBe("relay");
      await restoredRelayStream.close();

      unsubHttp();
      await leaseSwitch.withdraw();
    } finally {
      try { blackholeListener?.stop(true); } catch {}
      for (const n of nets) await n.close();
      await server.close();
    }
  });
});
