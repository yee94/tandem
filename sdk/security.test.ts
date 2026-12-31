import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Tandem,
  TandemDirectoryServer,
  TandemError,
  createFileKeyStore,
  createMemoryKeyStore,
  type TandemNetwork,
} from "./network.ts";
import { TandemBrowserClient } from "./browser.ts";
import { getNativeLibrary } from "./native.ts";

function makeTempDir(prefix = "tandem-sec-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function signHttpRequest(
  issuerId: string,
  deviceId: string,
  deviceSkHex: string,
  bodyObj: Record<string, unknown>,
  opts: { timestamp?: number; nonce?: string; overrideHeaderDeviceId?: string } = {},
): { bodyText: string; headers: Record<string, string> } {
  const lib = getNativeLibrary();
  const bodyText = JSON.stringify(bodyObj);
  const bodyHash = sha256Hex(new TextEncoder().encode(bodyText));
  const ts = opts.timestamp ?? Date.now();
  const nonce = opts.nonce ?? `n-${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
  const headerDeviceId = opts.overrideHeaderDeviceId ?? deviceId;
  const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${issuerId}|${headerDeviceId}|${ts}|${nonce}|${bodyHash}`;
  const sig = lib.cryptoOp({ op: "sign", skHex: deviceSkHex, message: canonical });
  return {
    bodyText,
    headers: {
      "content-type": "application/json",
      "x-tandem-auth-version": "1",
      "x-tandem-device-id": headerDeviceId,
      "x-tandem-timestamp": String(ts),
      "x-tandem-nonce": nonce,
      "x-tandem-signature": String(sig.sigHex ?? ""),
    },
  };
}

function buildWsAuthFrame(params: {
  role: "events" | "host" | "dial" | "accept";
  issuerId: string;
  accountId: string;
  networkId: string;
  appId: string;
  deviceId: string;
  deviceSkHex: string;
  instanceId: string;
  appGrant: string;
  sessionId?: string;
  targetDeviceId?: string;
  targetInstanceId?: string;
  timestamp?: number;
  nonce?: string;
}): string {
  const lib = getNativeLibrary();
  const ts = params.timestamp ?? Date.now();
  const nonce = params.nonce ?? `ws-${Date.now()}-${Math.random().toString(16).slice(2, 12)}`;
  const sid = params.sessionId ?? "";
  const td = params.targetDeviceId ?? "";
  const ti = params.targetInstanceId ?? "";
  const canonical = `Tandem/ws-auth/v1|${params.role}|${params.issuerId}|${params.accountId}|${params.networkId}|${params.appId}|${params.deviceId}|${params.instanceId}|${sid}|${td}|${ti}|${ts}|${nonce}`;
  const sig = lib.cryptoOp({ op: "sign", skHex: params.deviceSkHex, message: canonical });
  return JSON.stringify({
    type: "auth",
    v: 1,
    role: params.role,
    issuerId: params.issuerId,
    accountId: params.accountId,
    networkId: params.networkId,
    appId: params.appId,
    deviceId: params.deviceId,
    instanceId: params.instanceId,
    appGrant: params.appGrant,
    sessionId: sid,
    targetDeviceId: td,
    targetInstanceId: ti,
    timestamp: ts,
    nonce,
    sigHex: String(sig.sigHex ?? ""),
  });
}

describe("Tandem Pre-Release Security, Isolation, Persistence & Reliability", () => {
  test("default directory denies signed self-registration and preserves trusted local provisioning", async () => {
    const server = await TandemDirectoryServer.start();
    try {
      const kp = getNativeLibrary().cryptoOp({ op: "keygen" });
      const deviceId = String(kp.pkHex);
      const registration = {
        op: "register", requestId: "remote", accountId: "private", appId: "yuri", deviceId, instanceId: "founder",
      };
      const signed = signHttpRequest(server.issuerId, deviceId, String(kp.skHex), registration);
      const response = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST", headers: signed.headers, body: signed.bodyText,
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: "denied", reason: "self_registration_disabled" });
      expect(server.handleOp({ ...registration, requestId: "local" }).ok).toBe(true);
    } finally {
      await server.close();
    }
  });

  test("HTTP /v1/directory/op enforces op whitelist, Ed25519 signature, replay protection, clock window, and ignores client nowMs", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    try {
      const lib = getNativeLibrary();
      const kp = lib.cryptoOp({ op: "keygen" });
      const devPk = String(kp.pkHex);
      const devSk = String(kp.skHex);

      // 1. Internal ops (export_state, import_state, expire_stale) MUST be rejected even with valid signature!
      for (const forbiddenOp of ["export_state", "import_state", "expire_stale", "issuer_info", "bogus_op"]) {
        const signed = signHttpRequest(server.issuerId, devPk, devSk, { op: forbiddenOp, deviceId: devPk });
        const resp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
          method: "POST",
          headers: signed.headers,
          body: signed.bodyText,
        });
        expect(resp.status).toBe(403);
        const json = (await resp.json()) as { ok?: boolean; error?: string };
        expect(json.ok).toBe(false);
        expect(json.error).toBe("denied");
      }

      // 2. Unsigned request MUST be rejected with 401
      const unsignedResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          op: "register",
          requestId: "r-unsigned",
          accountId: "u1",
          appId: "yuri",
          deviceId: devPk,
          instanceId: "inst-u1",
        }),
      });
      expect(unsignedResp.status).toBe(401);

      // 3. Stale timestamp (> 60s old) MUST be rejected with 401
      const staleSigned = signHttpRequest(
        server.issuerId,
        devPk,
        devSk,
        {
          op: "register",
          requestId: "r-stale",
          accountId: "u1",
          appId: "yuri",
          deviceId: devPk,
          instanceId: "inst-u1",
        },
        { timestamp: Date.now() - 120_000 },
      );
      const staleResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: staleSigned.headers,
        body: staleSigned.bodyText,
      });
      expect(staleResp.status).toBe(401);

      // 4. Valid signed register succeeds, and replaying the exact same signed request (same nonce) MUST fail with 401!
      const validSigned = signHttpRequest(server.issuerId, devPk, devSk, {
        op: "register",
        requestId: "r-valid-1",
        accountId: "u1",
        appId: "yuri",
        deviceId: devPk,
        instanceId: "inst-u1",
      });
      const r1 = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: validSigned.headers,
        body: validSigned.bodyText,
      });
      expect(r1.status).toBe(200);
      const r1Json = (await r1.json()) as { ok: boolean; network_id: string; app_grant: string };
      expect(r1Json.ok).toBe(true);

      const replayResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: validSigned.headers,
        body: validSigned.bodyText,
      });
      expect(replayResp.status).toBe(401);

      // 5. Device ID mismatch between header and body MUST be rejected with 401
      const kp2 = lib.cryptoOp({ op: "keygen" });
      const mismatch = signHttpRequest(server.issuerId, String(kp2.pkHex), String(kp2.skHex), {
        op: "account_status",
        accountId: "u1",
        deviceId: devPk,
      });
      const mismatchResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: mismatch.headers,
        body: mismatch.bodyText,
      });
      expect(mismatchResp.status).toBe(401);

      // 6. Client-supplied nowMs MUST be ignored (server uses its own clock):
      // publishing an already-expired offer with fake nowMs: 1 MUST fail with "expired"!
      const fakeClockPublish = signHttpRequest(server.issuerId, devPk, devSk, {
        op: "publish",
        requestId: "pub-fake-clock",
        appGrant: r1Json.app_grant,
        expectedGeneration: 0,
        nowMs: 1,
        offer: {
          key: {
            issuerId: server.issuerId,
            accountId: "u1",
            networkId: r1Json.network_id,
            appId: "yuri",
            deviceId: devPk,
            instanceId: "inst-u1",
            service: "catalog",
            offerId: "off-exp",
          },
          major: 1,
          features: [],
          membershipEpoch: 1,
          generation: 1,
          revision: "1",
          expiresAt: Date.now() - 5_000,
          opaqueMetadata: "{}",
          endpoints: [],
          onlineOnly: false,
        },
      });
      const fakeClockResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: fakeClockPublish.headers,
        body: fakeClockPublish.bodyText,
      });
      const fakeClockJson = (await fakeClockResp.json()) as { ok: boolean; error?: string };
      expect(fakeClockJson.ok).toBe(false);
      expect(fakeClockJson.error).toBe("expired");
    } finally {
      await server.close();
    }
  });

  test("Strict cross-account & cross-app isolation across HTTP, WebSocket events, Relay host/dial/accept, and service-v1 open (no browserMode bypass)", async () => {
    const server = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0 });
    const nets: TandemNetwork[] = [];
    try {
      const mkProfile = (instanceId: string, enableDirectListen = false) => ({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        instanceId,
        displayName: instanceId,
        enableDirectListen,
      });

      // Account A: a1 (yuri), a2 (yuri), aOtherApp (other-app)
      const a1 = await Tandem.open("yuri", mkProfile("inst-a1", false), createMemoryKeyStore(), {});
      const a2 = await Tandem.open("yuri", mkProfile("inst-a2", false), createMemoryKeyStore(), {});
      const aOtherApp = await Tandem.open("other-app", mkProfile("inst-a-other", false), createMemoryKeyStore(), {});
      // Account B: b1 (yuri)
      const b1 = await Tandem.open("yuri", mkProfile("inst-b1", false), createMemoryKeyStore(), {});
      nets.push(a1, a2, aOtherApp, b1);

      const regA = await a1.account.register({ requestId: "reg-a", accountId: "acct-alpha" });
      const regB = await b1.account.register({ requestId: "reg-b", accountId: "acct-beta" });

      // Join a2 and aOtherApp into Account A
      await a2.account.signIn({ requestId: "join-a2", accountId: "acct-alpha", networkId: regA.networkId });
      await a1.account.approve({ requestId: "app-a2", joinRequestId: "join-a2", expectedEpoch: 1 });
      await a2.account.claimDecision("join-a2");

      await aOtherApp.account.signIn({ requestId: "join-a-other", accountId: "acct-alpha", networkId: regA.networkId });
      await a1.account.approve({ requestId: "app-a-other", joinRequestId: "join-a-other", expectedEpoch: 2 });
      await aOtherApp.account.claimDecision("join-a-other");

      // Publish service on a1 (Account A, yuri)
      const leaseA1 = await a1.publish("vault", 1, { owner: "alpha" }, async (s, caller) => {
        const msg = await s.read();
        await s.write(new TextEncoder().encode(`ok:${caller.principal.instanceId}:${new TextDecoder().decode(msg ?? new Uint8Array())}`));
        await s.shutdownWrite();
      });

      // 1. Cross-account HTTP isolation: b1 cannot see Account A's offers, status, pending list, or withdraw a1's lease!
      expect((await b1.listOffers("vault", 1)).length).toBe(0);
      const a1Offers = await a2.listOffers("vault", 1);
      expect(a1Offers.length).toBe(1);

      // Cross-account signed HTTP requests from b1 against Account A MUST all be denied!
      const signedByB1 = (bodyObj: Record<string, unknown>) => {
        const bodyText = JSON.stringify(bodyObj);
        const ts = Date.now();
        const nonce = `xb1-${ts}-${Math.random().toString(16).slice(2, 10)}`;
        const hash = sha256Hex(new TextEncoder().encode(bodyText));
        const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${server.issuerId}|${b1.self.deviceId}|${ts}|${nonce}|${hash}`;
        return fetch(`${server.directoryUrl}/v1/directory/op`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tandem-auth-version": "1",
            "x-tandem-device-id": b1.self.deviceId,
            "x-tandem-timestamp": String(ts),
            "x-tandem-nonce": nonce,
            "x-tandem-signature": b1.signAuthMessage(canonical),
          },
          body: bodyText,
        });
      };

      const crossStatus = (await (
        await signedByB1({
          op: "account_status",
          accountId: "acct-alpha",
          networkId: regA.networkId,
          appId: "yuri",
          deviceId: b1.self.deviceId,
          instanceId: b1.self.instanceId,
          appGrant: b1.currentAppGrant,
        })
      ).json()) as { ok: boolean; error?: string; devices?: unknown[] };
      expect(crossStatus.ok).toBe(false);
      expect(crossStatus.error).toBe("denied");
      expect(crossStatus.devices?.length ?? 0).toBe(0);

      const crossPending = (await (
        await signedByB1({
          op: "list_pending",
          accountId: "acct-alpha",
          networkId: regA.networkId,
          appId: "yuri",
          deviceId: b1.self.deviceId,
          instanceId: b1.self.instanceId,
          appGrant: b1.currentAppGrant,
        })
      ).json()) as { ok: boolean; error?: string };
      expect(crossPending.ok).toBe(false);
      expect(crossPending.error).toBe("denied");

      const crossRevoke = (await (
        await signedByB1({
          op: "revoke",
          requestId: "x-rev-a1",
          accountId: "acct-alpha",
          networkId: regA.networkId,
          appId: "yuri",
          deviceId: b1.self.deviceId,
          instanceId: b1.self.instanceId,
          appGrant: b1.currentAppGrant,
          targetDeviceId: a1.self.deviceId,
          expectedEpoch: 3,
        })
      ).json()) as { ok: boolean; error?: string };
      expect(crossRevoke.ok).toBe(false);
      expect(crossRevoke.error).toBe("denied");

      // Cross-device withdraw attempt (a2 in same account tries to withdraw a1's lease!) MUST fail!
      const crossWithdrawBody = JSON.stringify({
        op: "withdraw",
        requestId: "x-wd-a1",
        appGrant: a2.currentAppGrant,
        deviceId: a2.self.deviceId,
        instanceId: a2.self.instanceId,
        key: a1Offers[0]!.key,
        expectedGeneration: a1Offers[0]!.generation,
      });
      const xwTs = Date.now();
      const xwNonce = `xwd-${xwTs}`;
      const xwCanon = `Tandem/http-auth/v1|POST|/v1/directory/op|${server.issuerId}|${a2.self.deviceId}|${xwTs}|${xwNonce}|${sha256Hex(new TextEncoder().encode(crossWithdrawBody))}`;
      const xwResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tandem-auth-version": "1",
          "x-tandem-device-id": a2.self.deviceId,
          "x-tandem-timestamp": String(xwTs),
          "x-tandem-nonce": xwNonce,
          "x-tandem-signature": a2.signAuthMessage(xwCanon),
        },
        body: crossWithdrawBody,
      });
      // Rejected at HTTP device-binding check (401 device_mismatch)!
      expect(xwResp.status).toBe(401);

      // Oversized HTTP body (> 256 KiB) MUST be rejected with 413
      const hugeResp = await fetch(`${server.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "x".repeat(300 * 1024),
      });
      expect(hugeResp.status).toBe(413);

      // Relay-accept target binding: a DIFFERENT device (aOtherApp or b1) guessing a pending sessionId MUST get 4001 target_mismatch and NOT hijack!
      const rawHostWs = new WebSocket(server.relayUrl);
      const rawHostReady = new Promise<void>((resolve, reject) => {
        rawHostWs.addEventListener("open", () => {
          const ts = Date.now();
          const nonce = `rh-${ts}`;
          const canon = `Tandem/ws-auth/v1|host|${server.issuerId}|acct-alpha|${regA.networkId}|yuri|${a2.self.deviceId}|${a2.self.instanceId}||||${ts}|${nonce}`;
          rawHostWs.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "host",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a2.self.deviceId,
              instanceId: a2.self.instanceId,
              appGrant: a2.currentAppGrant,
              timestamp: ts,
              nonce,
              sigHex: a2.signAuthMessage(canon),
            }),
          );
        });
        rawHostWs.addEventListener("message", (ev) => {
          const m = JSON.parse(String(ev.data)) as { type?: string };
          if (m.type === "auth_ok") resolve();
        });
        rawHostWs.addEventListener("error", () => reject(new Error("raw host ws err")));
      });
      await rawHostReady;

      const hijackedSid = `sid-target-bind-${Date.now()}`;
      const dialWs = new WebSocket(server.relayUrl);
      dialWs.binaryType = "arraybuffer";
      const dialMatched = new Promise<boolean>((resolve) => {
        dialWs.addEventListener("open", () => {
          const ts = Date.now();
          const nonce = `rd-${ts}`;
          const canon = `Tandem/ws-auth/v1|dial|${server.issuerId}|acct-alpha|${regA.networkId}|yuri|${a1.self.deviceId}|${a1.self.instanceId}|${hijackedSid}|${a2.self.deviceId}|${a2.self.instanceId}|${ts}|${nonce}`;
          dialWs.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "dial",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a1.self.deviceId,
              instanceId: a1.self.instanceId,
              appGrant: a1.currentAppGrant,
              sessionId: hijackedSid,
              targetDeviceId: a2.self.deviceId,
              targetInstanceId: a2.self.instanceId,
              timestamp: ts,
              nonce,
              sigHex: a1.signAuthMessage(canon),
            }),
          );
        });
        dialWs.addEventListener("message", (ev) => {
          const b = new Uint8Array(ev.data as ArrayBuffer);
          if (b.byteLength === 1 && b[0] === 49) resolve(true);
        });
        dialWs.addEventListener("close", () => resolve(false));
      });

      // Wait for rawHostWs to receive incoming_relay (note: we did NOT accept yet!)
      await Bun.sleep(40);

      // Now attacker (a1 itself trying to accept a session intended for a2!) attempts accept -> MUST get 4001 target_mismatch!
      const wrongAcceptClose = await new Promise<{ code: number; reason: string }>((resolve) => {
        const badAccept = new WebSocket(server.relayUrl);
        badAccept.addEventListener("open", () => {
          const ts = Date.now();
          const nonce = `ba-${ts}`;
          const canon = `Tandem/ws-auth/v1|accept|${server.issuerId}|acct-alpha|${regA.networkId}|yuri|${a1.self.deviceId}|${a1.self.instanceId}|${hijackedSid}|||${ts}|${nonce}`;
          badAccept.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "accept",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a1.self.deviceId,
              instanceId: a1.self.instanceId,
              appGrant: a1.currentAppGrant,
              sessionId: hijackedSid,
              timestamp: ts,
              nonce,
              sigHex: a1.signAuthMessage(canon),
            }),
          );
        });
        badAccept.addEventListener("close", (ev) => resolve({ code: ev.code, reason: ev.reason }));
      });
      expect(wrongAcceptClose.code).toBe(4001);
      expect(wrongAcceptClose.reason).toBe("target_mismatch");

      // And the REAL target (a2) CAN STILL accept hijackedSid cleanly (attacker did NOT consume pending dialer)!
      const realAccept = new WebSocket(server.relayUrl);
      realAccept.binaryType = "arraybuffer";
      const realAcceptMatched = new Promise<boolean>((resolve) => {
        realAccept.addEventListener("open", () => {
          const ts = Date.now();
          const nonce = `ra-${ts}`;
          const canon = `Tandem/ws-auth/v1|accept|${server.issuerId}|acct-alpha|${regA.networkId}|yuri|${a2.self.deviceId}|${a2.self.instanceId}|${hijackedSid}|||${ts}|${nonce}`;
          realAccept.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "accept",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a2.self.deviceId,
              instanceId: a2.self.instanceId,
              appGrant: a2.currentAppGrant,
              sessionId: hijackedSid,
              timestamp: ts,
              nonce,
              sigHex: a2.signAuthMessage(canon),
            }),
          );
        });
        realAccept.addEventListener("message", (ev) => {
          const b = new Uint8Array(ev.data as ArrayBuffer);
          if (b.byteLength === 1 && b[0] === 49) resolve(true);
        });
        realAccept.addEventListener("close", () => resolve(false));
      });
      expect(await Promise.all([dialMatched, realAcceptMatched])).toEqual([true, true]);
      dialWs.close();
      realAccept.close();
      rawHostWs.close();

      // 2. Unauthenticated WS /v1/events with spoofed URL params MUST be rejected (closed with 4001/4008)
      const unauthEventsClose = await new Promise<number>((resolve) => {
        const ws = new WebSocket(
          `${server.directoryUrl.replace("http://", "ws://")}/v1/events?accountId=acct-alpha&appId=yuri&deviceId=${a1.self.deviceId}&instanceId=inst-a1`,
        );
        ws.addEventListener("open", () => {
          // Send bogus non-auth message
          ws.send(JSON.stringify({ type: "hello" }));
        });
        ws.addEventListener("close", (ev) => resolve(ev.code));
      });
      expect(unauthEventsClose).toBe(4001);

      // 3. Cross-account relay-host hijack attempt MUST fail (b1 cannot overwrite a1's relay host slot!)
      const lib = getNativeLibrary();
      const attackerKp = lib.cryptoOp({ op: "keygen" });
      const hijackHostClose = await new Promise<number>((resolve) => {
        const ws = new WebSocket(server.relayUrl);
        ws.addEventListener("open", () => {
          ws.send(
            buildWsAuthFrame({
              role: "host",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a1.self.deviceId, // Claiming a1's deviceId!
              deviceSkHex: String(attackerKp.skHex), // Signed with attacker's key!
              instanceId: "inst-a1",
              appGrant: a1.currentAppGrant,
            }),
          );
        });
        ws.addEventListener("close", (ev) => resolve(ev.code));
      });
      expect(hijackHostClose).toBe(4001);

      // 4. Cross-account relay-dial attempt: b1 CANNOT dial a1 over relay!
      const b1Key = lib.cryptoOp({ op: "keygen" });
      // Verify using b1's real signer via a fresh browser client targeting a1's offer -> relay rejects!
      const b1CrossDial = new TandemBrowserClient({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        appId: "yuri",
        accountId: "acct-beta",
        networkId: regB.networkId,
        deviceId: b1.self.deviceId,
        instanceId: b1.self.instanceId,
        appGrant: b1.currentAppGrant,
        sign: (msg) => b1.signAuthMessage(msg),
      });
      await expect(b1CrossDial.invokeOnce(a1Offers[0]!, "steal", new TextEncoder().encode("x"))).rejects.toThrow(
        /transportFailedBeforeDispatch|denied|unavailable/,
      );

      // 5. Cross-app relay-dial attempt: aOtherApp (same account, different app!) CANNOT dial a1 (yuri)!
      const otherAppDial = new TandemBrowserClient({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        appId: "other-app",
        accountId: "acct-alpha",
        networkId: regA.networkId,
        deviceId: aOtherApp.self.deviceId,
        instanceId: aOtherApp.self.instanceId,
        appGrant: aOtherApp.currentAppGrant,
        sign: (msg) => aOtherApp.signAuthMessage(msg),
      });
      await expect(otherAppDial.invokeOnce(a1Offers[0]!, "steal", new TextEncoder().encode("x"))).rejects.toThrow(
        /transportFailedBeforeDispatch|denied|unavailable/,
      );

      // 6. Unsigned browserMode:true open frame sent over a legitimately matched relay MUST be rejected with "denied"!
      const fakeSessionId = `bypass-${Date.now()}`;
      const bypassResult = await new Promise<{ ok?: boolean; code?: string }>((resolve, reject) => {
        const ws = new WebSocket(server.relayUrl);
        ws.binaryType = "arraybuffer";
        let matched = false;
        ws.addEventListener("open", () => {
          ws.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "dial",
              issuerId: server.issuerId,
              accountId: "acct-alpha",
              networkId: regA.networkId,
              appId: "yuri",
              deviceId: a2.self.deviceId,
              instanceId: a2.self.instanceId,
              appGrant: a2.currentAppGrant,
              sessionId: fakeSessionId,
              targetDeviceId: a1.self.deviceId,
              targetInstanceId: a1.self.instanceId,
              ...(() => {
                const timestamp = Date.now();
                const nonce = `n-byp-${Date.now()}`;
                const canonical = `Tandem/ws-auth/v1|dial|${server.issuerId}|acct-alpha|${regA.networkId}|yuri|${a2.self.deviceId}|${a2.self.instanceId}|${fakeSessionId}|${a1.self.deviceId}|${a1.self.instanceId}|${timestamp}|${nonce}`;
                return { timestamp, nonce, sigHex: a2.signAuthMessage(canonical) };
              })(),
            }),
          );
        });
        ws.addEventListener("message", (ev) => {
          const raw = new Uint8Array(ev.data as ArrayBuffer);
          if (!matched && raw.byteLength === 1 && raw[0] === 49) {
            matched = true;
            const eph = lib.cryptoOp({ op: "ephemeral" });
            ws.send(
              new TextEncoder().encode(
                JSON.stringify({
                  v: 1,
                  scope: "service-v1",
                  mode: "open",
                  browserMode: true, // Attempt legacy signature bypass!
                  openId: `open-byp-${Date.now()}`,
                  streamId: `str-byp-${Date.now()}`,
                  offerKey: a1Offers[0]!.key,
                  generation: a1Offers[0]!.generation,
                  revision: a1Offers[0]!.revision,
                  purpose: "invoke",
                  callerGrant: a2.currentAppGrant,
                  caller: a2.self,
                  ephPkHex: String(eph.pkHex),
                  // NO sigHex!
                }),
              ),
            );
            return;
          }
          if (matched) {
            resolve(JSON.parse(new TextDecoder().decode(raw)) as { ok?: boolean; code?: string });
            ws.close();
          }
        });
        ws.addEventListener("error", () => reject(new Error("ws error")));
      });
      expect(bypassResult.ok).toBe(false);
      expect(bypassResult.code).toBe("denied");

      // 7. Legitimate signed browser client (same account + same app) SUCCEEDS end-to-end!
      const goodBrowser = new TandemBrowserClient({
        directoryUrl: server.directoryUrl,
        relayUrl: server.relayUrl,
        issuerId: server.issuerId,
        appId: "yuri",
        accountId: "acct-alpha",
        networkId: regA.networkId,
        deviceId: a2.self.deviceId,
        instanceId: a2.self.instanceId,
        appGrant: a2.currentAppGrant,
        sign: (msg) => a2.signAuthMessage(msg),
      });
      const brOffers = await goodBrowser.listOffers("vault", 1);
      expect(brOffers.length).toBe(1);
      const reply = await goodBrowser.invokeOnce(brOffers[0]!, "invoke", new TextEncoder().encode("legit-browser"));
      expect(new TextDecoder().decode(reply)).toBe("ok:inst-a2:legit-browser");

      // 8. Scoped revocation event: revoking a2 notifies Account A, NEVER leaks to Account B!
      let b1SawRevoke = false;
      const b1EventsWs = new WebSocket(server.directoryUrl.replace("http://", "ws://") + "/v1/events");
      await new Promise<void>((resolve, reject) => {
        b1EventsWs.addEventListener("open", () => {
          const timestamp = Date.now();
          const nonce = `ev-b1-${Date.now()}`;
          const canonical = `Tandem/ws-auth/v1|events|${server.issuerId}|acct-beta|${regB.networkId}|yuri|${b1.self.deviceId}|${b1.self.instanceId}||||${timestamp}|${nonce}`;
          b1EventsWs.send(
            JSON.stringify({
              type: "auth",
              v: 1,
              role: "events",
              issuerId: server.issuerId,
              accountId: "acct-beta",
              networkId: regB.networkId,
              appId: "yuri",
              deviceId: b1.self.deviceId,
              instanceId: b1.self.instanceId,
              appGrant: b1.currentAppGrant,
              timestamp,
              nonce,
              sigHex: b1.signAuthMessage(canonical),
            }),
          );
        });
        b1EventsWs.addEventListener("message", (ev) => {
          const msg = JSON.parse(String(ev.data)) as { type?: string };
          if (msg.type === "auth_ok") resolve();
          else if (msg.type === "revoked" || msg.type === "directory_changed") b1SawRevoke = true;
        });
        b1EventsWs.addEventListener("error", () => reject(new Error("b1 events ws error")));
      });

      await a1.account.revoke({ requestId: "rev-a2", targetDeviceId: a2.self.deviceId, expectedEpoch: 3 });
      await Bun.sleep(60);
      expect(b1SawRevoke).toBe(false);
      b1EventsWs.close();
      expect(b1Key.ok).toBe(true);

      await leaseA1.withdraw();
    } finally {
      for (const n of nets) await n.close();
      await server.close();
    }
  });

  test("Atomic persistence, zero writes on reads, real server + client restart recovery, corrupted state & read-only disk failure reporting", async () => {
    const dataDir = makeTempDir("tandem-persist-");
    const ksA1Dir = makeTempDir("tandem-ks-a1-");
    const ksA2Dir = makeTempDir("tandem-ks-a2-");
    const ksA3Dir = makeTempDir("tandem-ks-a3-");
    const ksB1Dir = makeTempDir("tandem-ks-b1-");
    let server1: TandemDirectoryServer | null = null;
    let server2: TandemDirectoryServer | null = null;
    const nets: TandemNetwork[] = [];

    try {
      server1 = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0, dataDir });
      const issuerId1 = server1.issuerId;

      const mkProfile = (srv: TandemDirectoryServer, instanceId: string) => ({
        directoryUrl: srv.directoryUrl,
        relayUrl: srv.relayUrl,
        issuerId: srv.issuerId,
        instanceId,
        displayName: instanceId,
      });

      const a1 = await Tandem.open("yuri", mkProfile(server1, "inst-a1"), createFileKeyStore(ksA1Dir), {});
      const a2 = await Tandem.open("yuri", mkProfile(server1, "inst-a2"), createFileKeyStore(ksA2Dir), {});
      const a3 = await Tandem.open("yuri", mkProfile(server1, "inst-a3"), createFileKeyStore(ksA3Dir), {});
      const b1 = await Tandem.open("yuri", mkProfile(server1, "inst-b1"), createFileKeyStore(ksB1Dir), {});
      nets.push(a1, a2, a3, b1);

      const regA = await a1.account.register({ requestId: "p-reg-a", accountId: "persist-alpha" });
      await b1.account.register({ requestId: "p-reg-b", accountId: "persist-beta" });

      await a2.account.signIn({ requestId: "p-join-a2", accountId: "persist-alpha", networkId: regA.networkId });
      await a1.account.approve({ requestId: "p-app-a2", joinRequestId: "p-join-a2", expectedEpoch: 1 });
      await a2.account.claimDecision("p-join-a2");

      await a3.account.signIn({ requestId: "p-join-a3", accountId: "persist-alpha", networkId: regA.networkId });
      await a1.account.approve({ requestId: "p-app-a3", joinRequestId: "p-join-a3", expectedEpoch: 2 });
      await a3.account.claimDecision("p-join-a3");

      // Stop a3 BEFORE revoking (offline revocation) so its persisted FileKeyStore still holds its old grant on restart
      const a3DeviceId = a3.self.deviceId;
      await a3.close();

      // Revoke offline a3 before server restart
      await a1.account.revoke({ requestId: "p-rev-a3", targetDeviceId: a3DeviceId, expectedEpoch: 3 });

      // Publish offers on a1 and b1
      await a1.publish("notes", 1, { acct: "alpha" }, async (s) => {
        await s.write(new TextEncoder().encode("alpha-v1"));
        await s.shutdownWrite();
      });
      await b1.publish("notes", 1, { acct: "beta" }, async (s) => {
        await s.write(new TextEncoder().encode("beta-v1"));
        await s.shutdownWrite();
      });

      // Verify state file exists, does NOT contain issuer private seed, and read ops do NOT rewrite disk!
      const statePath = join(dataDir, "directory-state.json");
      const seedHex = readFileSync(join(dataDir, "issuer.seed"), "utf8").trim();
      const diskJson = readFileSync(statePath, "utf8");
      expect(diskJson).not.toContain(seedHex);
      expect(diskJson).toContain("persist-alpha");
      expect(diskJson).toContain("persist-beta");

      await Bun.sleep(20);
      const statBeforeReads = statSync(statePath);
      await a1.account.status();
      await a2.account.status();
      await a1.account.listPending();
      await a2.listOffers("notes", 1);
      await b1.listOffers("notes", 1);
      const statAfterReads = statSync(statePath);
      expect(statAfterReads.mtimeMs).toBe(statBeforeReads.mtimeMs);
      expect(statAfterReads.ino).toBe(statBeforeReads.ino);

      // Shut down all clients and server1 cleanly
      for (const n of nets.splice(0, nets.length)) await n.close();
      await server1.close();
      server1 = null;

      // RESTART server2 with the exact same dataDir!
      server2 = await TandemDirectoryServer.start({ allowSelfRegistration: true, host: "127.0.0.1", port: 0, dataDir });
      expect(server2.issuerId).toBe(issuerId1);

      // Reopen clients from their persisted FileKeyStores!
      const a1r = await Tandem.open("yuri", mkProfile(server2, "inst-a1"), createFileKeyStore(ksA1Dir), {});
      const a2r = await Tandem.open("yuri", mkProfile(server2, "inst-a2"), createFileKeyStore(ksA2Dir), {});
      const a3r = await Tandem.open("yuri", mkProfile(server2, "inst-a3"), createFileKeyStore(ksA3Dir), {});
      const b1r = await Tandem.open("yuri", mkProfile(server2, "inst-b1"), createFileKeyStore(ksB1Dir), {});
      nets.push(a1r, a2r, a3r, b1r);

      // Valid members restore seamlessly with persisted membershipEpoch & isolated offers!
      const stA1 = await a1r.account.status();
      expect(stA1.connected).toBe(true);
      expect(stA1.membershipEpoch).toBe(4);
      expect(stA1.devices.map((d) => d.deviceId).sort()).toEqual([a1r.self.deviceId, a2r.self.deviceId].sort());

      const stB1 = await b1r.account.status();
      expect(stB1.connected).toBe(true);
      expect(stB1.devices.length).toBe(1);

      // Revoked a3 REMAINS revoked after server restart (both status() and re-signIn attempt)!
      const stA3 = await a3r.account.status();
      expect(stA3.connected).toBe(false);
      expect(stA3.reason).toBe("revoked");
      await expect(
        a3r.account.signIn({ requestId: "rejoin-revoked-a3", accountId: "persist-alpha", networkId: regA.networkId }),
      ).rejects.toThrow(/revoked/);

      // Re-publish on a1r and verify real end-to-end call a2r -> a1r works after restart!
      await a1r.publish("notes-restarted", 1, { restored: true }, async (s, caller) => {
        const req = await s.read();
        await s.write(new TextEncoder().encode(`restarted:${caller.principal.instanceId}:${new TextDecoder().decode(req ?? new Uint8Array())}`));
        await s.shutdownWrite();
      });
      const restoredOffersA = await a2r.listOffers("notes-restarted", 1);
      expect(restoredOffersA.length).toBe(1);
      expect((await b1r.listOffers("notes-restarted", 1)).length).toBe(0); // Isolation preserved after restart!

      const route = a2r.select(restoredOffersA, { preferLocal: false, preferDirect: true })[0]!;
      const stream = await a2r.open(route, "invoke", a2r.currentAppGrant);
      await stream.write(new TextEncoder().encode("after-restart"));
      await stream.shutdownWrite();
      expect(new TextDecoder().decode((await stream.read()) ?? new Uint8Array())).toBe("restarted:inst-a2:after-restart");
      await stream.close();

      // A directory at the rename destination forces an atomic write failure even on Windows and as root.
      const extraNet = await Tandem.open("yuri", mkProfile(server2, "inst-ro"), createMemoryKeyStore(), {});
      nets.push(extraNet);
      const backup = `${statePath}.backup`;
      renameSync(statePath, backup);
      mkdirSync(statePath);
      try {
        let persistErr: unknown = null;
        try {
          await extraNet.account.register({ requestId: "reg-ro", accountId: "should-rollback" });
        } catch (err) {
          persistErr = err;
        }
        expect(persistErr).toBeInstanceOf(TandemError);
      } finally {
        rmdirSync(statePath);
        renameSync(backup, statePath);
      }
      // A new request must be able to register the rolled-back account.
      const regAfterRollback = await extraNet.account.register({ requestId: "reg-ro-2", accountId: "should-rollback" });
      expect(regAfterRollback.membership.membershipEpoch).toBe(1);

      for (const n of nets.splice(0, nets.length)) await n.close();
      await server2.close();
      server2 = null;

      // Corrupted directory-state.json MUST fail explicitly on startup (never silently reset!)
      writeFileSync(statePath, "{corrupted-json", { mode: 0o600 });
      let corruptErr: unknown = null;
      try {
        await TandemDirectoryServer.start({ host: "127.0.0.1", port: 0, dataDir });
      } catch (err) {
        corruptErr = err;
      }
      expect(corruptErr).toBeTruthy();
    } finally {
      for (const n of nets) await n.close();
      if (server1) await server1.close();
      if (server2) await server2.close();
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(ksA1Dir, { recursive: true, force: true });
      rmSync(ksA2Dir, { recursive: true, force: true });
      rmSync(ksA3Dir, { recursive: true, force: true });
      rmSync(ksB1Dir, { recursive: true, force: true });
    }
  });

  test("Login ticket security: single-use, concurrency, server-clock expiry, no account override, non-persistence, revocation/signOut/epoch invalidation, and cross-directory isolation", async () => {
    const dataDir = makeTempDir("tandem-ticket-persist-");
    const ksOwnerDir = makeTempDir("tandem-ticket-ks-owner-");
    const ksJoinerDir = makeTempDir("tandem-ticket-ks-joiner-");
    let clockMs = Date.now();
    let server1: TandemDirectoryServer | null = null;
    let server2: TandemDirectoryServer | null = null;
    let otherDirServer: TandemDirectoryServer | null = null;
    const nets: TandemNetwork[] = [];

    try {
      server1 = await TandemDirectoryServer.start({ allowSelfRegistration: true,
        host: "127.0.0.1",
        port: 0,
        dataDir,
        now: () => clockMs,
      });
      otherDirServer = await TandemDirectoryServer.start({ allowSelfRegistration: true,
        host: "127.0.0.1",
        port: 0,
      });

      const mkProfile = (srv: TandemDirectoryServer, instanceId: string) => ({
        directoryUrl: srv.directoryUrl,
        relayUrl: srv.relayUrl,
        issuerId: srv.issuerId,
        instanceId,
        displayName: instanceId,
        enableDirectListen: false,
      });

      const owner = await Tandem.open("yuri", mkProfile(server1, "inst-owner"), createFileKeyStore(ksOwnerDir), {});
      const helper = await Tandem.open("yuri", mkProfile(server1, "inst-helper"), createMemoryKeyStore(), {});
      const acctB = await Tandem.open("yuri", mkProfile(server1, "inst-b"), createMemoryKeyStore(), {});
      nets.push(owner, helper, acctB);

      const regA = await owner.account.register({ requestId: "lt-reg-a", accountId: "lt-alpha" });
      await acctB.account.register({ requestId: "lt-reg-b", accountId: "lt-beta" });

      // Add helper as second approver on lt-alpha
      await helper.account.signIn({ requestId: "lt-join-h", accountId: "lt-alpha", networkId: regA.networkId });
      await owner.account.approve({ requestId: "lt-app-h", joinRequestId: "lt-join-h", expectedEpoch: 1 });
      await helper.account.claimDecision("lt-join-h");

      // Helper for raw signed HTTP POST to server1 using server1's clock
      const postRawSigned = async (
        deviceId: string,
        signFn: (msg: string) => string,
        bodyObj: Record<string, unknown>,
      ) => {
        const bodyText = JSON.stringify(bodyObj);
        const nonce = `lt-${clockMs}-${Math.random().toString(16).slice(2, 10)}`;
        const bodyHash = sha256Hex(new TextEncoder().encode(bodyText));
        const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${server1!.issuerId}|${deviceId}|${clockMs}|${nonce}|${bodyHash}`;
        return await fetch(`${server1!.directoryUrl}/v1/directory/op`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tandem-auth-version": "1",
            "x-tandem-device-id": deviceId,
            "x-tandem-timestamp": String(clockMs),
            "x-tandem-nonce": nonce,
            "x-tandem-signature": signFn(canonical),
          },
          body: bodyText,
        });
      };

      // 1. Cross-account / unauthenticated create_login_ticket MUST be denied
      const crossCreateResp = await postRawSigned(acctB.self.deviceId, (m) => acctB.signAuthMessage(m), {
        op: "create_login_ticket",
        accountId: "lt-alpha",
        networkId: regA.networkId,
        appId: "yuri",
        deviceId: acctB.self.deviceId,
        instanceId: acctB.self.instanceId,
        appGrant: acctB.currentAppGrant,
      });
      const crossCreateJson = (await crossCreateResp.json()) as { ok: boolean; error?: string };
      expect(crossCreateJson.ok).toBe(false);
      expect(crossCreateJson.error).toBe("denied");

      // 2. Server ignores client-supplied nowMs when issuing tickets, and issuing does NOT write disk!
      const statePath = join(dataDir, "directory-state.json");
      await Bun.sleep(20);
      const statBeforeIssue = statSync(statePath);

      const rawIssueResp = await postRawSigned(owner.self.deviceId, (m) => owner.signAuthMessage(m), {
        op: "create_login_ticket",
        accountId: "lt-alpha",
        networkId: regA.networkId,
        appId: "yuri",
        deviceId: owner.self.deviceId,
        instanceId: owner.self.instanceId,
        appGrant: owner.currentAppGrant,
        nowMs: 1, // Attempt to manipulate expiry via client clock!
      });
      const rawIssueJson = (await rawIssueResp.json()) as { ok: boolean; ticket?: string; expiresAt?: number };
      expect(rawIssueJson.ok).toBe(true);
      expect(rawIssueJson.ticket).toMatch(/^[0-9a-f]{64}$/);
      expect(rawIssueJson.expiresAt).toBeGreaterThan(clockMs);
      expect(rawIssueJson.expiresAt!).toBeLessThanOrEqual(clockMs + 5 * 60_000);

      const statAfterIssue = statSync(statePath);
      expect(statAfterIssue.mtimeMs).toBe(statBeforeIssue.mtimeMs);
      expect(statAfterIssue.ino).toBe(statBeforeIssue.ino);
      expect(readFileSync(statePath, "utf8")).not.toContain(rawIssueJson.ticket!);

      // create_login_ticket accepts same input as list_pending (including omitted networkId)
      const omittedNetResp = await postRawSigned(owner.self.deviceId, (m) => owner.signAuthMessage(m), {
        op: "create_login_ticket",
        accountId: "lt-alpha",
        appId: "yuri",
        deviceId: owner.self.deviceId,
        instanceId: owner.self.instanceId,
        appGrant: owner.currentAppGrant,
      });
      const omittedNetJson = (await omittedNetResp.json()) as { ok: boolean; ticket?: string; expiresAt?: number };
      expect(omittedNetJson.ok).toBe(true);
      expect(omittedNetJson.ticket).toMatch(/^[0-9a-f]{64}$/);
      expect(omittedNetJson.expiresAt).toBeGreaterThan(clockMs);

      // 3. Client MUST NOT specify accountId or networkId in redeem_login_ticket
      const joiner1 = await Tandem.open("yuri", mkProfile(server1, "inst-j1"), createFileKeyStore(ksJoinerDir), {});
      const joiner2 = await Tandem.open("yuri", mkProfile(server1, "inst-j2"), createMemoryKeyStore(), {});
      nets.push(joiner1, joiner2);

      const overrideAcctResp = await postRawSigned(joiner1.self.deviceId, (m) => joiner1.signAuthMessage(m), {
        op: "redeem_login_ticket",
        ticket: rawIssueJson.ticket,
        requestId: "lt-override-acct",
        accountId: "lt-beta",
        appId: "yuri",
        deviceId: joiner1.self.deviceId,
        instanceId: joiner1.self.instanceId,
        displayName: "Joiner-1",
      });
      const overrideAcctJson = (await overrideAcctResp.json()) as { ok: boolean; error?: string };
      expect(overrideAcctJson.ok).toBe(false);

      const overrideNetResp = await postRawSigned(joiner1.self.deviceId, (m) => joiner1.signAuthMessage(m), {
        op: "redeem_login_ticket",
        ticket: rawIssueJson.ticket,
        requestId: "lt-override-net",
        networkId: "net-forged",
        appId: "yuri",
        deviceId: joiner1.self.deviceId,
        instanceId: joiner1.self.instanceId,
        displayName: "Joiner-1",
      });
      const overrideNetJson = (await overrideNetResp.json()) as { ok: boolean; error?: string };
      expect(overrideNetJson.ok).toBe(false);

      // Malformed ticket (uppercase / wrong length) MUST be rejected
      await expect(
        joiner1.account.redeemLoginTicket({
          ticket: "A".repeat(64),
          requestId: "lt-bad-hex",
        }),
      ).rejects.toThrow(/invalid_arg|denied/);

      // 4. Concurrent redeem race on the same ticket: strictly ONE succeeds, the other fails!
      const [rA, rB] = await Promise.allSettled([
        joiner1.account.redeemLoginTicket({ ticket: rawIssueJson.ticket!, requestId: "lt-race-1", displayName: "J1" }),
        joiner2.account.redeemLoginTicket({ ticket: rawIssueJson.ticket!, requestId: "lt-race-2", displayName: "J2" }),
      ]);
      const fulfilled = [rA, rB].filter((r) => r.status === "fulfilled");
      const rejected = [rA, rB].filter((r) => r.status === "rejected");
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      // Replaying the consumed ticket MUST fail
      await expect(
        joiner2.account.redeemLoginTicket({ ticket: rawIssueJson.ticket!, requestId: "lt-replay" }),
      ).rejects.toThrow(/denied/);

      // Neither server disk nor joiner FileKeyStore persists the ticket or an unapproved session
      expect(readFileSync(statePath, "utf8")).not.toContain(rawIssueJson.ticket!);
      const pendingJoiner = rA.status === "fulfilled" ? joiner1 : joiner2;
      const pendingReqId = rA.status === "fulfilled" ? "lt-race-1" : "lt-race-2";
      expect(pendingJoiner.currentAppGrant).toBe("");

      // 5. Already-logged-in client MUST refuse implicit account switch on redeemLoginTicket,
      //    and server MUST refuse active same-account device trying to bypass approval via redeem_login_ticket
      const ticketForSwitchCheck = await owner.account.createLoginTicket();
      await expect(
        acctB.account.redeemLoginTicket({ ticket: ticketForSwitchCheck.ticket, requestId: "lt-switch-b" }),
      ).rejects.toThrow(/denied/);
      expect(acctB.self.accountId).toBe("lt-beta");

      const activeBypassResp = await postRawSigned(helper.self.deviceId, (m) => helper.signAuthMessage(m), {
        op: "redeem_login_ticket",
        ticket: ticketForSwitchCheck.ticket,
        requestId: "lt-active-bypass",
        appId: "yuri",
        deviceId: helper.self.deviceId,
        instanceId: helper.self.instanceId,
        displayName: "Helper",
      });
      const activeBypassJson = (await activeBypassResp.json()) as { ok: boolean; state?: string; app_grant?: string };
      expect(activeBypassJson.ok).toBe(false);
      expect(activeBypassJson.state).not.toBe("active");
      expect(activeBypassJson.app_grant ?? "").toBe("");

      // 6. Cross-directory isolation: ticket from server1 MUST fail on otherDirServer
      const ticketCrossDir = await owner.account.createLoginTicket();
      const otherClient = await Tandem.open("yuri", mkProfile(otherDirServer, "inst-other-dir"), createMemoryKeyStore(), {});
      nets.push(otherClient);
      await expect(
        otherClient.account.redeemLoginTicket({ ticket: ticketCrossDir.ticket, requestId: "lt-cross-dir" }),
      ).rejects.toThrow(/denied/);

      // 7. Ticket invalidated on issuer sign_out (even though membershipEpoch does NOT change!)
      const ticketFromHelperSignOut = await helper.account.createLoginTicket();
      await helper.account.signOut();
      const joinerAfterSignOut = await Tandem.open("yuri", mkProfile(server1, "inst-j-so"), createMemoryKeyStore(), {});
      nets.push(joinerAfterSignOut);
      await expect(
        joinerAfterSignOut.account.redeemLoginTicket({ ticket: ticketFromHelperSignOut.ticket, requestId: "lt-after-so" }),
      ).rejects.toThrow(/denied/);

      // Re-add a third approver helper2 so we can test issuer revocation & epoch change
      const helper2 = await Tandem.open("yuri", mkProfile(server1, "inst-helper2"), createMemoryKeyStore(), {});
      nets.push(helper2);
      await helper2.account.signIn({ requestId: "lt-join-h2", accountId: "lt-alpha", networkId: regA.networkId });
      const stBeforeH2 = await owner.account.status();

      // 8. Ticket invalidated on membershipEpoch change (approve increments epoch!)
      const ticketBeforeEpoch = await owner.account.createLoginTicket();
      await owner.account.approve({
        requestId: "lt-app-h2",
        joinRequestId: "lt-join-h2",
        expectedEpoch: stBeforeH2.membershipEpoch,
      });
      await helper2.account.claimDecision("lt-join-h2");
      await expect(
        joinerAfterSignOut.account.redeemLoginTicket({ ticket: ticketBeforeEpoch.ticket, requestId: "lt-after-epoch" }),
      ).rejects.toThrow(/denied/);

      // 9. Ticket invalidated when issuer device is revoked, AND revoked device cannot redeem a fresh ticket!
      const ticketFromHelper2 = await helper2.account.createLoginTicket();
      const stBeforeRev = await owner.account.status();
      await owner.account.revoke({
        requestId: "lt-rev-h2",
        targetDeviceId: helper2.self.deviceId,
        expectedEpoch: stBeforeRev.membershipEpoch,
      });
      await expect(
        joinerAfterSignOut.account.redeemLoginTicket({ ticket: ticketFromHelper2.ticket, requestId: "lt-after-rev" }),
      ).rejects.toThrow(/denied/);

      const freshTicketForRevoked = await owner.account.createLoginTicket();
      const revokedRedeemResp = await postRawSigned(helper2.self.deviceId, (m) => helper2.signAuthMessage(m), {
        op: "redeem_login_ticket",
        ticket: freshTicketForRevoked.ticket,
        requestId: "lt-revoked-self-redeem",
        appId: "yuri",
        deviceId: helper2.self.deviceId,
        instanceId: helper2.self.instanceId,
        displayName: "Revoked-H2",
      });
      const revokedRedeemJson = (await revokedRedeemResp.json()) as { ok: boolean; error?: string };
      expect(revokedRedeemJson.ok).toBe(false);
      expect(revokedRedeemJson.error).toBe("revoked");

      // 10. Ticket expiry enforced by authoritative server clock (expiresAt <= serverNow)
      const ticketForExpiry = await owner.account.createLoginTicket();
      clockMs = ticketForExpiry.expiresAt; // Advance server clock to exact expiry boundary
      const expiredResp = await postRawSigned(joinerAfterSignOut.self.deviceId, (m) => joinerAfterSignOut.signAuthMessage(m), {
        op: "redeem_login_ticket",
        ticket: ticketForExpiry.ticket,
        requestId: "lt-expired",
        appId: "yuri",
        deviceId: joinerAfterSignOut.self.deviceId,
        instanceId: joinerAfterSignOut.self.instanceId,
        displayName: "Late-Joiner",
      });
      const expiredJson = (await expiredResp.json()) as { ok: boolean; error?: string };
      expect(expiredJson.ok).toBe(false);
      expect(expiredJson.error).toBe("expired");

      // 11. Restart clears unredeemed in-memory tickets, while already-redeemed pending JoinRequest survives!
      clockMs = Date.now();
      const ticketBeforeRestart = await owner.account.createLoginTicket();
      expect(readFileSync(statePath, "utf8")).not.toContain(ticketBeforeRestart.ticket);

      await server1.close();
      server1 = null;

      server2 = await TandemDirectoryServer.start({
        host: "127.0.0.1",
        port: 0,
        dataDir,
      });

      const ownerRestarted = await Tandem.open("yuri", mkProfile(server2, "inst-owner"), createFileKeyStore(ksOwnerDir), {});
      const postRestartJoiner = await Tandem.open("yuri", mkProfile(server2, "inst-post-r"), createMemoryKeyStore(), {});
      nets.push(ownerRestarted, postRestartJoiner);

      // Unredeemed ticket from before restart MUST fail
      await expect(
        postRestartJoiner.account.redeemLoginTicket({ ticket: ticketBeforeRestart.ticket, requestId: "lt-post-restart" }),
      ).rejects.toThrow(/denied/);

      // Already-redeemed pending join request from step 4 MUST still be pending after restart
      const pendingAfterRestart = await ownerRestarted.account.listPending();
      expect(pendingAfterRestart.some((p) => p.requestId === pendingReqId)).toBe(true);
    } finally {
      for (const n of nets) await n.close();
      if (server1) await server1.close();
      if (server2) await server2.close();
      if (otherDirServer) await otherDirServer.close();
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(ksOwnerDir, { recursive: true, force: true });
      rmSync(ksJoinerDir, { recursive: true, force: true });
    }
  });
});
