import { TandemError, type TandemNativeLibrary } from './native.ts';
import type { OfferEndpoint, OfferKey, Principal } from './network.ts';
import { RelayChannel, RelaySlot, type RawLeg } from './relay-channel.ts';

export interface TransitLeg {
  send(frame: Uint8Array): void;
  close(): void;
  setHandlers(frame: (data: Uint8Array) => void, close: (reason: string) => void): void;
  pauseFrames(): void;
  pipeTo(other: TransitLeg, admit: (bytes: number) => boolean): void;
}

export interface Announcement {
  mixedIngress?: boolean;
  lan: boolean;
  ipv6: boolean;
  generation: string;
  chain: boolean;
  multiplex?: boolean;
  endpoint?: OfferEndpoint;
  allowed: boolean;
}
export interface Hop extends Announcement {
  deviceId: string;
  instanceId: string;
}
export interface Candidate {
  ids: string[];
  generations: string[];
  adjacency?: Adjacency & { ageMs: number };
}
export type Adjacency = { setupBucket: number; pressure: number };
export interface Permit {
  coordinatorIngress?: boolean;
  goal: string;
  ref: string;
  path: Hop[];
  key: OfferKey;
  generation: number;
  revision: string;
  direction: string;
  expiry: number;
  byteLimit: number;
}
export interface Ticket {
  permit: Permit;
  signature: string;
}
export function grantMessage(p: Permit) {
  return `Tandem/relaySet/1/grant|${JSON.stringify(p)}`;
}
export function sameScope(a: Principal, b: Principal) {
  return (
    a.accountId === b.accountId && a.issuerId === b.issuerId && a.appId === b.appId && a.networkId === b.networkId
  );
}
const te = new TextEncoder(),
  td = new TextDecoder();
const encode = (value: unknown) => te.encode(JSON.stringify(value));
const failed = (reason = 'failed') =>
  new TandemError('transportFailedBeforeDispatch', 'Relay reservation unavailable', { reason });
type Attach = Ticket & {
  scope: 'relaySet/1';
  cursor: number;
  from: number;
  proof: string;
  slot?: number;
  setupBucket?: number;
};
function attachMessage(signature: string, from: number, cursor: number, slot?: number, setupBucket?: number) {
  return `Tandem/attach|${signature}|${from}|${cursor}${slot === undefined ? '' : `|mux1|${slot}|${setupBucket ?? ''}`}`;
}
function channelKey(p: Permit) {
  return JSON.stringify(p.path.slice(1, 3).map((h) => [h.deviceId, h.instanceId, h.generation, h.endpoint]));
}
function multiplex(p: Permit, from: number, cursor: number) {
  return from === 1 && cursor === 2 && p.path.length === 4 && p.path[1]?.multiplex && p.path[2]?.multiplex;
}
interface Flow {
  permit: Permit;
  abort: AbortController;
  left?: TransitLeg;
  right?: TransitLeg;
  timer: ReturnType<typeof setTimeout>;
  bytes: number;
  ready: boolean;
}

// One reservation per stream. The directory signs all hops together. No hop can
// supply a destination or a replacement next hop in its attach message.
export class Transit {
  private readonly flows = new Map<string, Flow>();
  private readonly used = new Map<string, number>();
  private readonly attaching = new Set<AbortController>();
  private readonly channels = new Map<
    string,
    { pending: Promise<RelayChannel>; abort: AbortController; waiters: number }
  >();
  private readonly reported = new Map<string, Adjacency>();
  private bytes = 0;
  private windowStart = 0;
  private readonly usage = new Map<string, number>();
  private bulkBytes = 0;
  generation = crypto.randomUUID();
  constructor(
    private readonly host: {
      lib: TandemNativeLibrary;
      handle: bigint;
      self: () => Principal;
      available: () => boolean;
      sign: (s: string) => string;
      revoked: (id: string) => boolean;
      limit: () => number;
      connect: (ep: OfferEndpoint, signal: AbortSignal) => Promise<TransitLeg>;
      ingress: (hop: Hop, signal: AbortSignal) => Promise<TransitLeg>;
      timeout: () => number;
      byteLimit: () => number;
      egressLimit: () => number;
      invite: (ticket: Ticket, adjacency?: Adjacency) => boolean;
    },
  ) {}
  get status() {
    return { activeFlows: this.flows.size, wireBytesTx: this.bytes, wireBytesRx: this.bytes };
  }
  private verify(pkHex: string, message: string, sigHex: string) {
    return this.host.lib.cryptoOp({ op: 'verify', pkHex, message, sigHex }).valid === true;
  }
  private valid(t: Ticket, index: number) {
    const me = this.host.self(),
      p = t.permit;
    if (
      !p ||
      !sameScope(p.key, me) ||
      p.expiry <= Date.now() ||
      !this.verify(me.issuerId, grantMessage(p), t.signature)
    )
      return false;
    const hop = p.path[index];
    return (
      hop?.deviceId === me.deviceId &&
      hop.instanceId === me.instanceId &&
      hop.generation === this.generation &&
      !p.path.some((h) => this.host.revoked(h.deviceId))
    );
  }
  private consume(key: string, expiry: number) {
    if (this.used.has(key)) return false;
    if (this.used.size >= 4096) for (const [k, e] of this.used) if (e <= Date.now()) this.used.delete(k);
    if (this.used.size >= 4096) return false;
    this.used.set(key, expiry);
    return true;
  }
  invalidate(device?: string) {
    if (!device) {
      this.generation = crypto.randomUUID();
      this.used.clear();
      this.reported.clear();
    }
    for (const f of this.flows.values())
      if (!device || f.permit.path.some((h) => h.deviceId === device)) this.end(f);
    if (!device) for (const ac of this.attaching) ac.abort();
  }
  private end(f: Flow) {
    if (!this.flows.delete(f.permit.ref)) return;
    clearTimeout(f.timer);
    f.abort.abort();
    f.left?.close();
    f.right?.close();
  }
  private admit(f: Flow, size: number) {
    const now = Date.now(),
      p = f.permit;
    if (now - this.windowStart >= 1000) {
      this.usage.clear();
      this.bulkBytes = 0;
      this.windowStart = now;
    }
    const device = p.path[0]!.deviceId;
    const total = (this.usage.get('total') ?? 0) + size,
      perDevice = (this.usage.get(device) ?? 0) + size;
    const limit = this.host.egressLimit();
    if (
      f.abort.signal.aborted ||
      now >= p.expiry ||
      f.bytes + size > Math.min(p.byteLimit, this.host.byteLimit()) ||
      total > limit ||
      perDevice > limit ||
      (p.goal === 'bulk' && this.bulkBytes + size > limit * 0.9) ||
      (this.usage.size >= 1024 && !this.usage.has(device))
    ) {
      this.end(f);
      return false;
    }
    this.usage.set('total', total);
    this.usage.set(device, perDevice);
    if (p.goal === 'bulk') this.bulkBytes += size;
    f.bytes += size;
    this.bytes += size;
    return true;
  }
  private async sharedLeg(p: Permit, signal: AbortSignal) {
    const key = channelKey(p);
    let channel = this.channels.get(key);
    if (!channel) {
      const remove = () => {
        if (this.channels.get(key) === channel) this.channels.delete(key);
      };
      // A dial belongs to all concurrent reservations. Each caller still has
      // its own cancellation signal and signed admission for its own slot.
      const ac = new AbortController();
      this.attaching.add(ac);
      const pending = this.host
        .connect(p.path[2]!.endpoint!, ac.signal)
        .then((wire) => {
          if (ac.signal.aborted) {
            wire.close();
            throw failed();
          }
          return new RelayChannel(wire as RawLeg, remove);
        })
        .catch((e) => {
          remove();
          throw e;
        })
        .finally(() => this.attaching.delete(ac));
      channel = { pending, abort: ac, waiters: 0 };
      this.channels.set(key, channel);
    }
    const entry = channel;
    entry.waiters++;
    const cancel = () => {
      if (!--entry.waiters && this.attaching.has(entry.abort)) {
        if (this.channels.get(key) === entry) this.channels.delete(key);
        entry.abort.abort();
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const wire = await entry.pending;
      if (signal.aborted) {
        if (!entry.waiters) wire.closeIfUnused();
        throw failed();
      }
      return wire.open();
    } finally {
      signal.removeEventListener('abort', cancel);
      if (!signal.aborted) entry.waiters--;
    }
  }
  async dial(t: Ticket, from: number, cursor: number, signal?: AbortSignal): Promise<TransitLeg> {
    const p = t.permit,
      next = p.path[cursor];
    if (!this.valid(t, from) || !next?.endpoint || signal?.aborted || !this.consume(`out:${p.ref}`, p.expiry))
      throw failed();
    const ac = new AbortController(),
      abort = () => ac.abort();
    this.attaching.add(ac);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, Math.min(this.host.timeout(), p.expiry - Date.now()));
    let leg: TransitLeg | undefined;
    try {
      const shared = multiplex(p, from, cursor);
      const start = shared ? performance.now() : 0;
      const mixed = p.coordinatorIngress && from === 0 && cursor === 1 && p.path.length === 3;
      const socket = (leg = await (shared
        ? this.sharedLeg(p, ac.signal)
        : mixed ? this.ingress(next, ac.signal) : this.host.connect(next.endpoint, ac.signal)));
      if (ac.signal.aborted) throw failed();
      const slot = socket instanceof RelaySlot ? socket.id : undefined;
      // Only the first slot measures TCP establishment, before any target work.
      const setupBucket =
        slot === 1 ? Math.min(16, Math.ceil(Math.log2(1 + performance.now() - start))) : undefined;
      const proof = this.host.sign(attachMessage(t.signature, from, cursor, slot, setupBucket));
      await new Promise<void>((resolve, reject) => {
        const fail = () => reject(failed());
        ac.signal.addEventListener('abort', fail, { once: true });
        socket.setHandlers((frame) => {
          try {
            const reply = JSON.parse(td.decode(frame));
            if (
              reply.reason === 'over_quota' &&
              this.verify(next.deviceId, `Tandem/reject|${proof}|over_quota`, reply.proof)
            )
              return reject(failed('over_quota'));
            if (!this.verify(next.deviceId, `Tandem/ready|${proof}`, reply.proof)) return fail();
            socket.pauseFrames();
            resolve();
          } catch {
            fail();
          }
        }, fail);
        const message = encode({
          scope: 'relaySet/1',
          permit: p,
          signature: t.signature,
          cursor,
          from,
          proof,
          slot,
          setupBucket,
        });
        if (socket instanceof RelaySlot) socket.attach(message);
        else socket.send(message);
      });
      if (ac.signal.aborted || !this.valid(t, from)) throw failed();
      return socket;
    } catch (error) {
      leg?.close();
      throw error instanceof TandemError ? error : failed();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      this.attaching.delete(ac);
    }
  }
  private readonly proofs = new WeakMap<TransitLeg, string>();
  private async ingress(hop: Hop, signal: AbortSignal) {
    const direct = new AbortController();
    const stop = () => direct.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, Math.min(600, this.host.timeout() / 3));
    try {
      return await this.host.connect(hop.endpoint!, direct.signal);
    } catch {
      if (signal.aborted) throw failed();
      return this.host.ingress(hop, signal);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }
  private rejectQuota(leg: TransitLeg, proof: string) {
    leg.send(encode({ reason: 'over_quota', proof: this.host.sign(`Tandem/reject|${proof}|over_quota`) }));
    leg.close();
  }
  accept(leg: TransitLeg, msg: unknown) {
    try {
      this.reserve(leg, msg as Attach);
    } catch {
      leg.close();
    }
  }
  private reserve(leg: TransitLeg, t: Attach) {
    const { permit: p, cursor: i, from } = t;
    if (
      !this.valid(t, i) ||
      !Number.isInteger(i) ||
      !(from === i - 1 || (from === i + 1 && from === p.path.length - 1)) ||
      !this.host.lib.networkOp(this.host.handle, {
        op: 'validate_relay',
        cursor: i,
        pathIds: p.path.map((h) => h.deviceId),
        predecessor: p.path[i - 1]?.deviceId,
        successor: p.path[i + 1]?.deviceId,
      }).ok ||
      !this.verify(p.path[from]!.deviceId, attachMessage(t.signature, from, i, t.slot, t.setupBucket), t.proof) ||
      !this.consume(`${p.ref}:${from}`, p.expiry)
    )
      return leg.close();
    if (t.slot !== undefined) {
      if (!multiplex(p, from, i)) return leg.close();
      if (leg instanceof RelaySlot) {
        if (leg.id !== t.slot) return leg.close();
      } else {
        if (t.slot !== 1) return leg.close();
        const key = channelKey(p);
        const channel = new RelayChannel(
          leg as RawLeg,
          () => {},
          (slot, message) => {
            try {
              const next = JSON.parse(td.decode(message)) as Attach;
              if (next.scope !== 'relaySet/1' || next.slot !== slot.id || channelKey(next.permit) !== key)
                return slot.close();
              this.reserve(slot, next);
            } catch {
              slot.close();
            }
          },
        );
        leg = channel.open();
      }
    } else if (leg instanceof RelaySlot) return leg.close();
    const prev = this.flows.get(p.ref);
    if (!prev && from > i) return leg.close();
    const limit = this.host.limit();
    const reservation = p.goal === 'bulk' && limit > 1 ? Math.max(1, Math.floor(limit * 0.9)) : limit;
    if (!prev && this.flows.size >= reservation) return this.rejectQuota(leg, t.proof);
    if (!prev && !this.host.available()) return leg.close();
    const flow: Flow = prev ?? {
      permit: p,
      bytes: 0,
      ready: false,
      abort: new AbortController(),
      timer: setTimeout(() => this.end(flow), Math.min(this.host.timeout(), p.expiry - Date.now())),
    };
    this.flows.set(p.ref, flow);
    const side = from < i ? 'left' : 'right';
    flow[side] = leg;
    this.proofs.set(leg, t.proof);
    leg.setHandlers(
      () => this.end(flow),
      () => this.end(flow),
    );
    if (i + 2 < p.path.length) {
      void this.dial(t, i, i + 1, flow.abort.signal)
        .then((right) => {
          if (flow.abort.signal.aborted) return right.close();
          flow.right = right;
          this.bridge(flow);
        })
        .catch((error) => {
          if (!flow.abort.signal.aborted && error instanceof TandemError && error.details?.reason === 'over_quota')
            this.rejectQuota(leg, t.proof);
          this.end(flow);
        });
    } else if (from < i) {
      let adjacency: Adjacency | undefined;
      if (t.slot !== undefined) {
        const key = p.path[from]!.generation,
          previous = this.reported.get(key);
        const setupBucket = t.setupBucket ?? previous?.setupBucket;
        const pressure = Math.floor((4 * this.flows.size) / Math.max(limit, 1));
        if (
          setupBucket !== undefined &&
          Number.isInteger(setupBucket) &&
          setupBucket >= 0 &&
          setupBucket <= 16 &&
          (previous?.setupBucket !== setupBucket || previous.pressure !== pressure)
        ) {
          adjacency = { setupBucket, pressure };
          if (this.reported.size >= 32) this.reported.delete(this.reported.keys().next().value!);
          this.reported.set(key, adjacency);
        }
      }
      if (!this.host.invite({ permit: p, signature: t.signature }, adjacency)) this.end(flow);
    } else this.bridge(flow);
  }
  private bridge(f: Flow) {
    const { left, right, permit: p } = f;
    if (!left || !right || f.ready) return;
    if (f.abort.signal.aborted || p.expiry <= Date.now()) return this.end(f);
    f.ready = true;
    clearTimeout(f.timer);
    f.timer = setTimeout(() => this.end(f), p.expiry - Date.now());
    const bind = (src: TransitLeg, dst: TransitLeg) => {
      src.pipeTo(dst, (size) => this.admit(f, size));
      src.setHandlers(
        (frame) => {
          if (this.admit(f, frame.length + 4)) dst.send(frame);
        },
        () => this.end(f),
      );
      const proof = this.proofs.get(src);
      if (proof) src.send(encode({ proof: this.host.sign(`Tandem/ready|${proof}`) }));
    };
    bind(left, right);
    bind(right, left);
  }
}
