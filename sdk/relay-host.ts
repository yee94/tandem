// Dedicated operator process. Enrollment and service use the same member
// identity, policy checks and application listener as a regular forwarding node.
import { createFileKeyStore, Tandem } from './network.ts';

const required = (name: string) => {
  const value = process.env[`TANDEM_${name}`]?.trim();
  if (!value) throw new Error(`Missing TANDEM_${name}`);
  return value;
};

async function main() {
  const url = new URL(required('DIRECTORY_URL'));
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    throw new Error('Expected HTTPS directory');
  const enroll = process.argv[2] === 'enroll';
  const id = required('INSTANCE_ID'),
    app = required('APP_ID'),
    issuerId = required('ISSUER_ID');
  const store = createFileKeyStore(required('STATE_DIR'));
  const net = await Tandem.open(
    app,
    {
      issuerId,
      directoryUrl: url.origin,
      instanceId: id,
      enableDirectListen: !enroll,
      directListenHost: process.env.TANDEM_LISTEN_HOST,
      directListenPort: Number(required('SERVICE_PORT')),
    },
    store,
    { allowLocal: false },
  );
  const pendingKey = `tandem:enrollment:${issuerId}:${app}:${id}`;
  try {
    if (!net.currentAppGrant) {
      const accountId = required('ACCOUNT_ID'),
        networkId = required('NETWORK_ID');
      const prior = await store.get(pendingKey);
      if (!prior && !enroll) throw new Error('Enroll this relay before serving');
      const requestId = prior ? new TextDecoder().decode(prior) : crypto.randomUUID();
      if (!prior) await store.set(pendingKey, new TextEncoder().encode(requestId));
      const result = await net.account.signIn({ accountId, networkId, requestId });
      if (enroll) {
        console.log(JSON.stringify({ state: result.state, requestId }));
        return;
      }
      if (result.state !== 'active') await net.account.claimDecision(requestId);
      if (!net.currentAppGrant) throw new Error('Awaiting member approval');
      await store.delete(pendingKey);
    }
    if (enroll) return;
    const status = net.relayStatus();
    if (!status.available) throw new Error(`Relay unavailable (${status.reason})`);
    console.log(JSON.stringify({ state: 'available' }));
    await new Promise<void>((resolve) => {
      const stop = () => resolve();
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
    await net.updatePolicy({ suspended: true });
  } finally {
    await net.close();
  }
}
if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    // URL and network errors may include the original input or host.
    const message = error instanceof Error ? error.message : '';
    const safe = /^(Missing TANDEM_[A-Z_]+|Expected HTTPS directory|Enroll this relay before serving|Awaiting member approval)$/.test(message);
    console.error(safe ? message : 'Relay operation failed');
    process.exitCode = 1;
  }
}
