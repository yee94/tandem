import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sdkRoot = process.env.TANDEM_SDK_ROOT || "/opt/tandem-sdk";
const profileUrl = process.env.TANDEM_PROFILE_URL || "https://directory.test.internal:8443/profile.json";
const clientStateDir = process.env.TANDEM_CLIENT_STATE_DIR || "/client-state";
const phase = process.argv[2] || "bootstrap";

interface PublicProfile {
  directoryUrl: string;
  issuerId: string;
  relayUrl: string;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`client-verify: ASSERTION FAILED: ${msg}`);
  }
}

async function fetchAndVerifyProfile(): Promise<PublicProfile> {
  const res = await fetch(profileUrl);
  assert(res.ok, `GET ${profileUrl} returned HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;
  const keys = Object.keys(data).sort();
  assert(
    keys.length === 3 && keys[0] === "directoryUrl" && keys[1] === "issuerId" && keys[2] === "relayUrl",
    `profile.json must contain strictly [directoryUrl, issuerId, relayUrl], got [${keys.join(", ")}]`,
  );
  const profile: PublicProfile = {
    directoryUrl: String(data.directoryUrl),
    issuerId: String(data.issuerId),
    relayUrl: String(data.relayUrl),
  };
  assert(profile.directoryUrl.startsWith("https://"), `directoryUrl must use https://, got ${profile.directoryUrl}`);
  assert(profile.relayUrl.startsWith("wss://"), `relayUrl must use wss://, got ${profile.relayUrl}`);
  assert(/^[0-9a-f]{64}$/.test(profile.issuerId), `issuerId must be 64-hex, got ${profile.issuerId}`);
  return profile;
}

async function main(): Promise<void> {
  const { Tandem, createFileKeyStore } = await import(join(sdkRoot, "sdk", "network.ts"));
  const nativeLibPath = join(sdkRoot, "build", "libtandem_sdk.so");
  const profile = await fetchAndVerifyProfile();

  mkdirSync(clientStateDir, { recursive: true, mode: 0o700 });
  const hostStoreDir = join(clientStateDir, "host-node");
  const clientStoreDir = join(clientStateDir, "client-node");
  mkdirSync(hostStoreDir, { recursive: true, mode: 0o700 });
  mkdirSync(clientStoreDir, { recursive: true, mode: 0o700 });
  const metaFile = join(clientStateDir, "bootstrap.json");

  const mkNetProfile = (instanceId: string) => ({
    directoryUrl: profile.directoryUrl,
    relayUrl: profile.relayUrl,
    issuerId: profile.issuerId,
    instanceId,
    displayName: instanceId,
    nativeLibPath,
    enableDirectListen: false,
  });

  // Force native TDP2 through the TCP listener on the directory hostname.
  const relayOnlyPolicy = {
    allowLocal: false,
    allowLan: false,
    allowIpv6: false,
    allowUdp: false,
    allowRelay: true,
    allowOfflineDirect: false,
  };

  if (phase === "bootstrap") {
    const hostNet = await Tandem.open("yuri", mkNetProfile("ops-host-1"), createFileKeyStore(hostStoreDir), relayOnlyPolicy);
    const clientNet = await Tandem.open("yuri", mkNetProfile("ops-client-1"), createFileKeyStore(clientStoreDir), relayOnlyPolicy);
    try {
      const reg = await hostNet.account.register({ requestId: "ops-reg-1", accountId: "ops-acct", displayName: "ops-host-1" });
      await clientNet.account.signIn({
        requestId: "ops-join-1",
        accountId: "ops-acct",
        networkId: reg.networkId,
        displayName: "ops-client-1",
      });
      await hostNet.account.approve({
        requestId: "ops-approve-1",
        joinRequestId: "ops-join-1",
        expectedEpoch: 1,
      });
      const claimed = await clientNet.account.claimDecision("ops-join-1");
      assert(claimed.state === "active", `expected client active, got ${claimed.state}`);

      const lease = await hostNet.publish("ops-echo", 1, { role: "host" }, async (stream) => {
        const reqBytes = await stream.read();
        const text = new TextDecoder().decode(reqBytes ?? new Uint8Array());
        await stream.write(new TextEncoder().encode(`echo-bootstrap:${text}`));
        await stream.shutdownWrite();
      });

      const offers = await clientNet.listOffers("ops-echo", 1);
      assert(offers.length === 1, `expected 1 offer, got ${offers.length}`);
      const routes = clientNet.select(offers, { preferLocal: false, preferDirect: false });
      assert(routes.length >= 1 && routes[0]!.path === "relay", `expected relay route, got ${JSON.stringify(routes)}`);
      const stream = await clientNet.open(routes[0]!, "ops.ping", clientNet.currentAppGrant);
      await stream.write(new TextEncoder().encode("hello-tdp2"));
      await stream.shutdownWrite();
      const reply = new TextDecoder().decode((await stream.read()) ?? new Uint8Array());
      assert(reply === "echo-bootstrap:hello-tdp2", `unexpected reply: ${reply}`);
      await stream.close();
      await lease.withdraw();

      writeFileSync(
        metaFile,
        JSON.stringify(
          {
            issuerId: profile.issuerId,
            networkId: reg.networkId,
            hostDeviceId: hostNet.self.deviceId,
            clientDeviceId: clientNet.self.deviceId,
          },
          null,
          2,
        ),
      );
      console.log(
        JSON.stringify({
          phase: "bootstrap",
          ok: true,
          profile,
          networkId: reg.networkId,
          relayReply: reply,
        }),
      );
    } finally {
      await clientNet.close();
      await hostNet.close();
    }
    return;
  }

  if (phase === "post-restart") {
    assert(existsSync(metaFile), `missing ${metaFile} from bootstrap phase`);
    const prev = JSON.parse(readFileSync(metaFile, "utf8")) as {
      issuerId: string;
      networkId: string;
      hostDeviceId: string;
      clientDeviceId: string;
    };
    assert(
      profile.issuerId === prev.issuerId,
      `issuerId changed across restart! before=${prev.issuerId} after=${profile.issuerId}`,
    );

    const fresh = await Tandem.open("yuri", mkNetProfile("ops-new"), createFileKeyStore(join(clientStateDir, "fresh")), relayOnlyPolicy);
    try {
      const denial = await fresh.account.register({ requestId: "ops-new", accountId: "ops-new" }).then(
        () => "unexpected success", (err) => String(err),
      );
      assert(denial.includes("HTTP 403: self_registration_disabled"), `expected registration disabled, got ${denial}`);
      const join = await fresh.account.signIn({ requestId: "ops-join-new", accountId: "ops-acct", networkId: prev.networkId });
      assert(join.state === "pending", `expected pending device, got ${join.state}`);
      console.log("  ok: self-registration denied by default, existing account still accepts pending devices");
    } finally {
      await fresh.close();
    }

    const hostNet = await Tandem.open("yuri", mkNetProfile("ops-host-1"), createFileKeyStore(hostStoreDir), relayOnlyPolicy);
    const clientNet = await Tandem.open("yuri", mkNetProfile("ops-client-1"), createFileKeyStore(clientStoreDir), relayOnlyPolicy);
    try {
      const hostStatus = await hostNet.account.status();
      const clientStatus = await clientNet.account.status();
      assert(hostStatus.connected && hostStatus.self?.deviceId === prev.hostDeviceId, "host credentials did not survive restart");
      assert(clientStatus.connected && clientStatus.self?.deviceId === prev.clientDeviceId, "client credentials did not survive restart");
      assert(hostStatus.devices.length === 2, `expected 2 persisted devices after restart, got ${hostStatus.devices.length}`);

      const lease = await hostNet.publish("ops-echo", 1, { role: "host-restarted" }, async (stream) => {
        const reqBytes = await stream.read();
        const text = new TextDecoder().decode(reqBytes ?? new Uint8Array());
        await stream.write(new TextEncoder().encode(`echo-restarted:${text}`));
        await stream.shutdownWrite();
      });

      const offers = await clientNet.listOffers("ops-echo", 1);
      assert(offers.length === 1, `expected 1 offer after restart, got ${offers.length}`);
      const routes = clientNet.select(offers, { preferLocal: false, preferDirect: false });
      const stream = await clientNet.open(routes[0]!, "ops.ping.restart", clientNet.currentAppGrant);
      await stream.write(new TextEncoder().encode("still-trusted"));
      await stream.shutdownWrite();
      const reply = new TextDecoder().decode((await stream.read()) ?? new Uint8Array());
      assert(reply === "echo-restarted:still-trusted", `unexpected post-restart reply: ${reply}`);
      await stream.close();
      await lease.withdraw();

      console.log(
        JSON.stringify({
          phase: "post-restart",
          ok: true,
          issuerIdUnchanged: true,
          issuerId: profile.issuerId,
          persistedDevices: hostStatus.devices.length,
          relayReply: reply,
        }),
      );
    } finally {
      await clientNet.close();
      await hostNet.close();
    }
    return;
  }

  throw new Error(`unknown phase: ${phase}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
