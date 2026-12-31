import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, connect } from 'node:net';
import { randomBytes } from 'node:crypto';

// Only the directory operator runs link serve. Clients never start a daemon.
export interface LinkOptions { binary: string; bind: string; port: number; publicPort?: number }

async function localPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const addr = probe.address();
  await new Promise<void>(resolve => probe.close(() => resolve()));
  if (!addr || typeof addr === 'string') throw new Error('Missing TCP address');
  return addr.port;
}

export async function startServiceLink(options: LinkOptions) {
  for (let attempt = 0; ; attempt++) {
    try { return await launch(options); }
    catch (error) {
      // An ephemeral port must be free for both TCP and UDP until link serve binds it.
      if (options.port !== 0 || attempt >= 3) throw error;
    }
  }
}

async function launch(options: LinkOptions) {
  const port = options.port || await localPort();
  const parent = mkdtempSync(join(tmpdir(), 'tandem-service-'));
  const root = join(parent, 'broker');
  const pending = new Map<string, {devices: string[], cancel: () => void}>();
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    for (const entry of pending.values()) entry.cancel();
    if (child && child.exitCode === null) { child.kill(); await child.exited; }
    rmSync(parent, {recursive:true,force:true});
  };
  try {
    const bind = options.bind;
    const addr = bind.includes(':') ? `[${bind}]:${port}` : `${bind}:${port}`;
    child = Bun.spawn([options.binary,'link','serve',addr], {
      env:{TANDEM_SERVER_DIR:root,TANDEM_SERVICES_ONLY:'1'},stdin:'ignore',stdout:'ignore',stderr:'inherit',
    });
    const host = bind === '0.0.0.0' ? '127.0.0.1' : bind === '::' ? '::1' : bind;
    for (let i=0;;i++) {
      if (child.exitCode !== null || i >= 100) throw new Error(`Tandem link serve did not start on ${addr} (exit ${child.exitCode})`);
      if (await new Promise<boolean>(resolve => {
        const probe = connect({host,port});
        probe.setTimeout(200, () => probe.destroy());
        probe.once('data', () => { resolve(true); probe.destroy(); });
        probe.once('error', () => resolve(false));
        probe.once('close', () => resolve(false));
      })) break;
      await Bun.sleep(20);
    }
    if (!existsSync(join(root,'services-only'))) throw new Error('Missing native service admission');
    const pkHex = readFileSync(join(root,'services-only')).toString('hex');
    if (pkHex.length !== 64) throw new Error('Link identity unavailable');
    return {
      close,
      revoke(device: string) {
        for (const entry of pending.values()) if (entry.devices.includes(device)) entry.cancel();
      },
      cancel(rendezvous: string) { pending.get(rendezvous)?.cancel(); },
      browserSocket() { return connect({host,port}); },
      pair(sender: string, receiver: string) {
        if (closed || child?.exitCode !== null || pending.size >= 256 || sender === receiver ||
            ![sender,receiver].every(id => /^[0-9a-f]{64}$/.test(id))) throw new Error('Link unavailable');
        const rendezvous = randomBytes(16).toString('hex');
        const a = `td1.${sender}.${rendezvous}`, b = `td1.${receiver}.${rendezvous}`;
        const cancel = () => {
          clearTimeout(timer);
          pending.delete(rendezvous);
          for (const name of [a,b]) rmSync(join(root,name), {force:true});
        };
        const timer = setTimeout(cancel, 10_000);
        pending.set(rendezvous, {devices:[sender,receiver],cancel});
        try {
          writeFileSync(join(root,a), `connect|${b}`, {mode:0o600,flag:'wx'});
          writeFileSync(join(root,b), `share|${a}`, {mode:0o600,flag:'wx'});
        } catch (error) { cancel(); throw error; }
        return {rendezvous, pkHex, port:options.publicPort ?? port};
      },
    };
  } catch (error) { await close(); throw error; }
}
