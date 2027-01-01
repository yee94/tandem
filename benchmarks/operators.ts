import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { Tandem, TandemDirectoryServer, createMemoryKeyStore } from '../sdk/network.ts';

const chain = process.argv[2] === 'chain';
const edges = new Set(['A-R1', 'R1-R2', 'R2-B']);
const server = await TandemDirectoryServer.start({
  allowSelfRegistration: true,
  link: false,
  allowRelayEdge: (a, b) => !chain || edges.has(`${a.instanceId}-${b.instanceId}`),
});
const profile = { directoryUrl: server.directoryUrl, issuerId: server.issuerId, enableDirectListen: false };
const a = await Tandem.open('bench', { ...profile, instanceId: 'A' }, createMemoryKeyStore());
const b = await Tandem.open('bench', { ...profile, instanceId: 'B' }, createMemoryKeyStore());
const root = mkdtempSync(join(tmpdir(), 'operators-'));
const processes: Bun.Subprocess[] = [];
try {
  const accountId = 'bench';
  const { networkId } = await a.account.register({ accountId, requestId: 'reg' });
  await b.account.signIn({ accountId, networkId, requestId: 'join' });
  await a.account.approve({ requestId: 'approve', joinRequestId: 'join', expectedEpoch: 1 });
  await b.account.claimDecision('join');
  for (let i = 1; i <= 2; i++) {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '0.0.0.0', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const env = {
      TANDEM_DIRECTORY_URL: server.directoryUrl,
      TANDEM_ISSUER_ID: server.issuerId,
      TANDEM_APP_ID: 'bench',
      TANDEM_NETWORK_ID: networkId,
      TANDEM_ACCOUNT_ID: accountId,
      TANDEM_STATE_DIR: join(root, `R${i}`),
      TANDEM_SERVICE_PORT: String(port),
      TANDEM_INSTANCE_ID: `R${i}`,
      TANDEM_SDK_LIB_PATH: process.env.TANDEM_SDK_LIB_PATH,
    };
    const spawn = (mode: string) =>
      Bun.spawn([process.execPath, join(import.meta.dir, '../sdk/relay-host.ts'), mode], {
        env,
        stdout: 'pipe',
        stderr: 'inherit',
      });
    const request = spawn('enroll');
    assert.equal(await request.exited, 0);
    const { requestId } = await new Response(request.stdout).json();
    await a.account.approve({ requestId: `approve${i}`, joinRequestId: requestId, expectedEpoch: i + 1 });
    const serve = spawn('serve');
    processes.push(serve);
    const state = await serve.stdout.getReader().read();
    assert.equal(JSON.parse(new TextDecoder().decode(state.value)).state, 'available');
  }
  let deliveries = 0;
  await b.publish('file', 1, {}, async (s) => {
    const hash = new Bun.CryptoHasher('sha256');
    for (let chunk; (chunk = await s.read()) !== null; ) hash.update(chunk);
    deliveries++;
    await s.write(hash.digest());
    await s.shutdownWrite();
  });
  const send = async () => {
    const routes = a.select(await a.refreshOffers('file'));
    const s = await a.openRoutes(routes, 'file', a.currentAppGrant);
    assert.equal(s.route.relayCount, chain ? 2 : 1);
    const hash = new Bun.CryptoHasher('sha256');
    for (let j = 0; j < 32; j++) {
      const chunk = crypto.getRandomValues(new Uint8Array(32768));
      hash.update(chunk);
      await s.write(chunk, 'bulk');
    }
    await s.shutdownWrite();
    assert.equal(Buffer.compare((await s.read())!, hash.digest()), 0);
    await s.close();
  };
  await send();
  const first = processes.shift()!;
  first.kill('SIGTERM');
  assert.equal(await first.exited, 0);
  if (chain) assert.throws(() => a.select(a.getCachedOffers('missing')));
  else await send();
  const remaining = await a.refreshOffers('file');
  if (chain) assert.throws(() => a.select(remaining));
  assert.equal(deliveries, chain ? 1 : 2);
  console.log(
    JSON.stringify({
      chain,
      deliveries,
      sha256Verified: true,
      bytes: deliveries * 1048576,
      operatorProcesses: 2,
      legacy: false,
    }),
  );
} finally {
  for (const p of processes) {
    p.kill('SIGTERM');
    await p.exited;
  }
  await a.close();
  await b.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
}
