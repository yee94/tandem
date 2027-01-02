import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import type { Socket, TCPSocketListener } from "bun";
import {
  TandemError,
  TANDEM_STATUS,
  bytesToHex,
  getNativeLibrary,
  hexToBytes,
  type OpenErrorCode,
  type TandemNativeLibrary,
} from "./native.ts";
import { TandemDirectoryServer } from "./server.ts";
import { Transit, sameScope, type Ticket, type TransitLeg, type Announcement } from "./transit.ts";
import {
  Adaptive,
  leaseRef,
  defaultIntent,
  type RelaySet,
  type RouteIntent,
  type RouteEstimate,
  type RouteFeedback,
} from "./adaptive.ts";
export type { RouteIntent, RouteEstimate, RouteFeedback } from "./adaptive.ts";

export { TandemError, TandemDirectoryServer, type OpenErrorCode };

export type RoutePath = "local" | "lan" | "ipv6" | "udp" | "relay";

export interface Principal {
  issuerId: string;
  accountId: string;
  networkId: string;
  appId: string;
  deviceId: string;
  instanceId: string;
}

export interface Membership {
  principal: Principal;
  membershipEpoch: number;
  allowedServices: string[];
  issuedAt: number;
  expiresAt: number;
  role: string;
  offlineExpiresAt: number;
}

export interface JoinRequest {
  requestId: string;
  accountId: string;
  appId: string;
  networkId: string;
  deviceIdentity: string;
  instanceId: string;
  displayName: string;
  expiresAt: number;
  status: string;
}

export interface JoinDecision {
  requestId: string;
  decision: string;
  approver: Principal;
  membershipEpoch: number;
  sealedGrant: string;
  claimed: boolean;
}

export interface OfferKey {
  issuerId: string;
  accountId: string;
  networkId: string;
  appId: string;
  deviceId: string;
  instanceId: string;
  service: string;
  offerId: string;
}

export interface OfferEndpoint {
  path: RoutePath;
  address: string;
}

export interface Offer {
  key: OfferKey;
  major: number;
  features: string[];
  membershipEpoch: number;
  generation: number;
  revision: string;
  expiresAt: number;
  opaqueMetadata: string;
  endpoints: OfferEndpoint[];
  onlineOnly: boolean;
}

export interface Route {
  routeRef?: string;
  relayCount?: 0 | 1 | 2;
  offerKey: OfferKey;
  generation: number;
  revision: string;
  path: RoutePath;
  endpoint: string;
  observedAt: number;
  expiresAt: number;
  latencyMs: number;
  failureRateMilli: number;
  loadMilli: number;
  stable: boolean;
}

export interface ObserveEvent {
  attemptRef?: string;
  routeRef?: string;
  relayCount?: number;
  goal?: RouteIntent["goal"];
  candidateCount?: number;
  decision?: "predicted" | "validated" | "adopted" | "retained" | "rejected";
  sampleAgeMs?: number;
  confidence?: number;
  setupMs?: number;
  rttMs?: number;
  goodputBps?: number;
  queueMs?: number;
  seq: number;
  kind: "selected" | "ready" | "route_changed" | "degraded" | "closed" | string;
  streamId: string;
  service: string;
  nodeAlias: string;
  reason: string;
  handshakeMs: number;
  path: string;
  oldPath: string;
  appBytesTx: number;
  appBytesRx: number;
  wireBytesTx: number;
  wireBytesRx: number;
  retransmits: number;
  queueDepth: number;
  atMs: number;
}

export type WatchEvent =
  | { type: "snapshot"; snapshotId: string; items: readonly Offer[]; cursor: number }
  | {
      type: "added" | "changed" | "removed";
      previousCursor: number;
      cursor: number;
      key: OfferKey;
      generation: number;
      revision: string;
      offer?: Offer;
      reason?: "withdrawn" | "expired" | "revoked" | string;
    }
  | {
      type: "stale";
      lastCursor: number;
      reason: "cursor_expired" | "expired" | "revoked" | "disconnected" | string;
    };

export interface Subscription<T> extends AsyncIterable<T> {
  poll(): T[];
  close(): void;
}

export interface Lease {
  readonly offerKey: OfferKey;
  readonly generation: number;
  readonly revision: string;
  update(opaqueMetadata: Uint8Array | Record<string, unknown> | string): Promise<void>;
  renew(ttlMs?: number): Promise<void>;
  withdraw(): Promise<void>;
}

export interface NetworkProfile {
  /** Monotonic time for measurement windows only. Authorization always uses wall time. */
  monotonicNow?: () => number;
  directoryUrl: string;
  relayUrl?: string;
  issuerId: string;
  instanceId: string;
  displayName?: string;
  nativeLibPath?: string;
  directListenHost?: string;
  /** Fixed port for an enrolled operator's existing application listener. */
  directListenPort?: number;
  enableDirectListen?: boolean;
  /** Optional system network interface enumerator override (defaults to os.networkInterfaces). */
  networkInterfacesProvider?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** Optional background interface change poll interval in ms (default 5000; 0 disables background poll). */
  interfaceWatchIntervalMs?: number;
}

export interface KeyStore {
  get(key: string): Promise<Uint8Array | null> | Uint8Array | null;
  set(key: string, value: Uint8Array): Promise<void> | void;
  delete(key: string): Promise<void> | void;
}

export interface NetworkPolicy {
  serveRelay?: boolean;
  suspended?: boolean;
  routingMode?: "off" | "observe" | "adaptive";
  relayMaxFlows?: number;
  relayByteLimit?: number;
  relayEgressBytesPerSecond?: number;
  allowLocal?: boolean;
  allowLan?: boolean;
  allowIpv6?: boolean;
  allowUdp?: boolean;
  allowRelay?: boolean;
  allowOfflineDirect?: boolean;
  offlineGrantTtlMs?: number;
  maxParallelProbes?: number;
  connectTimeoutMs?: number;
  /** Optional target-side admission hook for purpose/policy validation. */
  authorizeOpen?: (info: { principal: Principal; service: string; purpose: string }) => boolean;
}

export interface DeviceSummary {
  deviceId: string;
  name: string;
  online: boolean;
  role: string;
  services: string[];
}

export interface AccountStatus {
  available: boolean;
  connected: boolean;
  self?: Principal;
  membershipEpoch: number;
  devices: DeviceSummary[];
  pendingCount: number;
  reason?: string;
}

export interface LoginTicket {
  ticket: string;
  expiresAt: number;
}

export interface StreamCaller {
  principal: Principal;
  purpose: string;
  openId: string;
}

export type StreamHandler = (stream: TandemStream, caller: StreamCaller) => void | Promise<void>;

export interface PublishOptions {
  offerId?: string;
  features?: string[];
  ttlMs?: number;
  onlineOnly?: boolean;
  /** Automatically renew the directory lease before expiry (default true). */
  autoRenew?: boolean;
}

// ---------------------------------------------------------------------------
// System Interface & Address Classification (Zero VPN / Zero System Mutation)
// ---------------------------------------------------------------------------

const EXCLUDED_IFACE_PREFIX_RE =
  /^(lo|loopback|utun|tun|tap|ppp|ipsec|wg|wireguard|tailscale|zerotier|nordlynx|mullvad|proton|clash|mihomo|sing-box|feth|gif|stf|awdl|llw|anpi|anri|bridge|vmnet|vmenet|vboxnet|docker|br-|veth|cni|flannel|kube|virbr|podman|wsl|hyper-v|vethernet|npcap|ham|radmin)/i;
const EXCLUDED_SHORT_IFACE_RE = /^(ts|zt|ap)\d*$/i;
const PREFERRED_PHYSICAL_IFACE_RE = /^(en|eth|wlan|wl|wi-fi|ethernet|eno|enp|ens|wlp|wlo|bond)/i;

function normalizeHost(raw: string): string {
  let h = raw.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  const pct = h.indexOf("%");
  if (pct >= 0) h = h.slice(0, pct);
  return h;
}

export function isLoopbackAddress(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (h === "localhost" || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (h.startsWith("127.")) return true;
  if (h.startsWith("::ffff:127.") || h.startsWith("0:0:0:0:0:ffff:127.")) return true;
  return false;
}

export function isUnspecifiedAddress(host: string): boolean {
  const h = normalizeHost(host);
  return h === "0.0.0.0" || h === "::" || h === "0:0:0:0:0:0:0:0";
}

export function isExcludedInterfaceName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return EXCLUDED_IFACE_PREFIX_RE.test(trimmed) || EXCLUDED_SHORT_IFACE_RE.test(trimmed);
}

function classifyIpv4(addr: string): "rfc1918" | "public" | "excluded" {
  const parts = addr.split(".");
  if (parts.length !== 4) return "excluded";
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return "excluded";
  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 127 || a >= 224) return "excluded";
  if (a === 169 && b === 254) return "excluded"; // APIPA link-local
  if (a === 100 && b >= 64 && b <= 127) return "excluded"; // CGNAT / Tailscale / overlay VPN
  if (a === 198 && (b === 18 || b === 19)) return "excluded"; // Fake-IP / RFC2544 benchmark
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return "rfc1918";
  }
  return "public";
}

function classifyIpv6(addr: string): "ula" | "global" | "excluded" {
  const h = normalizeHost(addr);
  if (!h || !h.includes(":")) return "excluded";
  if (isLoopbackAddress(h) || isUnspecifiedAddress(h)) return "excluded";
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return "excluded"; // link-local fe80::/10
  if (h.startsWith("ff")) return "excluded"; // multicast
  if (h.includes("::ffff:")) return "excluded"; // IPv4-mapped
  if (/^2001:0?db8:/i.test(h)) return "excluded"; // documentation
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return "ula"; // RFC 4193 private LAN IPv6
  if (/^[23][0-9a-f]{3}:/i.test(h)) return "global"; // global unicast
  return "excluded";
}

function parseEndpointHostPort(addr: string): { host: string; port: number } | null {
  if (!addr) return null;
  let host: string;
  let portStr: string;
  if (addr.startsWith("[")) {
    const close = addr.indexOf("]");
    if (close <= 1 || addr[close + 1] !== ":") return null;
    host = addr.slice(1, close);
    portStr = addr.slice(close + 2);
  } else {
    const lastColon = addr.lastIndexOf(":");
    if (lastColon <= 0) return null;
    host = addr.slice(0, lastColon);
    if (host.includes(":")) return null; // unbracketed IPv6 invalid
    portStr = addr.slice(lastColon + 1);
  }
  if (!/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port };
}

function formatEndpointHostPort(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

export function selectDirectBindCandidates(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): { lanIpv4: string[]; directIpv6: string[] } {
  const v4Candidates: Array<{ prio: number; ifName: string; address: string }> = [];
  const v6Candidates: Array<{ prio: number; ifName: string; address: string }> = [];
  const seenV4 = new Set<string>();
  const seenV6 = new Set<string>();

  for (const [ifName, entries] of Object.entries(ifaces)) {
    if (!entries || isExcludedInterfaceName(ifName)) continue;
    const physBonus = PREFERRED_PHYSICAL_IFACE_RE.test(ifName) ? 0 : 10;
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      if (entry.mac && entry.mac.toLowerCase() === "00:00:00:00:00:00") continue;
      const fam = String(entry.family);
      if (fam === "IPv4" || fam === "4") {
        const cls = classifyIpv4(entry.address);
        if (cls === "excluded" || seenV4.has(entry.address)) continue;
        seenV4.add(entry.address);
        v4Candidates.push({
          prio: physBonus + (cls === "rfc1918" ? 0 : 5),
          ifName,
          address: entry.address,
        });
      } else if (fam === "IPv6" || fam === "6") {
        const clean = normalizeHost(entry.address);
        const cls = classifyIpv6(clean);
        if (cls === "excluded" || seenV6.has(clean)) continue;
        seenV6.add(clean);
        v6Candidates.push({
          prio: physBonus + (cls === "ula" ? 0 : 5),
          ifName,
          address: clean,
        });
      }
    }
  }

  v4Candidates.sort((a, b) => a.prio - b.prio || a.ifName.localeCompare(b.ifName) || a.address.localeCompare(b.address));
  v6Candidates.sort((a, b) => a.prio - b.prio || a.ifName.localeCompare(b.ifName) || a.address.localeCompare(b.address));

  return {
    lanIpv4: v4Candidates.slice(0, 4).map((c) => c.address),
    directIpv6: v6Candidates.slice(0, 2).map((c) => c.address),
  };
}

export function createMemoryKeyStore(): KeyStore {
  const map = new Map<string, Uint8Array>();
  return {
    get(key) {
      return map.get(key) ?? null;
    },
    set(key, value) {
      map.set(key, value.slice());
    },
    delete(key) {
      map.delete(key);
    },
  };
}

let ksAtomicSeq = 0;

export function createFileKeyStore(dir: string): KeyStore {
  mkdirSync(dir, { recursive: true });
  const safePath = (k: string) => join(dir, k.replace(/[^a-zA-Z0-9._-]/g, "_") + ".bin");
  return {
    get(key) {
      const p = safePath(key);
      return existsSync(p) ? new Uint8Array(readFileSync(p)) : null;
    },
    set(key, value) {
      const target = safePath(key);
      const tmp = `${target}.tmp.${process.pid}.${++ksAtomicSeq}`;
      let fd = -1;
      try {
        fd = openSync(tmp, "wx", 0o600);
        let off = 0;
        while (off < value.byteLength) {
          const n = writeSync(fd, value, off, value.byteLength - off);
          if (n <= 0) throw new Error("Short write in file keystore");
          off += n;
        }
        fsyncSync(fd);
        closeSync(fd);
        fd = -1;
        renameSync(tmp, target);
      } catch (err) {
        if (fd >= 0) {
          try { closeSync(fd); } catch {}
        }
        try { unlinkSync(tmp); } catch {}
        throw err;
      }
    },
    delete(key) {
      const p = safePath(key);
      if (existsSync(p)) unlinkSync(p);
    },
  };
}

// ---------------------------------------------------------------------------
// Direct and brokered connections share the same native TCP record decoder.
// ---------------------------------------------------------------------------

type FramedLeg = TransitLeg;
type Rebind = (path: RoutePath, signal: AbortSignal) => Promise<{ leg: FramedLeg; route: Route }>;

const MAX_STREAM_INCOMING_QUEUE = 256;
const MAX_STREAM_MEDIA_FRAMES = 64;
const MAX_STREAM_INPUT_EVENTS = 256;
const MAX_WATCH_QUEUE = 128;
const MAX_SEEN_OPEN_IDS = 1024;

function diagnosticText(value = ""): string {
  if (/https?:\/\/|wss?:\/\/|bearer |token=|secret|password|authorization|\/Users\/|\/home\/|[a-z]:\\/i.test(value))
    return "redacted";
  return value.slice(0, 64);
}

function enqueueDiagnostic(queue: ObserveEvent[], event: ObserveEvent) {
  if (queue.length >= 256) {
    const i = queue.findIndex((e) => e.kind !== "closed" && e.reason !== "revoked");
    if (i < 0 && event.kind !== "closed" && event.reason !== "revoked") return;
    queue.splice(Math.max(i, 0), 1);
  }
  queue.push(event);
}

class TcpFramedLeg implements FramedLeg {
  private readonly decoder: ReturnType<TandemNativeLibrary["recordDecoder"]>;
  constructor(private readonly lib: TandemNativeLibrary) {
    this.decoder = lib.recordDecoder("tcp");
  }
  private onFrame?: (frame: Uint8Array) => void;
  private onClose?: (reason: string) => void;
  private queued: Uint8Array[] = [];
  private closed = false;
  private sock?: Socket<TcpLegCtx>;
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private upstream?: Socket<TcpLegCtx>;
  private splice?: (chunk: Uint8Array) => void;
  private onDrain?: () => void;

  raw(onData: (bytes: Uint8Array) => void, onDrain: () => void, onClose: () => void) {
    this.splice = onData;
    this.onDrain = onDrain;
    this.onClose = onClose;
    if (this.closed) onClose();
  }

  pauseInput(paused: boolean) {
    if (paused) this.sock?.pause();
    else this.sock?.resume();
  }

  pauseFrames() {
    this.onFrame = undefined;
  }
  pipeTo(other: FramedLeg, admit: (bytes: number) => boolean) {
    if (other instanceof TcpFramedLeg) {
      other.upstream = this.sock;
      // The remaining TCP records are opaque. Preserve their framing without
      // invoking the native codec or allocating a payload for each packet.
      this.splice = (chunk) => {
        if (admit(chunk.length)) other.writeRaw(chunk);
      };
    }
  }
  drain() {
    while (!this.closed && this.pending.length && this.sock) {
      const first = this.pending[0]!,
        n = this.sock.write(first);
      if (n < 0) {
        this.handleClosed("tcp_error");
        return;
      }
      this.pendingBytes -= n;
      if (n < first.length) {
        this.pending[0] = first.subarray(n);
        return;
      }
      this.pending.shift();
    }
    if (!this.closed) this.upstream?.resume();
    if (!this.closed) this.onDrain?.();
  }

  attach(sock: Socket<TcpLegCtx>): void {
    this.sock = sock;
  }

  feed(chunk: Uint8Array): void {
    while (!this.closed && chunk.byteLength) {
      if (this.splice) return this.splice(chunk);
      let record;
      try {
        record = this.decoder.next(chunk);
      } catch {
        this.close();
        this.onClose?.("invalid_record");
        return;
      }
      if (!record) return;
      chunk = chunk.subarray(record.consumed);
      if (this.onFrame) this.onFrame(record.payload);
      else if (this.queued.length < MAX_STREAM_INCOMING_QUEUE) this.queued.push(record.payload);
      else {
        this.close();
        return;
      }
    }
  }

  handleClosed(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.(reason);
  }

  setHandlers(onFrame: (frame: Uint8Array) => void, onClose: (reason: string) => void): void {
    this.onFrame = onFrame;
    this.onClose = onClose;
    while (this.queued.length > 0 && this.onFrame === onFrame) {
      const next = this.queued.shift()!;
      onFrame(next);
    }
    if (this.closed) onClose("closed");
  }

  send(frame: Uint8Array): void {
    if (this.closed || !this.sock) return;
    this.writeRaw(this.lib.encodeRecord("tcp", frame));
  }

  writeRaw(out: Uint8Array): boolean {
    if (this.closed || !this.sock) return false;
    const n = this.pending.length ? 0 : this.sock.write(out);
    if (n < 0 || this.pendingBytes + out.length - n > 4194304) {
      this.handleClosed("backpressure");
      this.sock.terminate();
      return false;
    }
    if (n < out.length) {
      this.pending.push(new Uint8Array(out.subarray(n)));
      this.pendingBytes += out.length - n;
      this.upstream?.pause();
      return false;
    }
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sock?.end();
    } catch {
      // ignore
    }
  }
}

interface TcpLegCtx {
  leg: TcpFramedLeg;
}

const TDP2_DATA = 2;
const TDP2_FIN = 3;
const TDP2_RESET = 4;
const TDP2_MEDIA = 16;
const TDP2_INPUT = 18;

const LANE_MAP = {
  control: 0,
  interactive: 1,
  media: 2,
  bulk: 3,
} as const;

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: false });

function canonicalOfferKey(k: OfferKey): string {
  return `${k.issuerId}|${k.accountId}|${k.networkId}|${k.appId}|${k.deviceId}|${k.instanceId}|${k.service}|${k.offerId}`;
}

function encodeMetadata(meta: Uint8Array | Record<string, unknown> | string): string {
  if (typeof meta === "string") return meta;
  if (meta instanceof Uint8Array) return bytesToHex(meta);
  return JSON.stringify(meta);
}

// ---------------------------------------------------------------------------
// Authenticated Bidirectional Stream (T2, T4, T5, T6)
// ---------------------------------------------------------------------------

export class TandemStream {
  readonly streamId: string;
  readonly peer: Principal;
  route: Route;

  private readonly lib: TandemNativeLibrary;
  private readonly streamHandle: bigint;
  private readonly mediaHandle: bigint;
  private readonly txKey: Uint8Array;
  private readonly rxKey: Uint8Array;
  private readonly rebindFn?: Rebind;
  private switchingController?: AbortController;
  private mediaUsed = false;
  private readonly onObserve: (ev: Partial<ObserveEvent>) => void;
  private readonly onClosed?: () => void;

  private leg: FramedLeg;
  private txSeq = 1n;
  private lastDeliveredRxSeq = 0n;
  private outOfOrder?: Map<bigint, { kind: number; seq: bigint; payload: Uint8Array }>;
  private incomingQueue: Array<Uint8Array | null> = [];
  private readWaiters: Array<{ resolve: (v: Uint8Array | null) => void; reject: (e: Error) => void }> = [];
  private mediaFrames: Uint8Array[] = [];
  private inputEvents: Uint8Array[] = [];
  private remoteFin = false;
  private localFin = false;
  private closed = false;
  private switching = false;
  private terminalError: TandemError | null = null;
  private appBytesTx = 0;
  private appBytesRx = 0;
  private firstRxAt = 0;
  private firstRxBytes = 0;
  private receiveRate?: number;
  private wireBytesTx = 0;
  private wireBytesRx = 0;

  constructor(params: {
    lib: TandemNativeLibrary;
    streamId: string;
    peer: Principal;
    route: Route;
    txKey: Uint8Array;
    rxKey: Uint8Array;
    leg: FramedLeg;
    onObserve: (ev: Partial<ObserveEvent>) => void;
    rebindFn?: Rebind;
    onClosed?: () => void;
  }) {
    this.lib = params.lib;
    this.streamId = params.streamId;
    this.peer = params.peer;
    this.route = { ...params.route };
    this.txKey = params.txKey;
    this.rxKey = params.rxKey;
    this.leg = params.leg;
    this.onObserve = params.onObserve;
    this.rebindFn = params.rebindFn;
    this.onClosed = params.onClosed;
    this.streamHandle = this.lib.streamOpen(this.streamId, this.route.path);
    this.lib.streamOp(this.streamHandle, { op: "mark_ready" });
    this.mediaHandle = this.lib.mediaOpen();
    this.bindLeg(this.leg);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get phase(): string {
    if (this.closed && this.terminalError) return this.terminalError.code;
    if (this.closed) return "closed";
    const st = this.lib.streamOp(this.streamHandle, { op: "state" });
    return String(st.phase ?? "ready");
  }

  /** Attach a new transport leg seamlessly during route_changed without losing sequence order. */
  attachNewLeg(newLeg: FramedLeg, newPath: RoutePath, next?: Route): void {
    if (this.closed) {
      newLeg.close();
      return;
    }
    const oldLeg = this.leg;
    const oldPath = this.route.path;
    this.leg = newLeg;
    this.firstRxAt = 0;
    this.firstRxBytes = 0;
    this.receiveRate = undefined;
    this.route = next ?? { ...this.route, path: newPath, routeRef: undefined, relayCount: newPath === "relay" ? 1 : 0 };
    this.lib.streamOp(this.streamHandle, { op: "switch_route", newPath });
    this.bindLeg(newLeg);
    // Detach old leg quietly so its close does NOT trigger a transport drop on the active stream
    oldLeg.setHandlers(
      () => {},
      () => {},
    );
    oldLeg.close();
    this.onObserve({
      kind: "route_changed",
      routeRef: this.route.routeRef,
      relayCount: this.route.relayCount,
      streamId: this.streamId,
      service: this.route.offerKey.service,
      nodeAlias: this.peer.instanceId,
      path: newPath,
      oldPath,
      reason: "switched",
      appBytesTx: this.appBytesTx,
      appBytesRx: this.appBytesRx,
      wireBytesTx: this.wireBytesTx,
      wireBytesRx: this.wireBytesRx,
    });
  }

  private bindLeg(leg: FramedLeg): void {
    leg.setHandlers(
      (wire) => {
        if (this.closed || leg !== this.leg) return;
        this.wireBytesRx += wire.byteLength;
        let opened: { kind: number; streamId: number; seq: bigint; payload: Uint8Array };
        try {
          opened = this.lib.openFrame(this.rxKey, wire);
        } catch {
          return;
        }
        if (opened.kind === TDP2_MEDIA) {
          this.mediaUsed = true;
          this.lib.mediaPushShard(this.mediaHandle, opened.seq, opened.payload, BigInt(Date.now()) * 1_000_000n);
          const frame = this.lib.mediaTakeFrame(this.mediaHandle, BigInt(Date.now()) * 1_000_000n);
          if (frame) {
            if (this.mediaFrames.length >= MAX_STREAM_MEDIA_FRAMES) this.mediaFrames.shift();
            this.mediaFrames.push(frame);
          }
          return;
        }
        if (opened.kind === TDP2_INPUT) {
          this.mediaUsed = true;
          const evs = this.lib.mediaReceiveInput(
            this.mediaHandle,
            opened.seq,
            opened.payload,
            BigInt(Date.now()) * 1_000_000n,
          );
          for (const e of evs) {
            if (this.inputEvents.length >= MAX_STREAM_INPUT_EVENTS) this.inputEvents.shift();
            this.inputEvents.push(e);
          }
          return;
        }
        // Strict monotonic sequence deduplication across route switches!
        if (opened.seq <= this.lastDeliveredRxSeq || opened.streamId !== 1) return;
        if (opened.kind === TDP2_RESET) {
          this.handleTransportDrop("reset");
          return;
        }
        if (this.remoteFin || (opened.kind !== TDP2_FIN && opened.kind !== TDP2_DATA)) return;
        if (opened.seq > this.lastDeliveredRxSeq + 1n) {
          if (opened.seq > this.lastDeliveredRxSeq + 256n) {
            this.handleTransportDrop("sequence_gap");
            return;
          }
          const queue = (this.outOfOrder ??= new Map());
          if (!queue.has(opened.seq)) queue.set(opened.seq, opened);
          return;
        }
        let current: { kind: number; seq: bigint; payload: Uint8Array } | undefined = opened;
        while (current && !this.closed && !this.remoteFin) {
          this.lastDeliveredRxSeq = current.seq;
          if (current.kind === TDP2_FIN) {
            const received = this.appBytesRx - this.firstRxBytes;
            if (this.firstRxAt && received > 0) {
              const elapsed = performance.now() - this.firstRxAt;
              if (elapsed > 0) this.receiveRate = Math.floor((received * 8000) / elapsed);
            }
            this.remoteFin = true;
            this.pushIncoming(null);
          } else {
            this.appBytesRx += current.payload.length;
            if (!this.firstRxAt) {
              this.firstRxAt = performance.now();
              this.firstRxBytes = this.appBytesRx;
            }
            this.pushIncoming(current.payload);
          }
          current = this.outOfOrder?.get(this.lastDeliveredRxSeq + 1n);
          if (current) this.outOfOrder!.delete(current.seq);
        }
      },
      (reason) => {
        if (this.closed || this.switching || leg !== this.leg) return;
        if (this.remoteFin && this.localFin) {
          void this.close();
          return;
        }
        this.handleTransportDrop(reason);
      },
    );
  }

  private pushIncoming(item: Uint8Array | null): void {
    const waiter = this.readWaiters.shift();
    if (waiter) {
      waiter.resolve(item);
      return;
    }
    if (this.incomingQueue.length >= MAX_STREAM_INCOMING_QUEUE) {
      if (item !== null) {
        this.handleTransportDrop("incoming_queue_overflow");
      }
      return;
    }
    this.incomingQueue.push(item);
  }

  private handleTransportDrop(reason: string): OpenErrorCode {
    if (this.closed) {
      return this.terminalError?.code ?? "cancelled";
    }
    const st = this.lib.streamOp(this.streamHandle, { op: "on_transport_error", reason });
    const phase = String(st.phase ?? "delivery_unknown") as OpenErrorCode;
    this.terminalError = new TandemError(phase, `Stream interrupted: ${reason}`);
    this.finishClose(phase);
    return phase;
  }

  /** Exposed for deterministic fault injection in acceptance tests (TN05). */
  simulateTransportDrop(reason = "connection_reset"): OpenErrorCode {
    return this.handleTransportDrop(reason);
  }

  private records?: ReturnType<TandemNativeLibrary['recordDecoder']>;
  private unread?: Uint8Array;
  private serviceTx = 0;

  async writeServiceFrame(type: number, payload: Uint8Array, lane: 'interactive' | 'bulk' | 'control' = 'interactive') {
    const record = this.lib.encodeRecord('service', payload, type, this.serviceTx);
    this.serviceTx = (this.serviceTx + 1) & 65535;
    await this.write(record, lane);
    return record.length;
  }

  async readServiceFrame() {
    const records = this.records ??= this.lib.recordDecoder('service');
    for (;;) {
      const input = this.unread ?? await this.read();
      if (input === null) { records.finish(); return null; }
      this.unread = undefined;
      if (!input.length) continue;
      const record = records.next(input);
      if (!record) continue;
      if (record.consumed < input.length) this.unread = input.subarray(record.consumed);
      return record;
    }
  }

  async read(): Promise<Uint8Array | null> {
    if (this.incomingQueue.length > 0) {
      return this.incomingQueue.shift()!;
    }
    if (this.remoteFin) return null;
    if (this.terminalError) throw this.terminalError;
    if (this.closed) return null;
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      this.readWaiters.push({ resolve, reject });
    });
  }

  async write(data: Uint8Array, lane: "control" | "interactive" | "media" | "bulk" = "interactive"): Promise<void> {
    if (this.closed) {
      throw this.terminalError ?? new TandemError("cancelled", "Stream is closed");
    }
    if (this.localFin) {
      throw new TandemError("invalid_arg", "Write half already shut down");
    }
    if (this.switching) throw new TandemError("would_block", "Stream is moving");
    if (!data.length) return;
    const laneId = LANE_MAP[lane];
    const seq = this.txSeq;
    const rc = this.lib.streamEnqueueLane(this.streamHandle, laneId, seq, data);
    if (rc === TANDEM_STATUS.ERR_WOULD_BLOCK) {
      throw new TandemError("would_block", `Lane '${lane}' send budget full (backpressure)`);
    }
    this.txSeq += 1n;

    // Drain priority-ordered packets from Blood multi-lane scheduler
    let sizeHint = data.byteLength;
    while (true) {
      const pkt = this.lib.streamDequeueLane(this.streamHandle, sizeHint);
      sizeHint = 0;
      if (!pkt) break;
      // Split large payloads cleanly within TDP2 TCP_BODY limit
      const maxChunk = 60_000;
      for (let off = 0; off < pkt.data.byteLength; off += maxChunk) {
        const slice = pkt.data.subarray(off, Math.min(pkt.data.byteLength, off + maxChunk));
        const wireSeq = off === 0 ? pkt.seq : this.txSeq++;
        const wire = this.lib.sealFrame(this.txKey, TDP2_DATA, 1, wireSeq, slice);
        this.lib.streamOp(this.streamHandle, { op: "mark_business_write", byteCount: slice.byteLength });
        this.appBytesTx += slice.byteLength;
        this.wireBytesTx += wire.byteLength;
        this.leg.send(wire);
      }
    }
  }

  async shutdownWrite(): Promise<void> {
    if (this.closed || this.localFin) return;
    if (this.switching) throw new TandemError("would_block", "Stream is moving");
    this.localFin = true;
    const wire = this.lib.sealFrame(this.txKey, TDP2_FIN, 1, this.txSeq++, new Uint8Array(0));
    this.wireBytesTx += wire.byteLength;
    this.leg.send(wire);
  }

  continuation() {
    if (this.closed || this.mediaUsed || this.outOfOrder?.size) return;
    return { tx: String(this.txSeq - 1n), rx: String(this.lastDeliveredRxSeq) };
  }

  async switchRoute(newPath: RoutePath): Promise<boolean> {
    if (!this.continuation() || this.switching || !this.rebindFn) return false;
    this.switching = true;
    const ac = (this.switchingController = new AbortController());
    try {
      const next = await this.rebindFn(newPath, ac.signal);
      if (this.closed) {
        next.leg.close();
        return false;
      }
      this.attachNewLeg(next.leg, newPath, next.route);
      return true;
    } catch (error) {
      if (!this.closed) this.handleTransportDrop("unconfirmed_rebind");
      throw this.terminalError ?? error;
    } finally {
      this.switchingController = undefined;
      this.switching = false;
    }
  }

  async sendMediaFrame(frame: Uint8Array, seq: number): Promise<void> {
    if (this.closed) throw new TandemError("cancelled", "Stream is closed");
    if (this.switching) throw new TandemError("would_block", "Stream is moving");
    this.mediaUsed = true;
    const { dataShards, parityShards } = this.lib.mediaShardCounts(this.mediaHandle, frame.byteLength);
    for (let i = 0; i < dataShards + parityShards; i++) {
      const shard = this.lib.mediaEncodeShard(this.mediaHandle, frame, i);
      const wire = this.lib.sealFrame(this.txKey, TDP2_MEDIA, 0, BigInt(seq), shard);
      this.wireBytesTx += wire.byteLength;
      this.leg.send(wire);
    }
  }

  pollMediaFrames(): Uint8Array[] {
    return this.mediaFrames.splice(0, this.mediaFrames.length);
  }

  async sendInput(rawEvent: Uint8Array): Promise<void> {
    if (this.closed) throw new TandemError("cancelled", "Stream is closed");
    if (this.switching) throw new TandemError("would_block", "Stream is moving");
    this.mediaUsed = true;
    const prep = this.lib.mediaPrepareInput(this.mediaHandle, rawEvent);
    const wire = this.lib.sealFrame(this.txKey, TDP2_INPUT, 0, prep.seq, prep.payload);
    this.wireBytesTx += wire.byteLength;
    this.leg.send(wire);
  }

  pollInputEvents(): Uint8Array[] {
    return this.inputEvents.splice(0, this.inputEvents.length);
  }

  async cancel(reason = "cancelled"): Promise<void> {
    if (this.closed) return;
    try {
      const wire = this.lib.sealFrame(this.txKey, TDP2_RESET, 1, this.txSeq++, te.encode(reason));
      this.leg.send(wire);
    } catch {
      // ignore
    }
    this.lib.streamOp(this.streamHandle, { op: "on_reject", code: "cancelled" });
    this.terminalError = new TandemError("cancelled", reason);
    this.incomingQueue.length = 0;
    this.remoteFin = false;
    this.unread = undefined;
    this.inputEvents.length = 0;
    this.mediaFrames.length = 0;
    this.finishClose("cancelled");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.lib.streamOp(this.streamHandle, { op: "close_clean" });
    this.finishClose("closed");
  }

  private finishClose(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.outOfOrder?.clear();
    this.switchingController?.abort();
    this.leg.close();
    this.onObserve({
      kind: "closed",
      streamId: this.streamId,
      routeRef: this.route.routeRef,
      relayCount: this.route.relayCount,
      goodputBps: this.receiveRate,
      service: this.route.offerKey.service,
      nodeAlias: this.peer.instanceId,
      path: this.route.path,
      reason,
      appBytesTx: this.appBytesTx,
      appBytesRx: this.appBytesRx,
      wireBytesTx: this.wireBytesTx,
      wireBytesRx: this.wireBytesRx,
    });
    while (this.readWaiters.length > 0) {
      const w = this.readWaiters.shift()!;
      if (this.terminalError) w.reject(this.terminalError);
      else w.resolve(null);
    }
    this.lib.streamClose(this.streamHandle);
    this.lib.mediaClose(this.mediaHandle);
    try {
      this.onClosed?.();
    } catch {
      // ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Published Lease + Embedded TandemNetwork (T1–T6)
// ---------------------------------------------------------------------------

interface DirectListenerEntry {
  path: "local" | "lan" | "ipv6";
  host: string;
  address: string;
  listener: TCPSocketListener<TcpLegCtx>;
}

interface PublishedService {
  offer: Offer;
  handler: StreamHandler;
  withdrawn: boolean;
  ttlMs: number;
  autoRenew: boolean;
  renewTimer?: ReturnType<typeof setTimeout>;
  updateEndpoints: (endpoints: OfferEndpoint[]) => Promise<void>;
  stopRenew: () => void;
}

export class TandemNetwork {
  private readonly transit: Transit;
  private readonly adaptive: Adaptive;
  private readonly relaySets = new Map<string, RelaySet>();
  private negotiated = false;
  private mayServe = true;
  private policyWrites: Promise<void> = Promise.resolve();
  private readonly pendingOpens = new Set<AbortController>();
  get capabilities() {
    return this.lib.capabilities;
  }
  private readonly lib: TandemNativeLibrary;
  private readonly appId: string;
  private readonly profile: NetworkProfile;
  private readonly keyStore: KeyStore;
  private readonly policy: Required<
    Pick<
      NetworkPolicy,
      | "allowLocal"
      | "allowLan"
      | "allowIpv6"
      | "allowUdp"
      | "allowRelay"
      | "allowOfflineDirect"
      | "offlineGrantTtlMs"
      | "maxParallelProbes"
      | "connectTimeoutMs"
      | "serveRelay"
      | "suspended"
      | "routingMode"
      | "relayMaxFlows"
      | "relayByteLimit"
      | "relayEgressBytesPerSecond"
    >
  > &
    Pick<NetworkPolicy, "authorizeOpen">;

  private readonly netHandle: bigint;
  private readonly devicePkHex: string;
  private readonly deviceSkHex: string;

  private accountId = "";
  private networkId = "";
  private membershipEpoch = 0;
  private membershipExpiresAt = 0;
  private offlineExpiresAt = 0;
  private appGrant = "";
  private selfRevoked = false;
  private onlineVerifiedSinceBoot = true;
  private lastMonotonicWallMs = Date.now();
  private coordinatorOfflineForTest = false;

  private readonly directListeners = new Map<string, DirectListenerEntry>();
  private localListenAddr = "";
  private lastDirectSignature = "";
  private membershipExpiryTimer?: ReturnType<typeof setTimeout>;
  private interfaceWatchTimer?: ReturnType<typeof setInterval>;

  private eventWs?: WebSocket;
  private connectedAuthKey = "";

  private readonly published = new Map<string, PublishedService>();
  private readonly activeStreams = new Map<string, TandemStream>();
  private readonly revokedDevices = new Set<string>();
  private readonly seenOpenIds = new Map<string, number>();
  private readonly cachedOffersByService = new Map<string, Offer[]>();
  private leaseDelta = false;
  private readonly leaseIndex = new Map<string, { service: string; index: number; cursor: number }>();
  private readonly pendingRenewals = new Map<string, { until: number; cursor: number }>();
  private readonly serviceCursors = new Map<string, number>();
  private readonly snapshotCursors = new Map<string, number>();
  private readonly watchSubscribers = new Set<{
    service: string;
    major: number;
    push: (ev: WatchEvent) => void;
    close: () => void;
  }>();
  private closed = false;

  private constructor(params: {
    lib: TandemNativeLibrary;
    appId: string;
    profile: NetworkProfile;
    keyStore: KeyStore;
    policy: NetworkPolicy;
    devicePkHex: string;
    deviceSkHex: string;
  }) {
    this.lib = params.lib;
    this.appId = params.appId;
    this.profile = params.profile;
    this.keyStore = params.keyStore;
    this.devicePkHex = params.devicePkHex;
    this.deviceSkHex = params.deviceSkHex;
    this.policy = {
      allowLocal: params.policy.allowLocal ?? true,
      allowLan: params.policy.allowLan ?? true,
      allowIpv6: params.policy.allowIpv6 ?? true,
      allowUdp: params.policy.allowUdp ?? true,
      allowRelay: params.policy.allowRelay ?? true,
      serveRelay: params.policy.serveRelay ?? true,
      suspended: params.policy.suspended ?? false,
      routingMode: params.policy.routingMode ?? "observe",
      relayMaxFlows: params.policy.relayMaxFlows ?? 32,
      relayByteLimit: params.policy.relayByteLimit ?? 1073741824,
      relayEgressBytesPerSecond: params.policy.relayEgressBytesPerSecond ?? 134217728,
      allowOfflineDirect: params.policy.allowOfflineDirect ?? true,
      offlineGrantTtlMs: params.policy.offlineGrantTtlMs ?? 300_000,
      maxParallelProbes: params.policy.maxParallelProbes ?? 2,
      connectTimeoutMs: params.policy.connectTimeoutMs ?? 5_000,
      authorizeOpen: params.policy.authorizeOpen,
    };
    this.netHandle = this.lib.networkOpen({
      appId: this.appId,
      issuerId: this.profile.issuerId,
      deviceId: this.devicePkHex,
      instanceId: this.profile.instanceId,
      allowLocal: this.policy.allowLocal,
      allowLan: this.policy.allowLan,
      allowIpv6: this.policy.allowIpv6,
      allowUdp: this.policy.allowUdp,
      allowRelay: this.policy.allowRelay,
      allowOfflineDirect: this.policy.allowOfflineDirect,
    });
    this.adaptive = new Adaptive((req) => this.lib.networkOp(this.netHandle, req), params.profile.monotonicNow);
    this.transit = new Transit({
      lib: this.lib,
      handle: this.netHandle,
      self: () => this.self,
      available: () => this.relayStatus().available,
      sign: (m) => this.signAuthMessage(m),
      revoked: (id) => this.revokedDevices.has(id),
      limit: () => this.policy.relayMaxFlows,
      timeout: () => this.policy.connectTimeoutMs,
      byteLimit: () => this.policy.relayByteLimit,
      egressLimit: () => this.policy.relayEgressBytesPerSecond,
      invite: (ticket, adjacency) => {
        if (this.eventWs?.readyState !== WebSocket.OPEN || !this.negotiated) return false;
        try {
          this.eventWs.send(JSON.stringify({ type: "reserve", ticket, adjacency }));
          return true;
        } catch {
          return false;
        }
      },
      ingress: async (hop, signal) => {
        if (!this.announcement().allowed || signal.aborted || this.revokedDevices.has(hop.deviceId))
          throw new TandemError("denied", "Relay ingress unavailable");
        const match = await this.postDir({ op: "open_link", ...this.self, appGrant: this.appGrant,
          targetDeviceId: hop.deviceId, targetInstanceId: hop.instanceId }, signal);
        if (!match.ok) throw new TandemError("unavailable", "Relay ingress unavailable");
        return this.joinServiceLink(match, hop.deviceId, true, signal);
      },
      connect: async (ep, signal) => {
        const addr = parseEndpointHostPort(ep.address);
        if (
          !addr ||
          !(
            (ep.path === "lan" && this.policy.allowLan && classifyIpv4(addr.host) !== "excluded") ||
            (ep.path === "ipv6" && this.policy.allowIpv6 && classifyIpv6(addr.host) !== "excluded")
          )
        )
          throw new TandemError("denied", "Relay address blocked");
        return this.connectTcp(addr, signal);
      },
    });
  }

  private announcement(): Announcement {
    const allowed = this.policy.allowRelay && !this.policy.suspended && this.isAuthenticatedActive();
    return {
      generation: this.transit.generation,
      allowed,
      chain: !!(this.capabilities & 256n),
      multiplex: true,
      mixedIngress: true,
      lan: this.policy.allowLan,
      ipv6: this.policy.allowIpv6,
      endpoint:
        allowed && this.policy.serveRelay
          ? this.getDirectEndpoints().find((e) => e.path === "lan" || e.path === "ipv6")
          : undefined,
    };
  }

  relayStatus() {
    const { allowRelay, serveRelay, suspended, relayMaxFlows } = this.policy;
    const stats = this.transit.status;
    const reason =
      !allowRelay || !serveRelay || !this.mayServe
        ? "policy_denied"
        : suspended
          ? "suspended"
          : !this.isAuthenticatedActive()
            ? "unauthorized"
            : !this.negotiated
              ? "unsupported"
              : !this.announcement().endpoint
                ? "no_exit"
                : stats.activeFlows >= relayMaxFlows
                  ? "over_quota"
                  : "available";
    return { allowRelay, serveRelay, available: reason === "available", reason, ...stats };
  }

  private invalidateRoutes() {
    this.adaptive.clear();
    this.transit.invalidate();
    this.relaySets.clear();
    for (const ac of this.pendingOpens) ac.abort();
  }

  private commitPolicy(previous: string, persist: boolean) {
    const relay = this.announcement();
    const { allowRelay, serveRelay } = this.policy;
    const key = `tandem:relay:${this.appId}:${this.profile.issuerId}:${this.profile.instanceId}`;
    const ws = this.eventWs;
    const run = async () => {
      if (persist) await this.keyStore.set(key, te.encode(JSON.stringify({ allowRelay, serveRelay })));
      if (this.negotiated && this.isAuthenticatedActive() && ws === this.eventWs) {
        const res = await this.postDir({ op: "advertise", ...this.self, previous, relay });
        if (!res.ok) throw new TandemError("unavailable", "Relay announcement rejected");
      }
    };
    return (this.policyWrites = this.policyWrites.then(run, run));
  }

  static async open(
    appId: string,
    profile: NetworkProfile,
    keyStore: KeyStore,
    policy: NetworkPolicy = {},
  ): Promise<TandemNetwork> {
    if (!appId || !profile.directoryUrl || !profile.issuerId || !profile.instanceId) {
      throw new TandemError("invalid_arg", "appId, directoryUrl, issuerId, and instanceId are required");
    }
    if (
      profile.directListenPort !== undefined &&
      (!Number.isInteger(profile.directListenPort) || profile.directListenPort < 1 || profile.directListenPort > 65535)
    )
      throw new TandemError("invalid_arg", "Invalid service port");
    const lib = getNativeLibrary(profile.nativeLibPath);
    const prefKey = `tandem:relay:${appId}:${profile.issuerId}:${profile.instanceId}`;
    const saved = await keyStore.get(prefKey);
    const prefs = saved ? JSON.parse(td.decode(saved)) : {};
    if (
      !prefs ||
      typeof prefs !== "object" ||
      (saved &&
        (typeof prefs.allowRelay !== "boolean" ||
          (prefs.serveRelay !== undefined && typeof prefs.serveRelay !== "boolean")))
    )
      throw new TandemError("denied", "Invalid relay preference");
    const explicit = policy.allowRelay !== undefined || policy.serveRelay !== undefined;
    policy = {
      ...policy,
      allowRelay: policy.allowRelay ?? prefs.allowRelay ?? true,
      serveRelay: policy.serveRelay ?? prefs.serveRelay ?? true,
    };
    if (explicit)
      await keyStore.set(
        prefKey,
        te.encode(JSON.stringify({ allowRelay: policy.allowRelay, serveRelay: policy.serveRelay })),
      );

    // Load or generate persistent device Ed25519 keypair from host KeyStore
    const seedKey = `tandem:device-seed:${profile.issuerId}:${profile.instanceId}`;
    let seedBytes = await keyStore.get(seedKey);
    let kp: Record<string, unknown>;
    if (seedBytes && seedBytes.byteLength === 32) {
      kp = lib.cryptoOp({ op: "keypair_from_seed", seedHex: bytesToHex(seedBytes) });
    } else {
      kp = lib.cryptoOp({ op: "keygen" });
      if (!kp.ok || typeof kp.seedHex !== "string") {
        throw new TandemError("internal", "Failed to generate device identity keypair");
      }
      seedBytes = hexToBytes(kp.seedHex);
      await keyStore.set(seedKey, seedBytes);
    }

    const net = new TandemNetwork({
      lib,
      appId,
      profile,
      keyStore,
      policy,
      devicePkHex: String(kp.pkHex),
      deviceSkHex: String(kp.skHex),
    });

    // Restore persisted session state if present in KeyStore
    const sessRaw = await keyStore.get(`tandem:session:${appId}:${profile.issuerId}:${profile.instanceId}`);
    if (sessRaw) {
      try {
        const s = JSON.parse(td.decode(sessRaw)) as {
          accountId?: string;
          networkId?: string;
          membershipEpoch?: number;
          membershipExpiresAt?: number;
          offlineExpiresAt?: number;
          appGrant?: string;
        };
        net.accountId = s.accountId ?? "";
        net.networkId = s.networkId ?? "";
        net.membershipEpoch = s.membershipEpoch ?? 0;
        net.membershipExpiresAt = s.membershipExpiresAt ?? 0;
        net.offlineExpiresAt = s.offlineExpiresAt ?? 0;
        net.appGrant = s.appGrant ?? "";
      } catch {
        // ignore corrupted cache
      }
    }

    await net.startListeners();
    return net;
  }

  get self(): Principal {
    return {
      issuerId: this.profile.issuerId,
      accountId: this.accountId,
      networkId: this.networkId,
      appId: this.appId,
      deviceId: this.devicePkHex,
      instanceId: this.profile.instanceId,
    };
  }

  get currentAppGrant(): string {
    return this.appGrant;
  }

  /** Sign an arbitrary Tandem authentication canonical string using this device's Ed25519 key (never exposes private key). */
  signAuthMessage(message: string): string {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    const sigOut = this.lib.cryptoOp({ op: "sign", skHex: this.deviceSkHex, message });
    if (!sigOut.ok || typeof sigOut.sigHex !== "string") {
      throw new TandemError("internal", "Failed to sign auth payload");
    }
    return sigOut.sigHex;
  }

  private makeNonce(): string {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    return bytesToHex(buf);
  }

  private buildWsAuthFrame(
    role: "events" | "host" | "dial" | "accept",
    extra: { sessionId?: string; targetDeviceId?: string; targetInstanceId?: string } = {},
  ): string {
    const timestamp = Date.now();
    const nonce = this.makeNonce();
    const sessionId = extra.sessionId ?? "";
    const targetDeviceId = extra.targetDeviceId ?? "";
    const targetInstanceId = extra.targetInstanceId ?? "";
    const canonical = `Tandem/ws-auth/v1|${role}|${this.profile.issuerId}|${this.accountId}|${this.networkId}|${this.appId}|${this.devicePkHex}|${this.profile.instanceId}|${sessionId}|${targetDeviceId}|${targetInstanceId}|${timestamp}|${nonce}`;
    const sigHex = this.signAuthMessage(canonical);
    return JSON.stringify({
      type: "auth",
      v: 1,
      role,
      issuerId: this.profile.issuerId,
      accountId: this.accountId,
      networkId: this.networkId,
      appId: this.appId,
      deviceId: this.devicePkHex,
      instanceId: this.profile.instanceId,
      appGrant: this.appGrant,
      sessionId,
      targetDeviceId,
      targetInstanceId,
      timestamp,
      nonce,
      sigHex,
    });
  }

  private get eventsUrl(): string {
    const u = new URL(this.profile.directoryUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/v1/events";
    return u.toString();
  }

  setCoordinatorOfflineForTest(offline: boolean): void {
    this.coordinatorOfflineForTest = offline;
  }

  getDirectEndpoints(): OfferEndpoint[] {
    const eps: OfferEndpoint[] = [];
    for (const entry of this.directListeners.values()) {
      eps.push({ path: entry.path, address: entry.address });
    }
    return eps;
  }

  private buildCurrentOfferEndpoints(): OfferEndpoint[] {
    const eps = this.getDirectEndpoints();
    if (this.policy.allowRelay) {
      eps.push({ path: "relay", address: this.profile.directoryUrl });
    }
    return eps;
  }

  private isAuthenticatedActive(): boolean {
    if (this.closed || this.selfRevoked) return false;
    if (!this.accountId || !this.networkId || !this.appGrant) return false;
    if (this.membershipExpiresAt > 0 && Date.now() >= this.membershipExpiresAt) return false;
    return true;
  }

  async notifyNetworkChanged(): Promise<void> {
    if (this.closed) return;
    const previous = this.transit.generation;
    this.invalidateRoutes();
    this.lib.networkOp(this.netHandle, { op: "network_changed" });
    if (!this.isAuthenticatedActive()) return;
    const changed = this.syncDirectListeners();
    await this.commitPolicy(previous, false);
    if (changed) {
      await this.refreshPublishedEndpoints();
    }
  }

  async setAllowRelay(allowed: boolean): Promise<void> {
    await this.updatePolicy({ allowRelay: allowed });
  }

  async updatePolicy(patch: Partial<NetworkPolicy>): Promise<void> {
    if (this.closed) return;
    const prevRelay = this.policy.allowRelay;
    const previous = this.transit.generation;
    const changed = (
      ["allowRelay", "serveRelay", "suspended", "allowLan", "allowIpv6", "allowLocal", "allowUdp"] as const
    ).some((k) => patch[k] !== undefined && patch[k] !== this.policy[k]);
    if (patch.serveRelay !== undefined) this.policy.serveRelay = patch.serveRelay;
    if (patch.suspended !== undefined) this.policy.suspended = patch.suspended;
    if (patch.routingMode !== undefined) this.policy.routingMode = patch.routingMode;
    if (patch.relayMaxFlows !== undefined) this.policy.relayMaxFlows = patch.relayMaxFlows;
    if (patch.relayByteLimit !== undefined) this.policy.relayByteLimit = patch.relayByteLimit;
    if (patch.relayEgressBytesPerSecond !== undefined)
      this.policy.relayEgressBytesPerSecond = patch.relayEgressBytesPerSecond;
    if (patch.allowLocal !== undefined) this.policy.allowLocal = patch.allowLocal;
    if (patch.allowLan !== undefined) this.policy.allowLan = patch.allowLan;
    if (patch.allowIpv6 !== undefined) this.policy.allowIpv6 = patch.allowIpv6;
    if (patch.allowUdp !== undefined) this.policy.allowUdp = patch.allowUdp;
    if (patch.allowRelay !== undefined) this.policy.allowRelay = patch.allowRelay;
    if (patch.allowOfflineDirect !== undefined) this.policy.allowOfflineDirect = patch.allowOfflineDirect;
    if (patch.offlineGrantTtlMs !== undefined) this.policy.offlineGrantTtlMs = patch.offlineGrantTtlMs;
    if (patch.maxParallelProbes !== undefined) this.policy.maxParallelProbes = patch.maxParallelProbes;
    if (patch.connectTimeoutMs !== undefined) this.policy.connectTimeoutMs = patch.connectTimeoutMs;
    if (patch.authorizeOpen !== undefined) this.policy.authorizeOpen = patch.authorizeOpen;

    if (changed) this.invalidateRoutes();
    const directChanged = this.isAuthenticatedActive() && this.syncDirectListeners();
    if ((!this.policy.allowRelay && prevRelay) || this.policy.suspended) {
      for (const s of this.activeStreams.values()) {
        if (s.route.path === "relay") {
          s.cancel("relay_disabled").catch(() => {});
        }
      }
    }
    if (changed) await this.commitPolicy(previous, patch.allowRelay !== undefined || patch.serveRelay !== undefined);
    if (directChanged || prevRelay !== this.policy.allowRelay) {
      await this.refreshPublishedEndpoints();
    }
  }

  private async refreshPublishedEndpoints(): Promise<void> {
    if (!this.isAuthenticatedActive() || this.published.size === 0) return;
    const endpoints = this.buildCurrentOfferEndpoints();
    const updates: Promise<void>[] = [];
    for (const entry of [...this.published.values()]) {
      if (entry.withdrawn) continue;
      updates.push(entry.updateEndpoints(endpoints).catch(() => {}));
    }
    if (updates.length > 0) {
      await Promise.all(updates);
    }
  }

  private async persistSession(): Promise<void> {
    const key = `tandem:session:${this.appId}:${this.profile.issuerId}:${this.profile.instanceId}`;
    if (!this.accountId || !this.appGrant) {
      await this.keyStore.delete(key);
      return;
    }
    const payload = te.encode(
      JSON.stringify({
        accountId: this.accountId,
        networkId: this.networkId,
        membershipEpoch: this.membershipEpoch,
        membershipExpiresAt: this.membershipExpiresAt,
        offlineExpiresAt: this.offlineExpiresAt,
        appGrant: this.appGrant,
      }),
    );
    await this.keyStore.set(key, payload);
  }

  private async startListeners(): Promise<void> {
    // NEVER open TCP listeners or realtime sockets for unauthenticated/signed-out clients!
    if (this.isAuthenticatedActive()) {
      await this.ensureAuthenticatedSessionResources();
    }
  }

  private desiredDirectBinds(): Array<{ path: "local" | "lan" | "ipv6"; host: string }> {
    if (!this.isAuthenticatedActive() || this.profile.enableDirectListen === false) {
      return [];
    }
    const targets: Array<{ path: "local" | "lan" | "ipv6"; host: string }> = [];
    const seen = new Set<string>();
    const pushTarget = (path: "local" | "lan" | "ipv6", host: string) => {
      const k = `${path}|${host}`;
      if (seen.has(k)) return;
      seen.add(k);
      targets.push({ path, host });
    };

    const explicit = this.profile.directListenHost?.trim();
    if (explicit) {
      if (isUnspecifiedAddress(explicit)) {
        if (this.policy.allowLocal) pushTarget("local", "127.0.0.1");
        if (this.policy.allowLan || this.policy.allowIpv6) {
          const { lanIpv4, directIpv6 } = selectDirectBindCandidates(
            this.profile.networkInterfacesProvider ? this.profile.networkInterfacesProvider() : networkInterfaces(),
          );
          if (this.policy.allowLan) {
            for (const ip of lanIpv4) pushTarget("lan", ip);
          }
          if (this.policy.allowIpv6) {
            for (const ip6 of directIpv6) pushTarget("ipv6", ip6);
          }
        }
      } else if (isLoopbackAddress(explicit)) {
        // Explicit loopback ONLY binds as `local`, NEVER advertised as `lan`!
        if (this.policy.allowLocal) pushTarget("local", explicit);
      } else if (explicit.includes(":")) {
        if (this.policy.allowLocal) pushTarget("local", "127.0.0.1");
        if (this.policy.allowIpv6) pushTarget("ipv6", normalizeHost(explicit));
      } else {
        if (this.policy.allowLocal) pushTarget("local", "127.0.0.1");
        if (this.policy.allowLan) pushTarget("lan", explicit);
      }
      return targets;
    }

    if (this.policy.allowLocal) {
      pushTarget("local", "127.0.0.1");
    }
    if (this.policy.allowLan || this.policy.allowIpv6) {
      const { lanIpv4, directIpv6 } = selectDirectBindCandidates(
        this.profile.networkInterfacesProvider ? this.profile.networkInterfacesProvider() : networkInterfaces(),
      );
      if (this.policy.allowLan) {
        for (const ip of lanIpv4) pushTarget("lan", ip);
      }
      if (this.policy.allowIpv6) {
        for (const ip6 of directIpv6) pushTarget("ipv6", ip6);
      }
    }
    return targets;
  }

  private syncDirectListeners(): boolean {
    const desired = this.desiredDirectBinds();
    const desiredKeys = new Set(desired.map((d) => `${d.path}|${d.host}`));

    // Stop stale/removed interface listeners immediately
    for (const [k, entry] of [...this.directListeners.entries()]) {
      if (!desiredKeys.has(k)) {
        this.directListeners.delete(k);
        try { entry.listener.stop(true); } catch {}
      }
    }

    // Open listeners on any newly available interfaces (ordinary app TCP sockets only — ZERO VPN/TUN!)
    for (const target of desired) {
      const k = `${target.path}|${target.host}`;
      if (this.directListeners.has(k)) continue;
      try {
        const pathKind = target.path;
        const listener = Bun.listen<TcpLegCtx>({
          hostname: target.host,
          port: target.path === "local" ? 0 : (this.profile.directListenPort ?? 0),
          socket: {
            open: (sock) => {
              const leg = new TcpFramedLeg(this.lib);
              leg.attach(sock);
              sock.data = { leg };
              this.handleIncomingLeg(leg, pathKind);
            },
            data: (sock, data) => {
              sock.data.leg.feed(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            },
            drain: (sock) => sock.data.leg.drain(),
            close: (sock) => {
              sock.data.leg.handleClosed("tcp_closed");
            },
            error: (sock) => {
              sock.data.leg.handleClosed("tcp_error");
            },
          },
        });
        const address = formatEndpointHostPort(target.host, listener.port);
        this.directListeners.set(k, { path: target.path, host: target.host, address, listener });
      } catch {
        // Interface may be transient/unavailable during network transition; skip cleanly without crashing
      }
    }

    const localEntry = [...this.directListeners.values()].find((e) => e.path === "local");
    this.localListenAddr = localEntry?.address ?? "";

    const nextSig = [...this.directListeners.values()]
      .map((e) => `${e.path}=${e.address}`)
      .sort()
      .join(";");
    const changed = nextSig !== this.lastDirectSignature;
    this.lastDirectSignature = nextSig;
    return changed;
  }

  private stopDirectListeners(): void {
    for (const entry of this.directListeners.values()) {
      try { entry.listener.stop(true); } catch {}
    }
    this.directListeners.clear();
    this.localListenAddr = "";
    this.lastDirectSignature = "";
  }

  private stopTimers(): void {
    if (this.membershipExpiryTimer) {
      clearTimeout(this.membershipExpiryTimer);
      this.membershipExpiryTimer = undefined;
    }
    if (this.interfaceWatchTimer) {
      clearInterval(this.interfaceWatchTimer);
      this.interfaceWatchTimer = undefined;
    }
  }

  private stopAllLeaseRenewTimers(): void {
    for (const entry of this.published.values()) {
      entry.stopRenew();
    }
  }

  private scheduleMembershipExpiryTimer(): void {
    if (this.membershipExpiryTimer) {
      clearTimeout(this.membershipExpiryTimer);
      this.membershipExpiryTimer = undefined;
    }
    if (!this.isAuthenticatedActive() || this.membershipExpiresAt <= 0) return;
    const remaining = this.membershipExpiresAt - Date.now();
    if (remaining <= 0) {
      this.handleMembershipExpired();
      return;
    }
    const delay = Math.min(remaining, 2_147_483_647);
    this.membershipExpiryTimer = setTimeout(() => {
      this.membershipExpiryTimer = undefined;
      if (this.closed) return;
      if (this.membershipExpiresAt > 0 && Date.now() >= this.membershipExpiresAt) {
        this.handleMembershipExpired();
      } else {
        this.scheduleMembershipExpiryTimer();
      }
    }, delay);
    this.membershipExpiryTimer.unref?.();
  }

  private startInterfaceWatcher(): void {
    if (this.interfaceWatchTimer) return;
    const intervalMs = this.profile.interfaceWatchIntervalMs ?? 5_000;
    if (intervalMs <= 0 || this.profile.enableDirectListen === false) return;
    this.interfaceWatchTimer = setInterval(() => {
      if (!this.isAuthenticatedActive()) return;
      const desired = this.desiredDirectBinds();
      const desiredKeys = new Set(desired.map((d) => `${d.path}|${d.host}`));
      let differs = desiredKeys.size !== this.directListeners.size;
      if (!differs) {
        for (const k of desiredKeys) {
          if (!this.directListeners.has(k)) {
            differs = true;
            break;
          }
        }
      }
      if (differs) {
        this.notifyNetworkChanged().catch(() => {});
      }
    }, intervalMs);
    this.interfaceWatchTimer.unref?.();
  }

  private async ensureAuthenticatedSessionResources(): Promise<void> {
    if (!this.isAuthenticatedActive()) return;
    this.syncDirectListeners();
    this.scheduleMembershipExpiryTimer();
    this.startInterfaceWatcher();
    await this.ensureAuthenticatedRealtimeConnections();
  }

  private handleMembershipExpired(): void {
    this.stopTimers();
    this.stopAllLeaseRenewTimers();
    this.stopDirectListeners();
    this.closeRealtimeConnections();
    for (const s of this.activeStreams.values()) {
      s.cancel("expired").catch(() => {});
    }
    this.activeStreams.clear();
    this.appGrant = "";
    this.persistSession().catch(() => {});
  }

  private closeRealtimeConnections(): void {
    this.negotiated = false;
    this.leaseDelta = false;
    this.invalidateRoutes();
    this.connectedAuthKey = "";
    const ews = this.eventWs;
    this.eventWs = undefined;
    if (ews) {
      try {
        ews.close();
      } catch {}
    }
  }

  private async ensureAuthenticatedRealtimeConnections(): Promise<void> {
    if (this.closed || !this.accountId || !this.networkId || !this.appGrant) return;
    const authKey = `${this.accountId}|${this.networkId}|${this.appId}|${this.appGrant}`;
    const eventsAlive =
      this.eventWs !== undefined &&
      (this.eventWs.readyState === WebSocket.OPEN || this.eventWs.readyState === WebSocket.CONNECTING);
    if (this.connectedAuthKey === authKey && eventsAlive) {
      return;
    }
    this.closeRealtimeConnections();
    this.connectedAuthKey = authKey;
    await this.connectEventStream();
  }

  private handleSelfRevokedLocal(): void {
    if (this.selfRevoked) return;
    this.selfRevoked = true;
    for (const sub of this.watchSubscribers) {
      sub.push({
        type: "stale",
        reason: "revoked",
        lastCursor: this.serviceCursors.get(`${sub.service}:${sub.major}`) ?? 0,
      });
    }
    this.cachedOffersByService.clear();
    this.leaseIndex.clear();
    this.pendingRenewals.clear();
    this.serviceCursors.clear();
    this.snapshotCursors.clear();
    this.revokedDevices.add(this.devicePkHex);
    this.appGrant = "";
    this.stopTimers();
    this.stopAllLeaseRenewTimers();
    this.stopDirectListeners();
    this.closeRealtimeConnections();
    for (const s of this.activeStreams.values()) {
      s.cancel("revoked").catch(() => {});
    }
    this.activeStreams.clear();
    this.persistSession().catch(() => {});
  }

  private async connectEventStream(): Promise<void> {
    if (this.closed || !this.accountId || !this.networkId || !this.appGrant) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, Math.min(this.policy.connectTimeoutMs, 2_000));
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.eventsUrl);
      } catch {
        done();
        return;
      }
      this.eventWs = ws;
      ws.addEventListener("open", () => {
        if (this.closed || this.eventWs !== ws) {
          try {
            ws.close();
          } catch {}
          done();
          return;
        }
        try {
          ws.send(
            this.buildWsAuthFrame(
              "events",
              this.capabilities & 128n
                ? {
                    sessionId: `relaySet/1:${JSON.stringify({
                      ...this.announcement(),
                      leaseDelta: 1,
                      watches: [...new Set([...this.watchSubscribers].map((s) => s.service))].slice(0, 64),
                    })}`,
                  }
                : {},
            ),
          );
        } catch {
          done();
        }
      });
      ws.addEventListener("error", done, { once: true });
      ws.addEventListener(
        "close",
        (ev) => {
          if (this.eventWs !== ws) {
            done();
            return;
          }
          this.negotiated = false;
          this.leaseDelta = false;
          if (ev.code === 4003) {
            this.handleSelfRevokedLocal();
          }
          done();
        },
        { once: true },
      );
      ws.addEventListener("message", (ev) => {
        if (this.closed || this.eventWs !== ws || typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            relaySet?: number;
            leaseDelta?: number;
            ref?: string;
            cursor?: number;
            until?: number;
            service?: string;
            mayServe?: boolean;
            ticket?: Ticket;
            accountId?: string;
            revokedDeviceId?: string;
            membershipEpoch?: number;
          };
          if (msg.type === "attach" && msg.ticket && this.negotiated && this.announcement().allowed) {
            const t = msg.ticket,
              p = t.permit,
              last = p.path.length - 1;
            const pub = this.published.get(`${p.key.service}|${p.key.offerId}`);
            if (
              !pub ||
              pub.withdrawn ||
              pub.offer.generation !== p.generation ||
              pub.offer.revision !== p.revision ||
              canonicalOfferKey(p.key) !== canonicalOfferKey(pub.offer.key)
            )
              return;
            void this.transit
              .dial(t, last, last - 1)
              .then((leg) => {
                if (
                  this.eventWs !== ws ||
                  !this.announcement().allowed ||
                  p.path[last]?.generation !== this.transit.generation
                )
                  leg.close();
                else this.handleIncomingLeg(leg, "relay", p.path[0], t);
              })
              .catch(() => {});
            return;
          }
          if (msg.type === "incoming_link" && this.eventWs === ws && this.policy.allowRelay && !this.policy.suspended) {
            const link = msg as Record<string, unknown>;
            const epoch = this.adaptive.epoch;
            const peer = String(link.peerPkHex);
            if (!/^[0-9a-f]{64}$/.test(peer) || this.revokedDevices.has(peer)) return;
            void this.joinServiceLink(link, peer, false)
              .then((leg) => {
                if (
                  this.eventWs !== ws ||
                  epoch !== this.adaptive.epoch ||
                  !this.policy.allowRelay ||
                  this.revokedDevices.has(peer)
                )
                  leg.close();
                else this.handleIncomingLeg(leg, "relay", { deviceId: peer, instanceId: String(link.peerInstanceId) });
              })
              .catch(() => {});
            return;
          }
          if (msg.type === "auth_ok") {
            this.negotiated = msg.relaySet === 1 && !!(this.capabilities & 128n);
            this.leaseDelta = msg.leaseDelta === 1;
            this.mayServe = msg.mayServe !== false;
            done();
            return;
          }
          if (
            msg.type === "lease" &&
            this.leaseDelta &&
            typeof msg.ref === "string" &&
            Number.isSafeInteger(msg.until) &&
            Number.isSafeInteger(msg.cursor)
          ) {
            this.applyRenewal(msg.ref, msg.until!, msg.cursor!);
            return;
          }
          if (msg.type === "revoked" && msg.revokedDeviceId) {
            if (msg.accountId && msg.accountId !== this.accountId) return;
            this.revokedDevices.add(msg.revokedDeviceId);
            this.transit.invalidate(msg.revokedDeviceId);
            if (typeof msg.membershipEpoch === "number" && msg.membershipEpoch > this.membershipEpoch) {
              this.membershipEpoch = msg.membershipEpoch;
            }
            // Immediately drop revoked device's cached offers
            this.removeRevokedOffers(msg.revokedDeviceId);
            // Immediately interrupt all active streams involving the revoked device!
            for (const stream of this.activeStreams.values()) {
              if (stream.peer.deviceId === msg.revokedDeviceId || msg.revokedDeviceId === this.devicePkHex) {
                stream.cancel("revoked").catch(() => {});
              }
            }
            if (msg.revokedDeviceId === this.devicePkHex) {
              this.handleSelfRevokedLocal();
            }
            this.recordObserve({
              kind: "closed",
              streamId: "membership",
              service: "account",
              nodeAlias: msg.revokedDeviceId.slice(0, 12),
              reason: "revoked",
            });
          } else if (msg.type === "directory_changed") {
            const refreshed = new Set<string>();
            for (const sub of this.watchSubscribers) {
              if (msg.service && msg.service !== sub.service) continue;
              const id = `${sub.service}:${sub.major}`;
              if (refreshed.has(id)) continue;
              if (msg.cursor !== undefined && msg.cursor <= (this.snapshotCursors.get(id) ?? -1)) continue;
              refreshed.add(id);
              this.refreshOffers(sub.service, sub.major)
                .then((items) => {
                  if (this.closed || this.eventWs !== ws || this.cachedOffersByService.get(id) !== items) return;
                  const cursor = this.serviceCursors.get(id) ?? 0;
                  for (const listener of this.watchSubscribers) {
                    if (listener.service === sub.service && listener.major === sub.major) {
                      listener.push({ type: "snapshot", snapshotId: `snap-${cursor}`, items, cursor });
                    }
                  }
                })
                .catch(() => {});
            }
          }
        } catch {
          // ignore
        }
      });
    });
  }

  private async postDir(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.coordinatorOfflineForTest) {
      throw new TandemError("unavailable", "Coordinator is offline");
    }
    const bodyText = JSON.stringify(req);
    const timestamp = Date.now();
    const nonce = this.makeNonce();
    const bodyHash = new Bun.CryptoHasher("sha256").update(bodyText).digest("hex");
    const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${this.profile.issuerId}|${this.devicePkHex}|${timestamp}|${nonce}|${bodyHash}`;
    const sigHex = this.signAuthMessage(canonical);

    let resp: Response;
    try {
      resp = await fetch(`${this.profile.directoryUrl}/v1/directory/op`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tandem-auth-version": "1",
          "x-tandem-device-id": this.devicePkHex,
          "x-tandem-timestamp": String(timestamp),
          "x-tandem-nonce": nonce,
          "x-tandem-signature": sigHex,
        },
        body: bodyText,
        signal,
      });
    } catch (err) {
      throw new TandemError("unavailable", `Directory request failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    let out: Record<string, unknown> | null = null;
    try {
      out = (await resp.json()) as Record<string, unknown>;
    } catch {
      out = null;
    }
    if (!resp.ok) {
      if (out && typeof out.error === "string") {
        throw new TandemError(out.error as OpenErrorCode, `Directory HTTP ${resp.status}: ${String(out.reason ?? out.error)}`);
      }
      throw new TandemError(resp.status >= 500 ? "internal" : "denied", `Directory HTTP ${resp.status}`);
    }
    this.onlineVerifiedSinceBoot = true;
    this.lastMonotonicWallMs = Date.now();
    return out ?? { ok: false, error: "internal" };
  }

  private applyMembership(mem: Membership, appGrant: string): void {
    this.accountId = mem.principal.accountId;
    this.networkId = mem.principal.networkId;
    this.membershipEpoch = mem.membershipEpoch;
    this.membershipExpiresAt = mem.expiresAt;
    this.offlineExpiresAt = mem.offlineExpiresAt || Date.now() + this.policy.offlineGrantTtlMs;
    this.appGrant = appGrant;
    this.selfRevoked = false;
  }

  readonly account = {
    register: async (params: { requestId: string; accountId: string; displayName?: string }) => {
      const out = await this.postDir({
        op: "register",
        requestId: params.requestId,
        accountId: params.accountId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        displayName: params.displayName ?? this.profile.displayName ?? this.profile.instanceId,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `register failed: ${String(out.error)}`);
      }
      const membership = out.membership as Membership;
      const appGrant = String(out.app_grant ?? "");
      this.applyMembership(membership, appGrant);
      await this.persistSession();
      await this.ensureAuthenticatedSessionResources();
      return {
        membership,
        networkId: String(out.network_id ?? membership.principal.networkId),
        accountRecoveryKey: String(out.recovery_key ?? ""),
        appInstanceGrant: appGrant,
      };
    },

    signIn: async (params: { requestId: string; accountId: string; networkId: string; displayName?: string }) => {
      const out = await this.postDir({
        op: "sign_in",
        requestId: params.requestId,
        accountId: params.accountId,
        networkId: params.networkId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        displayName: params.displayName ?? this.profile.displayName ?? this.profile.instanceId,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `signIn failed: ${String(out.error)}`);
      }
      this.accountId = params.accountId;
      this.networkId = params.networkId;
      const state = String(out.state ?? "pending") as "active" | "pending" | "rejected" | "expired";
      if (state === "active" && out.membership) {
        this.applyMembership(out.membership as Membership, String(out.app_grant ?? ""));
        await this.persistSession();
        await this.ensureAuthenticatedSessionResources();
      }
      return {
        state,
        membership: state === "active" ? (out.membership as Membership) : undefined,
        joinRequest: state === "pending" || state === "expired" ? (out.join_request as JoinRequest) : undefined,
        decision: out.decision ? (out.decision as JoinDecision) : undefined,
        appInstanceGrant: typeof out.app_grant === "string" && out.app_grant ? out.app_grant : undefined,
      };
    },

    createLoginTicket: async (): Promise<LoginTicket> => {
      if (this.closed) {
        throw new TandemError("cancelled", "Network is closed");
      }
      if (!this.isAuthenticatedActive()) {
        throw new TandemError(
          this.selfRevoked ? "revoked" : "denied",
          "Must hold active membership before creating a login ticket",
        );
      }
      const out = await this.postDir({
        op: "create_login_ticket",
        accountId: this.accountId,
        networkId: this.networkId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        appGrant: this.appGrant,
      });
      if (!out.ok) {
        if (out.error === "revoked") {
          this.handleSelfRevokedLocal();
        }
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `createLoginTicket failed: ${String(out.error)}`);
      }
      const ticket = typeof out.ticket === "string" ? out.ticket : "";
      const expiresAt = Number(out.expiresAt ?? 0);
      if (!/^[0-9a-f]{64}$/.test(ticket) || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
        throw new TandemError("internal", "Directory returned invalid login ticket response");
      }
      return { ticket, expiresAt };
    },

    redeemLoginTicket: async (params: { ticket: string; requestId: string; displayName?: string }) => {
      if (this.closed) {
        throw new TandemError("cancelled", "Network is closed");
      }
      if (this.accountId && this.appGrant && !this.selfRevoked) {
        throw new TandemError("denied", "Already signed in; sign out before redeeming a login ticket");
      }
      if (!params || typeof params.ticket !== "string" || !/^[0-9a-f]{64}$/.test(params.ticket)) {
        throw new TandemError("invalid_arg", "Login ticket must be a 64-character lowercase hex string");
      }
      if (typeof params.requestId !== "string" || !params.requestId) {
        throw new TandemError("invalid_arg", "requestId is required");
      }
      const out = await this.postDir({
        op: "redeem_login_ticket",
        ticket: params.ticket,
        requestId: params.requestId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        displayName: params.displayName ?? this.profile.displayName ?? this.profile.instanceId,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `redeemLoginTicket failed: ${String(out.error)}`);
      }
      const accountId = typeof out.accountId === "string" ? out.accountId : "";
      const networkId = typeof out.networkId === "string" ? out.networkId : "";
      const state = String(out.state ?? "pending") as "active" | "pending" | "rejected" | "expired";
      if (!accountId || !networkId) {
        throw new TandemError("internal", "Directory returned missing accountId or networkId");
      }
      if (state === "active" || (typeof out.app_grant === "string" && out.app_grant.length > 0)) {
        throw new TandemError("denied", "Login ticket redemption must remain pending approval");
      }
      this.accountId = accountId;
      this.networkId = networkId;
      return {
        accountId,
        networkId,
        state,
        membership: undefined as Membership | undefined,
        joinRequest: state === "pending" || state === "expired" ? (out.join_request as JoinRequest) : undefined,
        decision: out.decision ? (out.decision as JoinDecision) : undefined,
        appInstanceGrant: undefined as string | undefined,
      };
    },

    listPending: async (): Promise<readonly JoinRequest[]> => {
      const out = await this.postDir({
        op: "list_pending",
        accountId: this.accountId,
        networkId: this.networkId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        appGrant: this.appGrant,
      });
      if (!out.ok) throw new TandemError((out.error as OpenErrorCode) ?? "denied", `listPending failed: ${String(out.error)}`);
      return (out.requests as JoinRequest[]) ?? [];
    },

    approve: async (params: { requestId: string; joinRequestId: string; expectedEpoch: number; allowedServices?: string[] }): Promise<JoinDecision> => {
      const out = await this.postDir({
        op: "approve",
        requestId: params.requestId,
        accountId: this.accountId,
        networkId: this.networkId,
        deviceId: this.devicePkHex,
        appId: this.appId,
        instanceId: this.profile.instanceId,
        appGrant: this.appGrant,
        joinRequestId: params.joinRequestId,
        expectedEpoch: params.expectedEpoch,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `approve failed: ${String(out.error)}`, {
          latestEpoch: out.latest_epoch,
        });
      }
      this.membershipEpoch = Number(out.latest_epoch ?? this.membershipEpoch);
      return out.decision as JoinDecision;
    },

    reject: async (params: { requestId: string; joinRequestId: string; expectedEpoch: number }): Promise<JoinDecision> => {
      const out = await this.postDir({
        op: "reject",
        requestId: params.requestId,
        accountId: this.accountId,
        networkId: this.networkId,
        deviceId: this.devicePkHex,
        appId: this.appId,
        instanceId: this.profile.instanceId,
        appGrant: this.appGrant,
        joinRequestId: params.joinRequestId,
        expectedEpoch: params.expectedEpoch,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `reject failed: ${String(out.error)}`, {
          latestEpoch: out.latest_epoch,
        });
      }
      this.membershipEpoch = Number(out.latest_epoch ?? this.membershipEpoch);
      return out.decision as JoinDecision;
    },

    claimDecision: async (joinRequestId: string) => {
      const out = await this.postDir({
        op: "claim_decision",
        accountId: this.accountId,
        joinRequestId,
        deviceId: this.devicePkHex,
        appId: this.appId,
        instanceId: this.profile.instanceId,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `claimDecision failed: ${String(out.error)}`);
      }
      const state = String(out.state ?? "pending") as "active" | "pending" | "rejected" | "expired";
      const decision = out.decision as JoinDecision | undefined;
      let appGrant = this.appGrant;
      if (state === "active" && decision?.sealedGrant) {
        const unsealed = this.lib.cryptoOp({
          op: "unseal",
          skHex: this.deviceSkHex,
          cipherHex: decision.sealedGrant,
        });
        if (!unsealed.ok || typeof unsealed.plaintext !== "string") {
          throw new TandemError("denied", "Failed to unseal JoinDecision.sealedGrant");
        }
        appGrant = unsealed.plaintext;
      }
      if (state === "active" && out.membership) {
        this.applyMembership(out.membership as Membership, appGrant);
        await this.persistSession();
        await this.ensureAuthenticatedSessionResources();
      }
      return {
        state,
        membership: state === "active" ? (out.membership as Membership) : undefined,
        decision,
        appInstanceGrant: appGrant || undefined,
      };
    },

    revoke: async (params: { requestId: string; targetDeviceId: string; expectedEpoch: number }) => {
      const out = await this.postDir({
        op: "revoke",
        requestId: params.requestId,
        accountId: this.accountId,
        networkId: this.networkId,
        appId: this.appId,
        deviceId: this.devicePkHex,
        instanceId: this.profile.instanceId,
        appGrant: this.appGrant,
        targetDeviceId: params.targetDeviceId,
        expectedEpoch: params.expectedEpoch,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `revoke failed: ${String(out.error)}`, {
          latestEpoch: out.latest_epoch,
        });
      }
      this.revokedDevices.add(params.targetDeviceId);
      this.transit.invalidate(params.targetDeviceId);
      this.membershipEpoch = Number(out.membership_epoch ?? this.membershipEpoch);
      this.removeRevokedOffers(params.targetDeviceId);
      for (const s of this.activeStreams.values()) {
        if (s.peer.deviceId === params.targetDeviceId) {
          await s.cancel("revoked");
        }
      }
      return {
        membershipEpoch: this.membershipEpoch,
        revokedDeviceId: params.targetDeviceId,
      };
    },

    recover: async (params: {
      requestId: string;
      accountId: string;
      networkId: string;
      accountRecoveryKey: string;
      expectedEpoch: number;
      displayName?: string;
    }) => {
      const out = await this.postDir({
        op: "recover",
        requestId: params.requestId,
        accountId: params.accountId,
        networkId: params.networkId,
        recoveryKey: params.accountRecoveryKey,
        deviceId: this.devicePkHex,
        appId: this.appId,
        instanceId: this.profile.instanceId,
        displayName: params.displayName ?? this.profile.displayName ?? this.profile.instanceId,
        expectedEpoch: params.expectedEpoch,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `recover failed: ${String(out.error)}`);
      }
      const membership = out.membership as Membership;
      const appGrant = String(out.app_grant ?? "");
      this.applyMembership(membership, appGrant);
      await this.persistSession();
      await this.ensureAuthenticatedSessionResources();
      return { membership, appInstanceGrant: appGrant };
    },

    signOut: async (params?: { confirmRecoveryOrTransfer?: boolean }) => {
      const out = await this.postDir({
        op: "sign_out",
        requestId: `signout-${Date.now()}`,
        accountId: this.accountId,
        deviceId: this.devicePkHex,
        confirmRecoveryOrTransfer: params?.confirmRecoveryOrTransfer ?? false,
      });
      if (!out.ok) {
        throw new TandemError((out.error as OpenErrorCode) ?? "denied", `signOut failed: ${String(out.error)}`);
      }
      this.stopTimers();
      this.stopAllLeaseRenewTimers();
      this.stopDirectListeners();
      this.closeRealtimeConnections();
      for (const s of this.activeStreams.values()) {
        await s.cancel("sign_out");
      }
      this.activeStreams.clear();
      this.published.clear();
      this.cachedOffersByService.clear();
      this.leaseIndex.clear();
      this.pendingRenewals.clear();
      this.serviceCursors.clear();
      this.snapshotCursors.clear();
      this.accountId = "";
      this.networkId = "";
      this.appGrant = "";
      this.selfRevoked = false;
      await this.persistSession();
    },

    status: async (): Promise<AccountStatus> => {
      if (this.selfRevoked) {
        return {
          available: true,
          connected: false,
          self: this.self,
          membershipEpoch: this.membershipEpoch,
          devices: [],
          pendingCount: 0,
          reason: "revoked",
        };
      }
      if (!this.accountId) {
        return { available: true, connected: false, membershipEpoch: 0, devices: [], pendingCount: 0, reason: "signed_out" };
      }
      try {
        const out = await this.postDir({
          op: "account_status",
          accountId: this.accountId,
          networkId: this.networkId,
          appId: this.appId,
          deviceId: this.devicePkHex,
          instanceId: this.profile.instanceId,
          appGrant: this.appGrant,
        });
        if (!out.ok) {
          const reason = String(out.error ?? "not_found");
          if (reason === "revoked") {
            this.handleSelfRevokedLocal();
          }
          return {
            available: true,
            connected: false,
            self: this.self,
            membershipEpoch: Number(out.membershipEpoch ?? this.membershipEpoch),
            devices: [],
            pendingCount: 0,
            reason,
          };
        }
        this.membershipEpoch = Number(out.membershipEpoch ?? this.membershipEpoch);
        const rawDevs = (out.devices as Array<{ deviceId: string; displayName: string; active: boolean; revoked: boolean; role: string }>) ?? [];
        const devices: DeviceSummary[] = [];
        for (const d of rawDevs) {
          if (d.revoked) {
            this.revokedDevices.add(d.deviceId);
            continue;
          }
          devices.push({
            deviceId: d.deviceId,
            name: d.displayName,
            online: d.active,
            role: d.role,
            services: [],
          });
        }
        return {
          available: true,
          connected: Boolean(this.appGrant),
          self: this.self,
          membershipEpoch: this.membershipEpoch,
          devices,
          pendingCount: Number(out.pendingCount ?? 0),
        };
      } catch (err) {
        return {
          available: false,
          connected: false,
          self: this.self,
          membershipEpoch: this.membershipEpoch,
          devices: [],
          pendingCount: 0,
          reason: err instanceof Error ? err.message : "offline",
        };
      }
    },
  };

  /** Explicitly verify & join app membership; rejects spoofed appId without matching signed appInstanceGrant. */
  async join(networkId: string, appInstanceGrant = this.appGrant, claimedAppId = this.appId): Promise<Membership> {
    const out = await this.postDir({
      op: "join_app",
      networkId,
      appId: claimedAppId,
      deviceId: this.devicePkHex,
      instanceId: this.profile.instanceId,
      appGrant: appInstanceGrant,
    });
    if (!out.ok) {
      throw new TandemError((out.error as OpenErrorCode) ?? "denied", `join failed: ${String(out.error)}`);
    }
    const mem = out.membership as Membership;
    if (claimedAppId === this.appId) {
      this.applyMembership(mem, appInstanceGrant);
      await this.persistSession();
      await this.ensureAuthenticatedSessionResources();
    }
    return mem;
  }

  async publish(
    service: string,
    major: number,
    opaqueMetadata: Uint8Array | Record<string, unknown> | string,
    handler: StreamHandler,
    options: PublishOptions = {},
  ): Promise<Lease> {
    if (!this.isAuthenticatedActive()) {
      throw new TandemError(this.selfRevoked ? "revoked" : "denied", "Must hold active membership before publishing a service");
    }
    this.syncDirectListeners();
    const offerId = options.offerId ?? `off-${this.profile.instanceId}-${service}-${Date.now()}`;
    const ttlMs = Math.max(100, options.ttlMs ?? 60_000);
    const autoRenew = options.autoRenew ?? true;
    let currentEndpoints: OfferEndpoint[] = this.buildCurrentOfferEndpoints();
    let currentMeta = encodeMetadata(opaqueMetadata);
    let generation = 1;
    let revisionNum = 1;
    const key: OfferKey = {
      issuerId: this.profile.issuerId,
      accountId: this.accountId,
      networkId: this.networkId,
      appId: this.appId,
      deviceId: this.devicePkHex,
      instanceId: this.profile.instanceId,
      service,
      offerId,
    };

    const buildOffer = (meta: string, expiresAt: number, endpoints: OfferEndpoint[]): Offer => ({
      key,
      major,
      features: options.features ?? [],
      membershipEpoch: this.membershipEpoch,
      generation,
      revision: String(revisionNum),
      expiresAt,
      opaqueMetadata: meta,
      endpoints: endpoints.map((e) => ({ ...e })),
      onlineOnly: options.onlineOnly ?? false,
    });

    const initialOffer = buildOffer(currentMeta, Date.now() + ttlMs, currentEndpoints);
    const out = await this.postDir({
      op: "publish",
      requestId: `pub-${offerId}-${generation}`,
      appGrant: this.appGrant,
      expectedGeneration: 0,
      offer: initialOffer,
    });
    if (!out.ok) {
      throw new TandemError((out.error as OpenErrorCode) ?? "denied", `publish failed: ${String(out.error)}`);
    }
    generation = Number(out.generation ?? 1);
    initialOffer.generation = generation;
    const pubKey = `${service}|${offerId}`;
    const selfNet = this;
    let renewalCursor = Number(out.cursor ?? 0);

    const entry: PublishedService = {
      offer: initialOffer,
      handler,
      withdrawn: false,
      ttlMs,
      autoRenew,
      renewTimer: undefined,
      stopRenew() {
        if (entry.renewTimer) {
          clearTimeout(entry.renewTimer);
          entry.renewTimer = undefined;
        }
      },
      async updateEndpoints(nextEndpoints: OfferEndpoint[]) {
        if (entry.withdrawn || !selfNet.isAuthenticatedActive()) return;
        currentEndpoints = nextEndpoints.map((e) => ({ ...e }));
        const prevGen = generation;
        generation += 1;
        revisionNum += 1;
        const nextOffer = buildOffer(currentMeta, Date.now() + ttlMs, currentEndpoints);
        const res = await selfNet.postDir({
          op: "publish",
          requestId: `pub-ep-${offerId}-${generation}-${Date.now()}`,
          appGrant: selfNet.appGrant,
          expectedGeneration: prevGen,
          offer: nextOffer,
        });
        if (res.ok) {
          generation = Number(res.generation ?? generation);
          nextOffer.generation = generation;
          entry.offer = nextOffer;
          scheduleNextRenew();
        }
      },
    };
    this.published.set(pubKey, entry);

    const renewIntervalMs = Math.max(50, Math.min(Math.floor(ttlMs / 2), ttlMs - 50));

    const scheduleNextRenew = () => {
      entry.stopRenew();
      if (!entry.autoRenew || entry.withdrawn || !selfNet.isAuthenticatedActive()) return;
      entry.renewTimer = setTimeout(async () => {
        entry.renewTimer = undefined;
        if (entry.withdrawn || selfNet.closed) return;
        if (selfNet.membershipExpiresAt > 0 && Date.now() >= selfNet.membershipExpiresAt) {
          selfNet.handleMembershipExpired();
          return;
        }
        if (!selfNet.isAuthenticatedActive()) return;
        try {
          await lease.renew(ttlMs);
        } catch (err) {
          if (err instanceof TandemError && err.code === "revoked") {
            selfNet.handleSelfRevokedLocal();
            return;
          }
          // Self-heal expired/stale lease on directory if still active and not withdrawn
          if (err instanceof TandemError && (err.code === "stale_offer" || err.code === "denied")) {
            try {
              const nextGen = generation + 1;
              generation = nextGen;
              revisionNum += 1;
              currentEndpoints = selfNet.buildCurrentOfferEndpoints();
              const healOffer = buildOffer(currentMeta, Date.now() + ttlMs, currentEndpoints);
              const healRes = await selfNet.postDir({
                op: "publish",
                requestId: `pub-heal-${offerId}-${generation}-${Date.now()}`,
                appGrant: selfNet.appGrant,
                expectedGeneration: 0,
                offer: healOffer,
              });
              if (healRes.ok) {
                generation = Number(healRes.generation ?? generation);
                healOffer.generation = generation;
                entry.offer = healOffer;
              }
            } catch {
              // ignore transient heal error; retry on next tick
            }
          }
          // T3: renewal failure due to transient outage NEVER equates to device revocation!
          if (!entry.withdrawn && selfNet.isAuthenticatedActive()) {
            scheduleNextRenew();
          }
        }
      }, renewIntervalMs);
      entry.renewTimer.unref?.();
    };

    const lease: Lease = {
      get offerKey() {
        return key;
      },
      get generation() {
        return generation;
      },
      get revision() {
        return String(revisionNum);
      },
      async update(newMeta) {
        const prevGen = generation;
        generation += 1;
        revisionNum += 1;
        currentMeta = encodeMetadata(newMeta);
        currentEndpoints = selfNet.buildCurrentOfferEndpoints();
        const nextOffer = buildOffer(currentMeta, Date.now() + ttlMs, currentEndpoints);
        const res = await selfNet.postDir({
          op: "publish",
          requestId: `pub-${offerId}-${generation}`,
          appGrant: selfNet.appGrant,
          expectedGeneration: prevGen,
          offer: nextOffer,
        });
        if (!res.ok) throw new TandemError((res.error as OpenErrorCode) ?? "stale_offer", `lease.update failed`);
        entry.offer = nextOffer;
        scheduleNextRenew();
      },
      async renew(newTtlMs = ttlMs) {
        if (entry.withdrawn || !selfNet.isAuthenticatedActive()) {
          throw new TandemError(selfNet.selfRevoked ? "revoked" : "cancelled", "Lease is no longer active");
        }
        const newExpiresAt = Date.now() + newTtlMs;
        const requested = entry.offer;
        const res = await selfNet.postDir({
          op: "renew",
          requestId: `renew-${offerId}-${Date.now()}-${selfNet.makeNonce().slice(0, 8)}`,
          appGrant: selfNet.appGrant,
          deviceId: selfNet.devicePkHex,
          instanceId: selfNet.profile.instanceId,
          key,
          expectedGeneration: generation,
          newExpiresAt,
        });
        if (!res.ok)
          throw new TandemError(
            (res.error as OpenErrorCode) ?? "stale_offer",
            `lease.renew failed: ${String(res.error)}`,
          );
        if (
          entry.withdrawn ||
          entry.offer !== requested ||
          Number(res.cursor) <= renewalCursor ||
          res.renewedUntil === 0
        )
          return;
        renewalCursor = Number(res.cursor ?? renewalCursor);
        entry.offer.expiresAt = Number(res.renewedUntil ?? newExpiresAt);
        scheduleNextRenew();
      },
      async withdraw() {
        entry.withdrawn = true;
        entry.stopRenew();
        selfNet.published.delete(pubKey);
        if (selfNet.closed) return;
        try {
          await selfNet.postDir({
            op: "withdraw",
            requestId: `wd-${offerId}-${Date.now()}`,
            appGrant: selfNet.appGrant,
            deviceId: selfNet.devicePkHex,
            instanceId: selfNet.profile.instanceId,
            key,
            expectedGeneration: generation,
          });
        } catch {
          // ignore if shutting down offline
        }
      },
    };

    scheduleNextRenew();
    return lease;
  }

  private removeRevokedOffers(deviceId: string) {
    for (const [id, offers] of this.cachedOffersByService) {
      const items = offers.filter((offer) => {
        if (offer.key.deviceId !== deviceId) return true;
        const ref = leaseRef(offer.key, offer.generation);
        this.leaseIndex.delete(ref);
        this.pendingRenewals.delete(ref);
        this.relaySets.delete(JSON.stringify(offer.key));
        return false;
      });
      if (items.length === offers.length) continue;
      this.cachedOffersByService.set(id, items);
      for (const [index, o] of items.entries()) {
        const location = this.leaseIndex.get(leaseRef(o.key, o.generation));
        if (location) location.index = index;
      }
      const cursor = this.serviceCursors.get(id) ?? 0;
      for (const sub of this.watchSubscribers) {
        if (`${sub.service}:${sub.major}` === id)
          sub.push({ type: "snapshot", snapshotId: `revoked-${this.membershipEpoch}`, items, cursor });
      }
    }
  }

  private cachedRouteOffer(route: Route) {
    const location = this.leaseIndex.get(leaseRef(route.offerKey, route.generation));
    return location && this.cachedOffersByService.get(location.service)?.[location.index];
  }

  private applyRenewal(ref: string, until: number, cursor: number) {
    const location = this.leaseIndex.get(ref);
    if ((location && cursor <= location.cursor) || cursor <= (this.pendingRenewals.get(ref)?.cursor ?? -1)) return;
    // A renewal can arrive while an earlier fixed-cutpoint snapshot is in flight.
    // Keep its authoritative value (including shortened TTLs) until the next cut.
    if (this.pendingRenewals.size >= 2048) this.pendingRenewals.delete(this.pendingRenewals.keys().next().value!);
    this.pendingRenewals.set(ref, { until, cursor });
    if (!location) return;
    const { service } = location,
      offers = this.cachedOffersByService.get(service);
    if (!offers) return;
    const index = location.index;
    const original = offers[index];
    if (!original) return;
    if (this.revokedDevices.has(original.key.deviceId)) return;
    location.cursor = cursor;
    if (original.expiresAt === until) return;
    const offer = { ...original, expiresAt: until };
    const updated = offers.slice();
    updated[index] = offer;
    this.cachedOffersByService.set(service, updated);
    const previousCursor = this.serviceCursors.get(service) ?? 0;
    this.serviceCursors.set(service, Math.max(previousCursor, cursor));
    for (const sub of this.watchSubscribers)
      if (sub.service === offer.key.service && sub.major === offer.major) {
        sub.push({
          type: "changed",
          key: offer.key,
          generation: offer.generation,
          revision: offer.revision,
          offer,
          previousCursor,
          cursor,
          reason: "renewed",
        });
      }
  }

  /** Fetch a fixed-cutpoint paginated snapshot via Blood WatchView (never wipes old view on mid-page disconnect!). */
  async refreshOffers(service: string, major = 1, pageSize = 32): Promise<readonly Offer[]> {
    const sets: RelaySet[] = [];
    const epoch = this.adaptive.epoch;
    const scope = this.self;
    const pages: Record<string, unknown>[] = [];
    const snapshotKey = `${service}:${major}`;
    let page = 0;
    let snapshotId = "";
    let lastRes: Record<string, unknown> = {};
    try {
      while (true) {
        const relaySet = this.negotiated && this.policy.allowRelay && !this.policy.suspended ? 1 : undefined;
        const snap = await this.postDir({
          op: "snapshot",
          leaseWatch:
            this.leaseDelta && [...this.watchSubscribers].some((s) => s.service === service && s.major === major)
              ? 1
              : undefined,
          relaySet,
          relayPathRefs: relaySet,
          networkId: this.networkId,
          appId: this.appId,
          deviceId: this.devicePkHex,
          instanceId: this.profile.instanceId,
          appGrant: this.appGrant,
          service,
          major,
          pageSize,
          snapshotId,
          page,
        });
        if (this.closed || this.selfRevoked || !sameScope(scope, this.self))
          throw new TandemError("cancelled", "Directory scope changed");
        if (!snap.ok) {
          this.lib.networkOp(this.netHandle, {
            op: "watch_abort_snapshot",
            reason: String(snap.error ?? "disconnected"),
          });
          throw new TandemError(
            (snap.error as OpenErrorCode) ?? "unavailable",
            `snapshot failed: ${String(snap.error)}`,
          );
        }
        if (Number(snap.cursor) < (this.snapshotCursors.get(snapshotKey) ?? 0))
          return this.getCachedOffers(service, major);
        if (Array.isArray(snap.relayCandidates)) {
          const entries = snap.relayCandidates;
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const ref = entry.pathsFrom;
            if (ref !== undefined) {
              if (!Number.isInteger(ref) || ref < 0 || ref >= i || entries[ref].pathsFrom !== undefined)
                throw new TandemError("protocol_error", "Invalid relay path reference");
              entry.paths = entries[ref].paths;
            }
            if (!Array.isArray(entry.paths)) throw new TandemError("protocol_error", "Missing relay paths");
            sets.push(entry);
          }
        }
        delete snap.relayCandidates;
        snapshotId = String(snap.snapshotId ?? "");
        pages.push(snap);
        if (!snap.next) break;
        page += 1;
      }
      // WatchView owns one staging slot. Commit the fixed cut in a single turn
      // so concurrent services cannot interleave staging pages on the handle.
      for (const snapshotPage of pages) {
        lastRes = this.lib.networkOp(this.netHandle, { op: "watch_apply_snapshot", snapshotPage });
      }
      if (!lastRes.swapped) throw new TandemError("unavailable", "Directory snapshot incomplete");
    } catch (err) {
      if (!this.closed) this.lib.networkOp(this.netHandle, { op: "watch_abort_snapshot", reason: "disconnected" });
      throw err;
    }
    const offers = ((lastRes.offers as Offer[]) ?? []).filter((o) => !this.revokedDevices.has(o.key.deviceId));
    const cursor = Number(lastRes.cursor ?? 0);
    this.snapshotCursors.set(snapshotKey, cursor);
    let applied = cursor;
    for (const o of this.cachedOffersByService.get(snapshotKey) ?? [])
      this.leaseIndex.delete(leaseRef(o.key, o.generation));
    for (const [index, offer] of offers.entries()) {
      const ref = leaseRef(offer.key, offer.generation),
        renewal = this.pendingRenewals.get(ref);
      if (renewal && renewal.cursor > cursor) {
        offer.expiresAt = renewal.until;
        applied = Math.max(applied, renewal.cursor);
      } else this.pendingRenewals.delete(ref);
      this.leaseIndex.set(ref, { service: snapshotKey, index, cursor: Math.max(cursor, renewal?.cursor ?? 0) });
    }
    this.serviceCursors.set(snapshotKey, applied);
    if (epoch === this.adaptive.epoch) {
      for (const old of this.cachedOffersByService.get(snapshotKey) ?? [])
        this.relaySets.delete(JSON.stringify(old.key));
      for (const s of sets) this.relaySets.set(JSON.stringify(s.key), s);
    }
    this.cachedOffersByService.set(snapshotKey, offers);
    return offers;
  }

  async listOffers(service: string, major = 1): Promise<readonly Offer[]> {
    try {
      return await this.refreshOffers(service, major);
    } catch {
      return this.getCachedOffers(service, major);
    }
  }

  getCachedOffers(service: string, major = 1): readonly Offer[] {
    return this.cachedOffersByService.get(`${service}:${major}`) ?? [];
  }

  watch(service: string, major = 1): Subscription<WatchEvent> {
    const queue: WatchEvent[] = [];
    const waiters: Array<(ev: WatchEvent | null) => void> = [];
    let closed = false;
    let snapshotCursor = -1;

    const push = (ev: WatchEvent) => {
      if (closed) return;
      // The initial pull and a delayed publish notification can return the
      // same cut. A revocation, however, is authoritative even at that cut.
      if (ev.type === "snapshot") {
        if (ev.snapshotId.startsWith("revoked-")) queue.length = 0;
        else if (snapshotCursor >= ev.cursor) return;
        snapshotCursor = ev.cursor;
      } else if (ev.type === "stale") {
        snapshotCursor = -1;
        if (ev.reason === "revoked") queue.length = 0;
      }
      const w = waiters.shift();
      if (w) w(ev);
      else {
        if (queue.length >= MAX_WATCH_QUEUE) queue.shift();
        queue.push(ev);
      }
    };

    const close = () => {
      if (closed) return;
      closed = true;
      this.watchSubscribers.delete(subEntry);
      queue.length = 0;
      while (waiters.length > 0) waiters.shift()!(null);
      if (
        !this.closed &&
        this.leaseDelta &&
        this.eventWs?.readyState === WebSocket.OPEN &&
        ![...this.watchSubscribers].some((s) => s.service === service)
      ) {
        try {
          this.eventWs.send(JSON.stringify({ type: "unwatch", service }));
        } catch {}
      }
    };
    const subEntry = { service, major, push, close };
    this.watchSubscribers.add(subEntry);

    this.refreshOffers(service, major)
      .then((items) => {
        push({
          type: "snapshot",
          snapshotId: `snap-${Date.now()}`,
          items,
          cursor: this.serviceCursors.get(`${service}:${major}`) ?? 0,
        });
      })
      .catch(() => {
        push({ type: "stale", lastCursor: 0, reason: "disconnected" });
      });

    return {
      poll() {
        return queue.splice(0, queue.length);
      },
      close,
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<WatchEvent>> {
            if (queue.length > 0) return { value: queue.shift()!, done: false };
            if (closed) return { value: undefined as unknown as WatchEvent, done: true };
            const ev = await new Promise<WatchEvent | null>((resolve) => waiters.push(resolve));
            if (ev === null) return { value: undefined as unknown as WatchEvent, done: true };
            return { value: ev, done: false };
          },
          async return() {
            close();
            return { done: true as const, value: undefined };
          },
        };
      },
    };
  }

  private sanitizeOfferEndpoints(offer: Offer): Offer | null {
    const rawEndpoints = Array.isArray(offer.endpoints) ? offer.endpoints : [];
    if (rawEndpoints.length === 0) {
      return { ...offer, endpoints: [] };
    }
    const valid: OfferEndpoint[] = [];
    for (const ep of rawEndpoints) {
      if (ep.path === "relay") {
        valid.push(ep);
        continue;
      }
      if (ep.path === "local") {
        if (offer.key.deviceId !== this.devicePkHex) continue;
        if (!ep.address) {
          if (this.localListenAddr) valid.push({ path: "local", address: this.localListenAddr });
          continue;
        }
        const hp = parseEndpointHostPort(ep.address);
        if (hp && isLoopbackAddress(hp.host)) {
          valid.push(ep);
        }
        continue;
      }
      // lan / ipv6 / udp: NEVER accept loopback or unspecified address!
      const hp = parseEndpointHostPort(ep.address);
      if (!hp) continue;
      if (isLoopbackAddress(hp.host) || isUnspecifiedAddress(hp.host)) continue;
      valid.push(ep);
    }
    if (valid.length === 0) return null;
    return { ...offer, endpoints: valid };
  }

  private recordPathObservation(
    offerKey: OfferKey,
    path: RoutePath,
    endpoint: string,
    params: { latencyMs: number; failureRateMilli: number; stable: boolean; recentSuccess: boolean },
  ): void {
    if (this.closed) return;
    try {
      this.lib.networkOp(this.netHandle, {
        op: "observe_path",
        observation: {
          offerCanonical: canonicalOfferKey(offerKey),
          path,
          endpoint,
          networkGen: 0,
          observedAt: Date.now(),
          latencyMs: params.latencyMs,
          failureRateMilli: params.failureRateMilli,
          loadMilli: 0,
          stable: params.stable,
          recentSuccess: params.recentSuccess,
        },
      });
    } catch {
      // ignore during shutdown
    }
  }

  estimate(eligibleOffers: readonly Offer[], intent: RouteIntent = defaultIntent): RouteEstimate[] {
    const estimates: RouteEstimate[] = [];
    this.plan(eligibleOffers, { intent }, estimates);
    return estimates;
  }

  recordRouteFeedback(route: Route, sample: RouteFeedback) {
    if (this.closed || !(this.capabilities & 64n) || this.policy.routingMode === "off") return;
    for (const [k, v] of Object.entries(sample))
      if (
        typeof v === "number" &&
        (!Number.isFinite(v) ||
          v < 0 ||
          (k !== "lossRatio" && !Number.isSafeInteger(v)) ||
          (k === "lossRatio" && v > 1))
      )
        throw new TandemError("invalid_arg", "Invalid route feedback");
    this.adaptive.feedback(route, sample);
  }

  private plan(
    eligibleOffers: readonly Offer[],
    options: { preferLocal?: boolean; preferDirect?: boolean; affinity?: string; intent?: RouteIntent },
    estimates?: RouteEstimate[],
  ): Route[] {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    // The TCP host supports reliable screen/control records but cannot satisfy
    // an explicit low-latency datagram budget. Keep unbudgeted T4 fallback.
    const intent = options.intent ?? defaultIntent;
    if (intent.goal === "realtime" && (intent.bitrateBps !== undefined || intent.lossLimitMilli !== undefined))
      return [];
    if (
      !["send", "receive", "duplex"].includes(intent.direction) ||
      !["directFirst", "interactive", "bulk", "realtime"].includes(intent.goal) ||
      ![0, 1, 2].includes(intent.maxRelays ?? 2) ||
      (intent.expectedBytes !== undefined && (!Number.isSafeInteger(intent.expectedBytes) || intent.expectedBytes < 0))
    )
      throw new TandemError("invalid_arg", "Invalid route intent");
    const filtered: Offer[] = [];
    const principal = this.self;
    for (const o of eligibleOffers) {
      if (!sameScope(o.key, principal) || this.revokedDevices.has(o.key.deviceId)) continue;
      const sanitized = this.sanitizeOfferEndpoints(o);
      if (sanitized) filtered.push(sanitized);
    }
    const res = this.lib.networkOp(this.netHandle, {
      op: "select",
      eligible: filtered,
      preferLocal: options.preferLocal ?? true,
      preferDirect: options.preferDirect ?? true,
      affinity: options.affinity ?? "",
      overridePolicy: true,
      allowLocal: this.policy.allowLocal,
      allowLan: this.policy.allowLan,
      allowIpv6: this.policy.allowIpv6,
      allowUdp: this.policy.allowUdp,
      allowRelay: this.policy.allowRelay && !this.policy.suspended && options.intent?.maxRelays !== 0,
      nowMs: Date.now(),
    });
    if (!res.ok) return [];
    return this.adaptive.plan((res.routes as Route[]) ?? [], this.relaySets, intent, this.policy.routingMode, estimates);
  }

  select(
    eligibleOffers: readonly Offer[],
    options: { preferLocal?: boolean; preferDirect?: boolean; affinity?: string; intent?: RouteIntent } = {},
  ) {
    const routes = this.plan(eligibleOffers, options);
    if (!routes.length) throw new TandemError("unavailable", "No eligible route available");
    if (routes.length > 0) {
      this.recordObserve({
        kind: "selected",
        streamId: "select",
        service: routes[0]!.offerKey.service,
        nodeAlias: routes[0]!.offerKey.instanceId,
        path: routes[0]!.path,
        reason: "selected",
      });
    }
    return routes;
  }

  private async dialLeg(route: Route, signal?: AbortSignal): Promise<FramedLeg> {
    if (signal?.aborted) {
      throw new TandemError("cancelled", "Dial cancelled before connect");
    }
    if (route.path === "relay") {
      if (this.coordinatorOfflineForTest) {
        throw new TandemError("transportFailedBeforeDispatch", "Relay unavailable while coordinator is offline");
      }
      if (!this.policy.allowRelay) throw new TandemError("denied", "Relay disabled");
      const choice = this.adaptive.choice(route);
      if (this.policy.suspended || (choice && choice.epoch !== this.adaptive.epoch))
        throw new TandemError("denied", "Stale relay route");
      const match = await this.postDir(
        {
          op: "open_link",
          ...this.self,
          appGrant: this.appGrant,
          ...(choice?.candidate
            ? {
                candidate: choice.candidate,
                key: route.offerKey,
                generation: route.generation,
                revision: route.revision,
                direction: choice.intent.direction,
                goal: choice.intent.goal,
              }
            : {}),
          targetDeviceId: route.offerKey.deviceId,
          targetInstanceId: route.offerKey.instanceId,
        },
        signal,
      );
      if (!match.ok)
        throw new TandemError(
          match.error === "denied"
            ? "denied"
            : match.error === "stale_offer"
              ? "stale_offer"
              : "transportFailedBeforeDispatch",
          "Native link unavailable",
          { reason: match.reason },
        );
      if (choice?.candidate) {
        const ticket = match.ticket as Ticket;
        if (
          !ticket ||
          canonicalOfferKey(ticket.permit.key) !== canonicalOfferKey(route.offerKey) ||
          ticket.permit.generation !== route.generation ||
          ticket.permit.revision !== route.revision ||
          ticket.permit.path.length !== choice.candidate.ids.length + 2 ||
          !choice.candidate.ids.every((id, i) => id === ticket.permit.path[i + 1]?.deviceId)
        )
          throw new TandemError("denied", "Unexpected relay permit");
        return this.transit.dial(ticket, 0, 1, signal);
      }
      return this.joinServiceLink(match, route.offerKey.deviceId, true, signal);
    }

    // Direct TCP (local / lan / ipv6): ordinary app socket, ZERO VPN / ZERO TUN!
    if (
      (route.path === "lan" && !this.policy.allowLan) ||
      (route.path === "ipv6" && !this.policy.allowIpv6) ||
      (route.path === "local" && !this.policy.allowLocal) ||
      (route.path === "udp" && !this.policy.allowUdp)
    )
      throw new TandemError("denied", "Direct path disabled");
    const addr =
      route.endpoint ||
      (route.path === "local" && route.offerKey.deviceId === this.devicePkHex ? this.localListenAddr : "");
    const hp = parseEndpointHostPort(addr);
    if (!hp) {
      throw new TandemError("transportFailedBeforeDispatch", "Invalid direct endpoint");
    }
    if (route.path === "local") {
      if (route.offerKey.deviceId !== this.devicePkHex || !isLoopbackAddress(hp.host)) {
        throw new TandemError("denied", "Local path restricted to loopback on self device");
      }
    } else if (isLoopbackAddress(hp.host) || isUnspecifiedAddress(hp.host)) {
      throw new TandemError("denied", "Refusing loopback or unspecified address on non-local path");
    }

    return this.connectTcp(hp, signal);
  }

  private joinServiceLink(match: Record<string,unknown>, peerPkHex: string, client: boolean, signal?: AbortSignal) {
    const port = Number(match.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{32}$/.test(String(match.rendezvous)) ||
        !/^[a-f0-9]{64}$/.test(String(match.pkHex)) || !this.isAuthenticatedActive() || !this.policy.allowRelay) {
      throw new TandemError("denied", "Invalid link rendezvous");
    }
    // Never dial a host supplied by an offer or by another device.
    const host = new URL(this.profile.directoryUrl).hostname.replace(/^\[|\]$/g, '');
    return this.connectTcp({host,port}, signal, challenge => {
      const sealed = this.lib.cryptoOp({op:"service_join", skHex:this.deviceSkHex, deviceId:this.devicePkHex,
        pkHex:match.pkHex, peerPkHex, client, challengeHex:bytesToHex(challenge), rendezvous:match.rendezvous});
      if (!sealed.ok || typeof sealed.cipherHex !== "string") throw new TandemError("denied", "Link admission failed");
      return hexToBytes(sealed.cipherHex);
    });
  }

  private connectTcp(hp:{host:string;port:number}, signal?: AbortSignal, join?: (challenge:Uint8Array)=>Uint8Array): Promise<FramedLeg> {
    if (signal?.aborted) return Promise.reject(new TandemError("cancelled", "TCP open cancelled"));
    const leg = new TcpFramedLeg(this.lib);
    const challenge = new Uint8Array(32);
    let received = 0;
    return new Promise<FramedLeg>((resolve, reject) => {
      let settled = false;
      const finish = (error?: TandemError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) {
          leg.close();
          reject(error);
        } else resolve(leg);
      };
      const fail = () => finish(new TandemError("transportFailedBeforeDispatch", "TCP connection failed"));
      const onAbort = () => finish(new TandemError("cancelled", "TCP open cancelled"));
      const timer = setTimeout(fail, this.policy.connectTimeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      Bun.connect<TcpLegCtx>({
        hostname: hp.host,
        port: hp.port,
        data: { leg },
        socket: {
          open(s) {
            if (settled) {
              s.end();
              return;
            }
            leg.attach(s);
            if (!join) finish();
          },
          data(_s, chunk) {
            let data = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            if (!settled && join) {
              if (received < challenge.length) {
                if (received + data.length > challenge.length) {
                  fail();
                  return;
                }
                challenge.set(data, received);
                received += data.length;
                if (received === challenge.length) {
                  try {
                    leg.send(join(challenge));
                  } catch {
                    fail();
                  }
                }
                return;
              }
              // link serve's '2' acknowledges a TCP-only TDP2 match.
              if (data[0] !== 50) {
                fail();
                return;
              }
              finish();
              data = data.subarray(1);
            }
            if (data.length) leg.feed(data);
          },
          close() {
            if (!settled) fail();
            else leg.handleClosed("tcp_closed");
          },
          drain() {
            leg.drain();
          },
          error() {
            if (!settled) fail();
            else leg.handleClosed("tcp_error");
          },
          connectError: fail,
        },
      }).catch(fail);
    });
  }

  async open(route: Route, purpose: string, callerGrant: string, signal?: AbortSignal): Promise<TandemStream> {
    const ac = new AbortController(),
      abort = () => ac.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    this.pendingOpens.add(ac);
    const openId = `open-${crypto.randomUUID()}`,
      streamId = `str-${openId}`;
    const c = this.adaptive.choice(route);
    const report = (decision: ObserveEvent["decision"], reason: string) => {
      if (!c || this.policy.routingMode === "off" || !(this.capabilities & 64n)) return;
      const { routeRef, relayCount, ageMs, confidence, setupMs, rttMs, queueMs, goodputBps } = c.estimate;
      this.recordObserve({
        kind: "route_evaluated",
        streamId,
        attemptRef: openId,
        service: route.offerKey.service,
        path: route.path,
        routeRef,
        relayCount,
        decision,
        reason,
        goal: c.intent.goal,
        candidateCount: c.count,
        sampleAgeMs: ageMs,
        confidence,
        setupMs,
        rttMs,
        queueMs,
        goodputBps,
      });
    };
    try {
      if (route.routeRef && !c && route.path !== "relay") throw new TandemError("denied", "Unrecognized direct route");
      if (route.routeRef && (!c || c.epoch !== this.adaptive.epoch)) throw new TandemError("cancelled", "Stale route");
      report(
        c?.estimate.reason === "hold_down" ? "retained" : "predicted",
        c?.estimate.reason ?? "insufficient_samples",
      );
      const s = await this.openAttempt(route, purpose, callerGrant, openId, streamId, ac.signal);
      if (ac.signal.aborted) {
        await s.close();
        throw new TandemError("cancelled", "Open invalidated");
      }
      report("adopted", c?.estimate.reason ?? "insufficient_samples");
      return s;
    } catch (err) {
      if (ac.signal.aborted) throw new TandemError("cancelled", "Open invalidated");
      if (err instanceof TandemError && err.code === "transportFailedBeforeDispatch")
        this.recordRouteFeedback(route, { failed: true });
      const reason =
        err instanceof TandemError
          ? err.code === "denied"
            ? "policy_denied"
            : err.code === "stale_offer"
              ? "stale"
              : err.details?.reason
          : undefined;
      report(
        "rejected",
        typeof reason === "string" && ["policy_denied", "no_exit", "over_quota", "stale"].includes(reason)
          ? reason
          : "failed",
      );
      throw err;
    } finally {
      this.pendingOpens.delete(ac);
      signal?.removeEventListener("abort", abort);
    }
  }

  private async openAttempt(
    route: Route,
    purpose: string,
    callerGrant: string,
    openId: string,
    streamId: string,
    signal: AbortSignal,
  ): Promise<TandemStream> {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    if (signal?.aborted) throw new TandemError("cancelled", "Call cancelled before open");
    if (this.revokedDevices.has(route.offerKey.deviceId) || this.revokedDevices.has(this.devicePkHex)) {
      throw new TandemError("revoked", "Device membership has been revoked");
    }
    if (!sameScope(route.offerKey, this.self)) throw new TandemError("denied", "Offer outside current scope");

    // Enforce T5.3 offlineDirect policy when coordinator is unreachable
    if (this.coordinatorOfflineForTest) {
      const cached = this.cachedRouteOffer(route);
      const check = this.lib.networkOp(this.netHandle, {
        op: "offline_check",
        onlineOnly: cached?.onlineOnly ?? false,
        deviceRevoked: this.revokedDevices.has(route.offerKey.deviceId),
        onlineVerifiedSinceBoot: this.onlineVerifiedSinceBoot,
        offlineExpiresAt: this.offlineExpiresAt,
        lastMonotonicWallMs: this.lastMonotonicWallMs,
        nowMs: Date.now(),
      });
      if (!check.allowed) {
        const reason = String(check.reason ?? "unavailable");
        throw new TandemError(
          reason === "revoked" ? "revoked" : reason === "unavailable" ? "unavailable" : "denied",
          `Offline direct disallowed: ${reason}`,
        );
      }
      if (route.path === "relay") {
        throw new TandemError("unavailable", "Relay unavailable while offline");
      }
    }

    const startMs = Date.now();
    let leg: FramedLeg;
    try {
      leg = await this.dialLeg(route, signal);
      if (signal.aborted) {
        leg.close();
        throw new TandemError("cancelled", "Route changed");
      }
    } catch (err) {
      if (!signal.aborted && err instanceof TandemError && err.code === "transportFailedBeforeDispatch") {
        this.recordPathObservation(route.offerKey, route.path, route.endpoint, {
          latencyMs: Math.max(1, Date.now() - startMs),
          failureRateMilli: 1000,
          stable: false,
          recentSuccess: false,
        });
      }
      throw err;
    }

    const setupMs = Date.now() - startMs;
    const eph = this.lib.cryptoOp({ op: "ephemeral" });
    if (!eph.ok) {
      leg.close();
      throw new TandemError("internal", "Failed to generate ephemeral X25519 key");
    }
    const ephPkHex = String(eph.pkHex);
    const ephSkHex = String(eph.skHex);
    const canonical = canonicalOfferKey(route.offerKey);
    const signBody = `Tandem/service-v1|${openId}|${streamId}|${canonical}|${route.generation}|${route.revision}|${purpose}|${ephPkHex}`;
    const sigOut = this.lib.cryptoOp({ op: "sign", skHex: this.deviceSkHex, message: signBody });
    if (!sigOut.ok) {
      leg.close();
      throw new TandemError("internal", "Failed to sign service-v1 open handshake");
    }

    // Send `open` with ZERO business payload!
    const hello = te.encode(
      JSON.stringify({
        v: 1,
        scope: "service-v1",
        mode: "open",
        openId,
        streamId,
        offerKey: route.offerKey,
        generation: route.generation,
        revision: route.revision,
        purpose,
        callerGrant,
        caller: this.self,
        ephPkHex,
        sigHex: String(sigOut.sigHex),
      }),
    );

    const sentAt = Date.now();
    let reply: Record<string, unknown>;
    try {
      reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          leg.close();
          reject(new TandemError("transportFailedBeforeDispatch", "Handshake ready timeout"));
        }, this.policy.connectTimeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          leg.close();
          reject(new TandemError("cancelled", "Open cancelled"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        leg.setHandlers(
          (frame) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            try {
              leg.pauseFrames();
              resolve(JSON.parse(td.decode(frame)) as Record<string, unknown>);
            } catch {
              leg.close();
              reject(new TandemError("transportFailedBeforeDispatch", "Malformed handshake reply"));
            }
          },
          (reason) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(new TandemError("transportFailedBeforeDispatch", `Closed before ready: ${reason}`));
          },
        );
        if (this.adaptive.choice(route)?.candidate) {
          const sealed = this.lib.cryptoOp({ op: "seal", pkHex: route.offerKey.deviceId, message: td.decode(hello) });
          if (!sealed.ok) {
            onAbort();
            return;
          }
          leg.send(hexToBytes(String(sealed.cipherHex)));
        } else leg.send(hello);
      });
    } catch (err) {
      if (!signal.aborted && err instanceof TandemError && err.code === "transportFailedBeforeDispatch") {
        this.recordPathObservation(route.offerKey, route.path, route.endpoint, {
          latencyMs: Math.max(1, Date.now() - startMs),
          failureRateMilli: 1000,
          stable: false,
          recentSuccess: false,
        });
      }
      throw err;
    }

    if (
      signal.aborted ||
      this.closed ||
      this.revokedDevices.has(route.offerKey.deviceId) ||
      (route.path === "relay" && !this.announcement().allowed)
    ) {
      leg.close();
      throw new TandemError("cancelled", "Open invalidated");
    }
    if (!reply.ok) {
      leg.close();
      const code = String(reply.code ?? "denied") as OpenErrorCode;
      throw new TandemError(code, `Target rejected open: ${String(reply.reason ?? code)}`);
    }

    const peerEphPkHex = String(reply.ephPkHex ?? "");
    const peerSigHex = String(reply.sigHex ?? "");
    const replyBody = `Tandem/service-v1/ready|${openId}|${streamId}|${canonical}|${route.generation}|${route.revision}|${ephPkHex}|${peerEphPkHex}`;
    const ver = this.lib.cryptoOp({
      op: "verify",
      pkHex: route.offerKey.deviceId,
      message: replyBody,
      sigHex: peerSigHex,
    });
    if (!ver.ok || !ver.valid) {
      leg.close();
      throw new TandemError("denied", "Target ready signature verification failed");
    }

    const kx = this.lib.cryptoOp({
      op: "derive_session_keys",
      client: true,
      pkHex: ephPkHex,
      skHex: ephSkHex,
      peerPkHex: peerEphPkHex,
    });
    if (!kx.ok) {
      leg.close();
      throw new TandemError("internal", "Session key derivation failed");
    }

    const peerPrincipal: Principal = {
      issuerId: route.offerKey.issuerId,
      accountId: route.offerKey.accountId,
      networkId: route.offerKey.networkId,
      appId: route.offerKey.appId,
      deviceId: route.offerKey.deviceId,
      instanceId: route.offerKey.instanceId,
    };

    const rebindFn: Rebind = async (newPath, abort) => {
      const epoch = this.adaptive.epoch;
      const cached = this.cachedRouteOffer(route);
      const candidates = cached ? this.plan([cached], { intent: this.adaptive.choice(route)?.intent }) : [];
      const rebindRoute = candidates.find((r) => r.path === newPath && r.routeRef !== stream.route.routeRef);
      if (!rebindRoute || rebindRoute.generation !== route.generation || rebindRoute.revision !== route.revision)
        throw new TandemError("unavailable", "No valid continuation path");
      const newOpenId = `rebind-${crypto.randomUUID()}`;
      const newLeg = await this.dialLeg(rebindRoute, abort);
      const position = stream.continuation();
      if (!position || epoch !== this.adaptive.epoch || abort.aborted) {
        newLeg.close();
        throw new TandemError("cancelled", "Stream invalidated");
      }
      const rSigBody = `Tandem/service-v1/rebind/2|${newOpenId}|${streamId}|${canonical}|${position.tx}|${position.rx}`;
      const rSig = this.lib.cryptoOp({ op: "sign", skHex: this.deviceSkHex, message: rSigBody });
      const rebindMsg = te.encode(
        JSON.stringify({
          v: 1,
          scope: "service-v1",
          mode: "rebind",
          position,
          openId: newOpenId,
          streamId,
          offerKey: route.offerKey,
          generation: route.generation,
          revision: route.revision,
          purpose,
          callerGrant,
          caller: this.self,
          sigHex: String(rSig.sigHex ?? ""),
        }),
      );
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          clearTimeout(timer);
          newLeg.close();
          reject(new TandemError("cancelled", "Stream cancelled"));
        };
        const timer = setTimeout(() => {
          newLeg.close();
          reject(new TandemError("unavailable", "Rebind timeout"));
        }, this.policy.connectTimeoutMs);
        abort.addEventListener("abort", cancel, { once: true });
        newLeg.setHandlers(
          (frame) => {
            clearTimeout(timer);
            abort.removeEventListener("abort", cancel);
            try {
              const resp = JSON.parse(td.decode(frame)) as { ok?: boolean; code?: string; proof?: string };
              if (
                resp.ok &&
                epoch === this.adaptive.epoch &&
                stream.continuation()?.rx === position.rx &&
                this.lib.cryptoOp({
                  op: "verify",
                  pkHex: route.offerKey.deviceId,
                  message: `${rSigBody}|ready`,
                  sigHex: resp.proof,
                }).valid
              ) {
                newLeg.pauseFrames();
                resolve();
              } else {
                newLeg.close();
                reject(new TandemError((resp.code as OpenErrorCode) ?? "denied", "Route switch rejected"));
              }
            } catch {
              newLeg.close();
              reject(new TandemError("unavailable", "Malformed rebind reply"));
            }
          },
          (r) => {
            clearTimeout(timer);
            reject(new TandemError("unavailable", `Rebind closed: ${r}`));
          },
        );
        if (this.adaptive.choice(rebindRoute)?.candidate) {
          const sealed = this.lib.cryptoOp({
            op: "seal",
            pkHex: route.offerKey.deviceId,
            message: td.decode(rebindMsg),
          });
          if (!sealed.ok) return cancel();
          newLeg.send(hexToBytes(String(sealed.cipherHex)));
        } else newLeg.send(rebindMsg);
      });
      return { leg: newLeg, route: rebindRoute };
    };

    const stream: TandemStream = new TandemStream({
      lib: this.lib,
      streamId,
      peer: peerPrincipal,
      route,
      txKey: hexToBytes(String(kx.txHex)),
      rxKey: hexToBytes(String(kx.rxHex)),
      leg,
      onObserve: (ev) => {
        if (ev.kind === "closed" && ev.routeRef === route.routeRef) {
          if (
            ev.reason === "closed" &&
            ev.goodputBps !== undefined &&
            this.adaptive.choice(route)?.intent.direction !== "send"
          ) {
            this.recordRouteFeedback(route, { goodputBps: ev.goodputBps });
          } else if (ev.reason === "delivery_unknown" || ev.reason === "transportFailedBeforeDispatch")
            this.recordRouteFeedback(route, { failed: true });
        }
        this.recordObserve(ev);
      },
      rebindFn: reply.resume === 2 ? rebindFn : undefined,
      onClosed: () => {
        if (this.activeStreams.get(streamId) === stream) {
          this.activeStreams.delete(streamId);
        }
      },
    });
    this.activeStreams.set(streamId, stream);
    this.adaptive.associate(route, stream.route);

    const handshakeMs = Math.max(0, Date.now() - startMs);
    const sample = { setupMs: Math.max(0, setupMs), rttMs: Math.max(1, Date.now() - sentAt), failed: false };
    this.recordRouteFeedback(route, sample);
    const chosen = this.adaptive.choice(route);
    if (chosen && this.policy.routingMode !== "off" && this.capabilities & 64n) {
      this.recordObserve({
        kind: "route_evaluated",
        streamId,
        attemptRef: openId,
        service: route.offerKey.service,
        path: route.path,
        routeRef: route.routeRef,
        relayCount: route.relayCount,
        decision: "validated",
        reason: chosen.estimate.reason,
        goal: chosen.intent.goal,
        candidateCount: chosen.count,
        sampleAgeMs: 0,
        confidence: Math.min(1, chosen.estimate.confidence + 1 / 3),
        setupMs: sample.setupMs,
        rttMs: sample.rttMs,
      });
    }
    this.recordPathObservation(route.offerKey, route.path, route.endpoint, {
      latencyMs: handshakeMs,
      failureRateMilli: 0,
      stable: true,
      recentSuccess: true,
    });
    this.recordObserve({
      kind: "ready",
      streamId,
      service: route.offerKey.service,
      nodeAlias: route.offerKey.instanceId,
      path: route.path,
      handshakeMs,
      reason: "ready",
    });
    return stream;
  }

  /**
   * T4 Bounded Multi-Path Open: probes candidate routes in priority order with bounded parallelism
   * (`maxParallelProbes`, staggered Happy Eyeballs), zero business payload before `ready`, automatic
   * pre-dispatch failover on `transportFailedBeforeDispatch`, and immediate stop on `denied`/`revoked`/`cancelled`.
   */
  async openRoutes(
    routes: readonly Route[],
    purpose: string,
    callerGrant: string,
    signal?: AbortSignal,
  ): Promise<TandemStream> {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    if (signal?.aborted) throw new TandemError("cancelled", "Call cancelled before open");
    if (routes.length === 0) throw new TandemError("unavailable", "No candidate routes provided");
    if (routes.length === 1 || this.policy.maxParallelProbes <= 1) {
      let lastErr: unknown;
      for (const route of routes) {
        try {
          return await this.open(route, purpose, callerGrant, signal);
        } catch (err) {
          lastErr = err;
          if (err instanceof TandemError && err.code === "transportFailedBeforeDispatch") {
            continue;
          }
          throw err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new TandemError("unavailable", "All candidate routes failed");
    }

    const maxParallel = Math.max(1, Math.min(this.policy.maxParallelProbes, routes.length));
    const staggerMs = Math.min(250, Math.max(40, Math.floor(this.policy.connectTimeoutMs / 3)));

    return await new Promise<TandemStream>((resolve, reject) => {
      let settled = false;
      let nextIdx = 0;
      let inFlight = 0;
      let lastErr: unknown = new TandemError("unavailable", "All candidate routes failed");
      const controllers = new Set<AbortController>();
      let staggerTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanupAll = (winnerAc?: AbortController) => {
        if (staggerTimer) {
          clearTimeout(staggerTimer);
          staggerTimer = undefined;
        }
        signal?.removeEventListener("abort", onOuterAbort);
        for (const ac of controllers) {
          if (ac !== winnerAc) {
            try { ac.abort(); } catch {}
          }
        }
        controllers.clear();
      };

      const finishReject = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanupAll();
        reject(err instanceof Error ? err : new TandemError("unavailable", String(err)));
      };

      const onOuterAbort = () => finishReject(new TandemError("cancelled", "Call cancelled during open"));
      signal?.addEventListener("abort", onOuterAbort, { once: true });

      const scheduleStagger = () => {
        if (staggerTimer) {
          clearTimeout(staggerTimer);
          staggerTimer = undefined;
        }
        if (settled || nextIdx >= routes.length || inFlight >= maxParallel) return;
        staggerTimer = setTimeout(() => {
          staggerTimer = undefined;
          if (!settled && nextIdx < routes.length && inFlight < maxParallel) {
            launchNext();
          }
        }, staggerMs);
      };

      const launchNext = () => {
        if (settled || nextIdx >= routes.length || inFlight >= maxParallel) return;
        const route = routes[nextIdx++]!;
        const ac = new AbortController();
        controllers.add(ac);
        inFlight += 1;
        scheduleStagger();

        this.open(route, purpose, callerGrant, ac.signal).then(
          (stream) => {
            inFlight -= 1;
            controllers.delete(ac);
            if (settled) {
              stream.close().catch(() => {});
              return;
            }
            settled = true;
            cleanupAll(ac);
            resolve(stream);
          },
          (err) => {
            inFlight -= 1;
            controllers.delete(ac);
            if (settled) return;
            const isPreDispatch = err instanceof TandemError && err.code === "transportFailedBeforeDispatch";
            if (!isPreDispatch) {
              // T4: denied / revoked / cancelled / stale_offer / unsupported MUST stop immediately!
              finishReject(err);
              return;
            }
            lastErr = err;
            if (nextIdx < routes.length) {
              launchNext();
            } else if (inFlight === 0) {
              finishReject(lastErr);
            }
          },
        );
      };

      launchNext();
    });
  }

  private handleIncomingLeg(
    leg: FramedLeg,
    incomingPath: RoutePath,
    expected?: { deviceId: string; instanceId: string },
    ticket?: Ticket,
  ): void {
    const epoch = this.adaptive.epoch;
    leg.setHandlers(
      (firstFrame) => {
        if (this.closed) {
          leg.close();
          return;
        }
        let msg: {
          v?: number;
          scope?: string;
          mode?: string;
          openId?: string;
          streamId?: string;
          offerKey?: OfferKey;
          generation?: number;
          revision?: string;
          purpose?: string;
          callerGrant?: string;
          caller?: Principal;
          ephPkHex?: string;
          sigHex?: string;
          browserMode?: boolean;
          position?: { tx: string; rx: string };
        };
        try {
          if (ticket) {
            if (epoch !== this.adaptive.epoch || ticket.permit.expiry <= Date.now() || !this.announcement().allowed)
              return leg.close();
            const opened = this.lib.cryptoOp({
              op: "unseal",
              skHex: this.deviceSkHex,
              cipherHex: bytesToHex(firstFrame),
            });
            if (!opened.ok) return leg.close();
            msg = JSON.parse(String(opened.plaintext));
            if (
              !msg.offerKey ||
              canonicalOfferKey(msg.offerKey) !== canonicalOfferKey(ticket.permit.key) ||
              msg.generation !== ticket.permit.generation ||
              msg.revision !== ticket.permit.revision
            )
              return leg.close();
          } else {
            const parsed = JSON.parse(td.decode(firstFrame));
            if (parsed?.scope === "relaySet/1") {
              if (incomingPath === "relay") {
                const path = parsed.permit?.path;
                if (epoch !== this.adaptive.epoch || !this.announcement().allowed || !expected ||
                    parsed.permit?.coordinatorIngress !== true || path?.length !== 3 ||
                    parsed.from !== 0 || parsed.cursor !== 1 || path[0].deviceId !== expected.deviceId ||
                    path[0].instanceId !== expected.instanceId) return leg.close();
              }
              return this.transit.accept(leg, parsed);
            }
            msg = parsed;
          }
        } catch {
          leg.close();
          return;
        }

        const rejectOpen = (code: OpenErrorCode, reason: string) => {
          leg.send(te.encode(JSON.stringify({ ok: false, code, reason })));
          leg.close();
        };

        if (msg.v !== 1 || msg.scope !== "service-v1" || !msg.caller || !msg.offerKey || !msg.streamId || !msg.openId) {
          return rejectOpen("unsupported", "invalid_service_v1_envelope");
        }

        // Strict target-side verification (runs on ALL paths including local!)
        if (expected && (expected.deviceId !== msg.caller.deviceId || expected.instanceId !== msg.caller.instanceId)) {
          leg.close();
          return;
        }
        if (this.revokedDevices.has(msg.caller.deviceId) || this.revokedDevices.has(this.devicePkHex) || this.selfRevoked) {
          return rejectOpen("revoked", "device_revoked");
        }
        if (this.membershipExpiresAt > 0 && Date.now() >= this.membershipExpiresAt) {
          this.handleMembershipExpired();
          return rejectOpen("denied", "membership_expired");
        }
        if (!this.isAuthenticatedActive()) {
          return rejectOpen("denied", "target_not_authenticated");
        }
        if (incomingPath === "relay" && !this.policy.allowRelay) {
          return rejectOpen("denied", "relay_disabled");
        }
        if (
          msg.caller.issuerId !== this.profile.issuerId ||
          msg.caller.accountId !== this.accountId ||
          msg.caller.networkId !== this.networkId ||
          msg.caller.appId !== this.appId
        ) {
          return rejectOpen("denied", "cross_scope_or_cross_app_denied");
        }
        const grantCheck = this.lib.cryptoOp({
          op: "verify_app_grant",
          issuerId: this.profile.issuerId,
          grant: msg.callerGrant ?? "",
          accountId: this.accountId,
          networkId: this.networkId,
          appId: this.appId,
          deviceId: msg.caller.deviceId,
          instanceId: msg.caller.instanceId,
          epoch: 1,
          nowMs: Date.now(),
        });
        if (!grantCheck.ok || !grantCheck.valid) {
          return rejectOpen("denied", "invalid_app_grant");
        }

        const canonical = canonicalOfferKey(msg.offerKey);

        // Replay protection on openId (bounded cache)
        const nowMs = Date.now();
        const prevOpenExp = this.seenOpenIds.get(msg.openId);
        if (prevOpenExp !== undefined && prevOpenExp > nowMs) {
          return rejectOpen("denied", "open_id_replayed");
        }
        if (this.seenOpenIds.size >= MAX_SEEN_OPEN_IDS) {
          for (const [k, exp] of this.seenOpenIds.entries()) {
            if (exp <= nowMs) this.seenOpenIds.delete(k);
          }
          while (this.seenOpenIds.size >= MAX_SEEN_OPEN_IDS) {
            const oldest = this.seenOpenIds.keys().next().value;
            if (oldest === undefined) break;
            this.seenOpenIds.delete(oldest);
          }
        }
        this.seenOpenIds.set(msg.openId, nowMs + 120_000);

        // Seamless mid-stream route switch (`rebind`)
        if (msg.mode === "rebind") {
          const existing = this.activeStreams.get(msg.streamId);
          if (
            !existing ||
            existing.isClosed ||
            existing.peer.deviceId !== msg.caller.deviceId ||
            existing.peer.instanceId !== msg.caller.instanceId ||
            canonicalOfferKey(existing.route.offerKey) !== canonical
          ) {
            return rejectOpen("denied", "stream_not_found");
          }
          const position = existing.continuation();
          const service = this.published.get(`${msg.offerKey.service}|${msg.offerKey.offerId}`);
          if (
            !service ||
            service.withdrawn ||
            service.offer.expiresAt <= nowMs ||
            service.offer.generation !== msg.generation ||
            service.offer.revision !== msg.revision ||
            !position ||
            position.rx !== msg.position?.tx ||
            position.tx !== msg.position?.rx
          )
            return rejectOpen("denied", "unconfirmed_position");
          const rSigBody = `Tandem/service-v1/rebind/2|${msg.openId}|${msg.streamId}|${canonical}|${position.rx}|${position.tx}`;
          const v = this.lib.cryptoOp({
            op: "verify",
            pkHex: msg.caller.deviceId,
            message: rSigBody,
            sigHex: msg.sigHex ?? "",
          });
          if (!v.ok || !v.valid) return rejectOpen("denied", "invalid_rebind_sig");
          const proof = this.signAuthMessage(`${rSigBody}|ready`);
          leg.send(te.encode(JSON.stringify({ ok: true, streamId: msg.streamId, proof })));
          existing.attachNewLeg(leg, incomingPath, {
            ...existing.route,
            path: incomingPath,
            relayCount: ticket ? ((ticket.permit.path.length - 2) as 1 | 2) : incomingPath === "relay" ? 1 : 0,
          });
          return;
        }

        if (msg.mode !== "open") {
          return rejectOpen("unsupported", "invalid_mode");
        }
        if (this.activeStreams.has(msg.streamId)) {
          return rejectOpen("denied", "duplicate_stream_id");
        }

        // ALWAYS verify caller Ed25519 signature (no browserMode signature bypass!)
        const signBody = `Tandem/service-v1|${msg.openId}|${msg.streamId}|${canonical}|${msg.generation}|${msg.revision}|${msg.purpose ?? ""}|${msg.ephPkHex ?? ""}`;
        const sigOk = this.lib.cryptoOp({
          op: "verify",
          pkHex: msg.caller.deviceId,
          message: signBody,
          sigHex: msg.sigHex ?? "",
        });
        if (!sigOk.ok || !sigOk.valid) {
          return rejectOpen("denied", "invalid_caller_signature");
        }

        // Find matching published service lease and check exact OfferKey/generation/revision/expiry/policy
        const pub = this.published.get(`${msg.offerKey.service}|${msg.offerKey.offerId}`);
        if (!pub || pub.withdrawn) {
          return rejectOpen("stale_offer", "service_not_published");
        }
        if (canonicalOfferKey(pub.offer.key) !== canonical) {
          return rejectOpen("denied", "offer_key_mismatch");
        }
        if (pub.offer.expiresAt <= Date.now()) {
          return rejectOpen("stale_offer", "offer_expired");
        }
        if (pub.offer.generation !== msg.generation || pub.offer.revision !== msg.revision) {
          return rejectOpen("stale_offer", "generation_or_revision_mismatch");
        }
        if (
          this.policy.authorizeOpen &&
          !this.policy.authorizeOpen({
            principal: msg.caller,
            service: msg.offerKey.service,
            purpose: msg.purpose ?? "",
          })
        ) {
          return rejectOpen("denied", "local_policy_rejected");
        }
        if (
          this.closed ||
          !this.isAuthenticatedActive() ||
          this.revokedDevices.has(msg.caller.deviceId) ||
          (incomingPath === "relay" && (epoch !== this.adaptive.epoch || !this.announcement().allowed))
        ) {
          return rejectOpen("denied", "policy_changed");
        }

        // Derive X25519 session keys & sign `ready`
        const eph = this.lib.cryptoOp({ op: "ephemeral" });
        if (!eph.ok) return rejectOpen("internal", "ephemeral_failed");
        const ephPkHex = String(eph.pkHex);
        const ephSkHex = String(eph.skHex);
        const kx = this.lib.cryptoOp({
          op: "derive_session_keys",
          client: false,
          pkHex: ephPkHex,
          skHex: ephSkHex,
          peerPkHex: String(msg.ephPkHex ?? ""),
        });
        if (!kx.ok) return rejectOpen("denied", "kx_failed");

        const replyBody = `Tandem/service-v1/ready|${msg.openId}|${msg.streamId}|${canonical}|${msg.generation}|${msg.revision}|${msg.ephPkHex ?? ""}|${ephPkHex}`;
        const replySig = this.lib.cryptoOp({ op: "sign", skHex: this.deviceSkHex, message: replyBody });
        if (!replySig.ok) return rejectOpen("internal", "sign_failed");

        const route: Route = {
          offerKey: pub.offer.key,
          generation: pub.offer.generation,
          revision: pub.offer.revision,
          path: incomingPath,
          relayCount: ticket ? ((ticket.permit.path.length - 2) as 1 | 2) : incomingPath === "relay" ? 1 : 0,
          endpoint: "",
          observedAt: Date.now(),
          expiresAt: pub.offer.expiresAt,
          latencyMs: 0,
          failureRateMilli: 0,
          loadMilli: 0,
          stable: true,
        };

        const stream = new TandemStream({
          lib: this.lib,
          streamId: msg.streamId,
          peer: msg.caller,
          route,
          txKey: hexToBytes(String(kx.txHex)),
          rxKey: hexToBytes(String(kx.rxHex)),
          leg,
          onObserve: (ev) => this.recordObserve(ev),
          onClosed: () => this.activeStreams.delete(msg.streamId!),
        });
        this.activeStreams.set(msg.streamId, stream);

        // Send `ready` BEFORE invoking business handler
        leg.send(
          te.encode(
            JSON.stringify({
              ok: true,
              openId: msg.openId,
              resume: 2,
              streamId: msg.streamId,
              instanceId: this.profile.instanceId,
              generation: pub.offer.generation,
              revision: pub.offer.revision,
              ephPkHex,
              sigHex: String(replySig.sigHex),
            }),
          ),
        );

        Promise.resolve(
          pub.handler(stream, {
            principal: msg.caller,
            purpose: msg.purpose ?? "",
            openId: msg.openId,
          }),
        ).catch(() => stream.cancel("handler_error"));
      },
      () => {},
    );
  }

  private readonly observers = new Set<(ev?: ObserveEvent) => void>();
  private readonly diagnosticQueue: ObserveEvent[] = [];
  private sequence = 0;
  private recordObserve(ev: Partial<ObserveEvent>): void {
    if (this.closed) return;
    try {
      const event: ObserveEvent = {
        ...ev,
        seq: ++this.sequence,
        kind: ev.kind ?? "selected",
        streamId: diagnosticText(ev.streamId),
        service: diagnosticText(ev.service),
        nodeAlias: ev.nodeAlias ? this.adaptive.nodeAlias(ev.nodeAlias) : "",
        reason: diagnosticText(ev.reason),
        handshakeMs: ev.handshakeMs ?? 0,
        path: ev.path ?? "",
        oldPath: ev.oldPath ?? "",
        appBytesTx: ev.appBytesTx ?? 0,
        appBytesRx: ev.appBytesRx ?? 0,
        wireBytesTx: ev.wireBytesTx ?? 0,
        wireBytesRx: ev.wireBytesRx ?? 0,
        retransmits: ev.retransmits ?? 0,
        queueDepth: ev.queueDepth ?? 0,
        atMs: Date.now(),
      };
      // The Bun host produces the event here. Keep one sanitized view for both
      // pull and push without a JSON/FFI round trip per observation.
      enqueueDiagnostic(this.diagnosticQueue, event);
      for (const push of this.observers) push(event);
    } catch {
      // ignore if shutting down
    }
  }

  drainObserveEvents(maxCount = 64): ObserveEvent[] {
    if (this.closed) return [];
    return this.diagnosticQueue.splice(0, maxCount || this.diagnosticQueue.length);
  }

  observe(): Subscription<ObserveEvent> {
    let closed = false;
    const queue: ObserveEvent[] = [];
    const waiting: Array<(value: IteratorResult<ObserveEvent>) => void> = [];
    const close = () => {
      closed = true;
      this.observers.delete(push);
      queue.length = 0;
      for (const resolve of waiting.splice(0)) resolve({ done: true, value: undefined });
    };
    const push = (ev?: ObserveEvent) => {
      if (!ev) return close();
      const waiter = waiting.shift();
      if (waiter) return waiter({ value: { ...ev }, done: false });
      enqueueDiagnostic(queue, { ...ev });
    };
    if (!this.closed) this.observers.add(push);
    else closed = true;
    return {
      poll: () => queue.splice(0, 64),
      close,
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<ObserveEvent>> {
            if (closed) return { done: true, value: undefined };
            if (queue.length) return { done: false, value: queue.shift()! };
            return new Promise((resolve) => waiting.push(resolve));
          },
          async return() {
            close();
            return { done: true as const, value: undefined };
          },
        };
      },
    };
  }

  /** Re-entrant close: stops all streams, leases, sockets, and releases native handle with zero further callbacks. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const push of this.observers) push();
    this.diagnosticQueue.length = 0;
    this.invalidateRoutes();
    this.stopTimers();
    this.stopAllLeaseRenewTimers();
    for (const s of this.activeStreams.values()) {
      await s.close();
    }
    this.activeStreams.clear();
    this.published.clear();
    for (const sub of this.watchSubscribers) sub.close();
    this.stopDirectListeners();
    this.closeRealtimeConnections();
    this.lib.networkClose(this.netHandle);
  }
}

export const Tandem = {
  open: TandemNetwork.open,
};

// ---------------------------------------------------------------------------
// Yuri Swarm `contracts.ts` Adapter (`createYuriNetworkAdapter`)
// ---------------------------------------------------------------------------

export interface YuriOffer {
  id: string;
  service: string;
  instanceId: string;
  deviceId: string;
  revision: string;
  expiresAt: number;
  metadata: Record<string, unknown>;
}

export interface YuriCaller {
  principal: Principal;
  signal: AbortSignal;
}

export type YuriHandler = (request: Request, caller: YuriCaller) => Promise<Response>;

export interface YuriNetworkContract {
  self: Principal;
  list(service: string): readonly YuriOffer[];
  publish(service: string, metadata: Record<string, unknown>, handler: YuriHandler): () => void;
  request(eligible: readonly YuriOffer[], request: Request): Promise<Response>;
}

function parseOfferMetadata(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { raw };
  } catch {
    return { raw };
  }
}

async function readStreamAll(stream: TandemStream): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const c = await stream.read();
    if (c === null) break;
    chunks.push(c);
    total += c.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export function createYuriNetworkAdapter(
  network: TandemNetwork,
  options: { defaultMajor?: number; defaultPurpose?: string } = {},
): YuriNetworkContract {
  const major = options.defaultMajor ?? 1;
  const purpose = options.defaultPurpose ?? "yuri.http";
  const rawById = new Map<string, Offer>();

  const toYuriOffer = (o: Offer): YuriOffer => {
    const id = `${o.key.deviceId}:${o.key.instanceId}:${o.key.offerId}`;
    rawById.set(id, o);
    return {
      id,
      service: o.key.service,
      instanceId: o.key.instanceId,
      deviceId: o.key.deviceId,
      revision: o.revision,
      expiresAt: o.expiresAt,
      metadata: parseOfferMetadata(o.opaqueMetadata),
    };
  };

  return {
    get self() {
      return network.self;
    },

    list(service: string): readonly YuriOffer[] {
      return network.getCachedOffers(service).map(toYuriOffer);
    },

    publish(service: string, metadata: Record<string, unknown>, handler: YuriHandler): () => void {
      let withdrawn = false;
      let leasePromise: Promise<Lease> | null = null;
      leasePromise = network.publish(service, major, metadata, async (stream, caller) => {
        const ac = new AbortController();
        const rawBytes = await readStreamAll(stream);
        const envelope = JSON.parse(td.decode(rawBytes)) as {
          method: string;
          url: string;
          headers: Array<[string, string]>;
          bodyBase64?: string;
        };
        const bodyBytes = envelope.bodyBase64 ? Buffer.from(envelope.bodyBase64, "base64") : undefined;
        const req = new Request(envelope.url, {
          method: envelope.method,
          headers: envelope.headers,
          body: envelope.method === "GET" || envelope.method === "HEAD" ? undefined : bodyBytes,
        });
        const resp = await handler(req, { principal: caller.principal, signal: ac.signal });
        const respBuf = new Uint8Array(await resp.arrayBuffer());
        const respPayload = te.encode(
          JSON.stringify({
            status: resp.status,
            statusText: resp.statusText,
            headers: [...resp.headers.entries()],
            bodyBase64: Buffer.from(respBuf).toString("base64"),
          }),
        );
        await stream.write(respPayload);
        await stream.shutdownWrite();
      });

      // Kick off an immediate refresh so local list() sees the newly published offer promptly
      leasePromise.then(() => network.refreshOffers(service, major).catch(() => {})).catch(() => {});

      return () => {
        if (withdrawn) return;
        withdrawn = true;
        leasePromise?.then((l) => l.withdraw()).catch(() => {});
      };
    },

    async request(eligible: readonly YuriOffer[], request: Request): Promise<Response> {
      if (eligible.length === 0) {
        throw new TandemError("unavailable", "No eligible offers provided");
      }
      const rawOffers: Offer[] = [];
      for (const eo of eligible) {
        const found =
          rawById.get(eo.id) ??
          network.getCachedOffers(eo.service).find((o) => o.key.instanceId === eo.instanceId && o.key.deviceId === eo.deviceId);
        if (found) rawOffers.push(found);
      }
      if (rawOffers.length === 0) {
        throw new TandemError("unavailable", "No matching cached offers for eligible set");
      }

      const routes = network.select(rawOffers, { preferLocal: true, preferDirect: true });
      const bodyBytes =
        request.method === "GET" || request.method === "HEAD"
          ? new Uint8Array(0)
          : new Uint8Array(await request.arrayBuffer());
      const reqPayload = te.encode(
        JSON.stringify({
          method: request.method,
          url: request.url,
          headers: [...request.headers.entries()],
          bodyBase64: bodyBytes.byteLength > 0 ? Buffer.from(bodyBytes).toString("base64") : undefined,
        }),
      );

      const stream = await network.openRoutes(routes, purpose, network.currentAppGrant, request.signal);
      try {
        await stream.write(reqPayload);
        await stream.shutdownWrite();
        const respRaw = await readStreamAll(stream);
        const parsed = JSON.parse(td.decode(respRaw)) as {
          status: number;
          statusText?: string;
          headers?: Array<[string, string]>;
          bodyBase64?: string;
        };
        const respBody = parsed.bodyBase64 ? Buffer.from(parsed.bodyBase64, "base64") : new Uint8Array(0);
        await stream.close();
        return new Response(respBody, {
          status: parsed.status,
          statusText: parsed.statusText,
          headers: parsed.headers,
        });
      } catch (err) {
        await stream.close();
        throw err;
      }
    },
  };
}
