import type { Route, OfferKey } from './network.ts';
import type { Candidate } from './transit.ts';

// Scoped by the authenticated directory session. Including the generation
// prevents a delayed renewal from extending a replacement offer.
export function leaseRef(k: OfferKey, generation: number): string {
  const key = JSON.stringify([
    k.accountId,
    k.networkId,
    k.appId,
    k.service,
    k.deviceId,
    k.instanceId,
    k.offerId,
    generation,
  ]);
  return new Bun.CryptoHasher('sha256').update(key).digest('hex').slice(0, 32);
}

export interface RouteIntent {
  goal: 'directFirst' | 'interactive' | 'bulk' | 'realtime';
  direction: 'send' | 'receive' | 'duplex';
  expectedBytes?: number;
  maxRelays?: 0 | 1 | 2;
  bitrateBps?: number;
  lossLimitMilli?: number;
}
export interface RouteFeedback {
  setupMs?: number;
  rttMs?: number;
  goodputBps?: number;
  queueMs?: number;
  lossRatio?: number;
  jitterMs?: number;
  frameAgeMs?: number;
  media?: boolean;
  failed?: boolean;
}
export interface RouteEstimate extends RouteFeedback {
  sharedBudgetRef?: string;
  offerKey: OfferKey;
  offerRef: string;
  routeRef: string;
  path: Route['path'];
  relayCount: 0 | 1 | 2;
  ageMs?: number;
  confidence: number;
  reason: string;
}
export interface Choice {
  candidate?: Candidate;
  intent: RouteIntent;
  count: number;
  epoch: number;
  estimate: RouteEstimate;
  channel: string;
  group: string;
}
export type RelaySet = { key: OfferKey; paths: Candidate[]; legacy: boolean; endpoint?: string };
type Sample = { values: RouteFeedback; time: number; windows: number; delays?: { time: number; ms: number }[] };
type References = {
  path: Route['path'];
  endpoint: string;
  candidate?: Candidate;
  goal: RouteIntent['goal'];
  direction: RouteIntent['direction'];
  expectedBytes?: number;
  group: string;
  channel: string;
  routeRef: string;
  sharedBudgetRef?: string;
};
type OfferIdentity = {
  key: OfferKey;
  serialized: string;
  generation: number;
  revision: string;
  target: string;
  offerRef: string;
  refs: References[];
};
type State = { current: string; since: number; challenger?: string; streak: number; reason: string };
export const defaultIntent: RouteIntent = { goal: 'directFirst', direction: 'duplex' };
function put<T>(map: Map<string, T>, k: string, v: T, limit = 512) {
  if (map.size >= limit && !map.has(k)) map.delete(map.keys().next().value!);
  map.set(k, v);
}
export class Adaptive {
  private readonly samples = new Map<string, Sample>();
  private readonly states = new Map<string, State>();
  private readonly choices = new WeakMap<Route, Choice>();
  private readonly identities = new Map<string, OfferIdentity>();
  private lastNode?: { name: string; alias: string };
  private salt = crypto.randomUUID();
  epoch = 0;
  constructor(
    private rank: (req: Record<string, unknown>) => Record<string, unknown>,
    private now = () => performance.now(),
  ) {}
  clear() {
    this.epoch++;
    this.samples.clear();
    this.states.clear();
    this.identities.clear();
    this.lastNode = undefined;
    this.salt = crypto.randomUUID();
  }
  choice(r: Route) {
    return this.choices.get(r);
  }
  associate(route: Route, copy: Route) {
    const choice = this.choice(route);
    if (choice) this.choices.set(copy, choice);
  }
  alias(value: string) {
    return new Bun.CryptoHasher('sha256').update(this.salt).update(value).digest('hex').slice(0, 16);
  }
  nodeAlias(name: string) {
    if (this.lastNode?.name === name) return this.lastNode.alias;
    const alias = this.alias(name);
    this.lastNode = { name, alias };
    return alias;
  }
  private sample(key: string, now: number) {
    const s = this.samples.get(key);
    return s && now - s.time < 120000 ? s : undefined;
  }
  feedback(route: Route, values: RouteFeedback) {
    const c = this.choices.get(route);
    if (!c || c.epoch !== this.epoch) return;
    const now = this.now(),
      old = this.sample(c.channel, now);
    const next: Sample = {
      values: { ...old?.values, ...values, failed: values.failed ?? false },
      time: now,
      windows: (old?.windows ?? 0) + 1,
      delays: old?.delays,
    };
    if (c.intent.goal === 'interactive' && values.rttMs !== undefined && values.jitterMs === undefined) {
      const delays = (old?.delays ?? []).filter(d => now - d.time < 60000).slice(-15);
      delays.push({ time: now, ms: values.rttMs });
      next.delays = delays;
      const sorted = delays.map(d => d.ms).sort((a, b) => a - b);
      next.values.jitterMs = sorted.length < 5 ? 0 : sorted[sorted.length - 2]! - sorted[(sorted.length - 1) >> 1]!;
    }
    put(this.samples, c.channel, next);
    const state = this.states.get(c.group);
    const current = state && (state.current === c.channel ? next : this.sample(state.current, now));
    if (!state || !current || current.values.failed) {
      if (!next.values.failed)
        put(this.states, c.group, { current: c.channel, since: now, streak: 0, reason: 'insufficient_samples' });
      return;
    }
    if (c.intent.goal === 'directFirst') return;
    if (!old && state.challenger === c.channel) state.streak = 0;
    const other = state.current === c.channel ? state.challenger : c.channel;
    if (!other) return;
    const candidate = other === c.channel ? next : this.sample(other, now);
    if (!candidate) return;
    const clean = (s: RouteFeedback) => ({
      setupMs: s.setupMs,
      rttMs: s.rttMs,
      goodputBps: s.goodputBps,
      queueMs: s.queueMs,
      frameAgeMs: s.frameAgeMs,
      jitterMs: s.jitterMs,
      failed: s.failed,
      media: s.media,
      lossMilli: s.lossRatio === undefined ? undefined : Math.round(s.lossRatio * 1000),
    });
    const result = this.rank({
      op: 'rank',
      ...c.intent,
      current: clean(current.values),
      candidate: clean(candidate.values),
      nowMs: Math.floor(now - state.since),
      streak: state.challenger === other ? state.streak : 0,
    });
    if (other !== c.channel && Number(result.streak) > 0) return;
    state.challenger = other;
    state.streak = Number(result.streak);
    state.reason = String(result.reason);
    if (result.promote) put(this.states, c.group, { current: other, since: now, streak: 0, reason: state.reason });
  }
  // Native selection returns fresh objects. Reuse only derived identifiers,
  // never caller-owned keys, eligibility, live measurements, or route handles.
  private identity(r: Route) {
    const k = r.offerKey,
      prev = this.identities.get(k.instanceId),
      p = prev?.key;
    if (
      prev &&
      p &&
      prev.generation === r.generation &&
      prev.revision === r.revision &&
      p.issuerId === k.issuerId &&
      p.accountId === k.accountId &&
      p.networkId === k.networkId &&
      p.appId === k.appId &&
      p.deviceId === k.deviceId &&
      p.instanceId === k.instanceId &&
      p.service === k.service &&
      p.offerId === k.offerId
    )
      return prev;
    const identity: OfferIdentity = {
      key: { ...k },
      serialized: JSON.stringify(k),
      generation: r.generation,
      revision: r.revision,
      target: JSON.stringify([k.issuerId, k.accountId, k.networkId, k.appId, k.deviceId, k.instanceId]),
      offerRef: this.alias(JSON.stringify([k, r.generation, r.revision])),
      refs: [],
    };
    // Up to 32 targets × 16 paths. Larger catalogs simply recompute on miss.
    put(this.identities, k.instanceId, identity, 32);
    return identity;
  }

  private references(o: OfferIdentity, r: Route, candidate: Candidate | undefined, intent: RouteIntent) {
    const { goal, direction, expectedBytes } = intent;
    for (const ref of o.refs) {
      if (
        ref.path === r.path &&
        ref.endpoint === r.endpoint &&
        ref.candidate === candidate &&
        ref.goal === goal &&
        ref.direction === direction &&
        ref.expectedBytes === expectedBytes
      )
        return ref;
    }
    const channel = this.alias(
      JSON.stringify([o.target, r.path, r.endpoint, candidate?.ids, candidate?.generations, direction]),
    );
    const ref: References = {
      path: r.path,
      endpoint: r.endpoint,
      candidate,
      goal,
      direction,
      expectedBytes,
      channel,
      group: this.alias(JSON.stringify([o.target, goal, direction, expectedBytes])),
      routeRef: this.alias(o.offerRef + channel),
    };
    const ingress = candidate?.ids[0];
    if (r.path === 'relay' && (ingress || r.endpoint)) {
      const budget = ingress ? ['device', ingress] : ['legacy', r.endpoint];
      ref.sharedBudgetRef = `b-${this.alias(JSON.stringify([...budget, direction]))}`;
    }
    if (o.refs.length === 16) o.refs.shift();
    o.refs.push(ref);
    return ref;
  }

  plan(
    routes: Route[],
    sets: Map<string, RelaySet>,
    intent: RouteIntent,
    mode: string,
    estimates?: RouteEstimate[],
  ) {
    const result: Route[] = [];
    const now = this.now();
    const request = { ...intent };
    const rank = mode === 'adaptive' && intent.goal !== 'directFirst' && this.states.size > 0;
    const output = estimates ?? result;
    type Order = { slots: number[]; scores: number[]; inverted: boolean };
    let groups: Map<string, Order> | undefined;
    for (const r of routes) {
      const identity = this.identity(r);
      const found = r.path === 'relay' ? sets.get(identity.serialized) : undefined;
      const set = found?.endpoint === r.endpoint ? found : undefined;
      const count = set ? set.paths.length + Number(set.legacy) : 1;
      for (let i = 0; i < count; i++) {
        const candidate = set?.paths[i];
        const relayCount = (r.path !== 'relay' ? 0 : (candidate?.ids.length ?? 1)) as 0 | 1 | 2;
        if (relayCount > (intent.maxRelays ?? 2)) continue;
        const { channel, group, routeRef, sharedBudgetRef } = this.references(identity, r, candidate, request);
        const s = this.sample(channel, now),
          state = this.states.get(group);
        const estimate: RouteEstimate = {
          offerRef: identity.offerRef,
          routeRef,
          offerKey: r.offerKey,
          path: r.path,
          relayCount,
          confidence: s ? Math.min(1, s.windows / 3) : 0,
          reason: s?.values.failed
            ? 'failed'
            : !s && this.samples.has(channel)
              ? 'stale'
              : (state?.reason ?? 'insufficient_samples'),
        };
        if (sharedBudgetRef) estimate.sharedBudgetRef = sharedBudgetRef;
        if (s) {
          Object.assign(estimate, s.values);
          estimate.ageMs = Math.floor(now - s.time);
        }
        // Each target owns only its own positions in native priority order.
        if (rank && state && (routes.length > 1 || count > 1)) {
          const score = estimate.failed ? 2 : state.current === channel && s ? 0 : 1;
          groups ??= new Map();
          const order = groups.get(group);
          if (order) {
            if (score < order.scores[order.scores.length - 1]!) order.inverted = true;
            order.slots.push(output.length);
            order.scores.push(score);
          } else groups.set(group, { slots: [output.length], scores: [score], inverted: false });
        }
        if (estimates) {
          estimates.push(estimate);
          continue;
        }
        const route = { ...r, routeRef, relayCount };
        this.choices.set(route, {
          candidate,
          intent: request,
          count: 1,
          epoch: this.epoch,
          estimate,
          channel,
          group,
        });
        result.push(route);
      }
    }
    if (result.length > 1) for (const r of result) this.choices.get(r)!.count = result.length;
    if (groups)
      for (const { slots, scores, inverted } of groups.values()) {
        if (!inverted) continue;
        const items = slots.map((i) => output[i]!);
        let next = 0;
        for (let score = 0; score <= 2; score++) {
          for (let i = 0; i < slots.length; i++) if (scores[i] === score) output[slots[next++]!] = items[i]!;
        }
      }
    return result;
  }
}
