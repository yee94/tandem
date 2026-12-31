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
  directoryUrl: string;
  relayUrl?: string;
  issuerId: string;
  instanceId: string;
  displayName?: string;
  nativeLibPath?: string;
  directListenHost?: string;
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
// Framed Transport Abstraction (ordinary TCP socket or encrypted WS relay leg)
// ---------------------------------------------------------------------------

interface FramedLeg {
  send(frame: Uint8Array): void;
  close(): void;
  setHandlers(onFrame: (frame: Uint8Array) => void, onClose: (reason: string) => void): void;
}

const MAX_WIRE_FRAME_BYTES = 128 * 1024;
const MAX_TCP_BUFFER_BYTES = 512 * 1024;
const MAX_STREAM_INCOMING_QUEUE = 256;
const MAX_STREAM_MEDIA_FRAMES = 64;
const MAX_STREAM_INPUT_EVENTS = 256;
const MAX_WATCH_QUEUE = 128;
const MAX_SEEN_OPEN_IDS = 1024;

class TcpFramedLeg implements FramedLeg {
  private buf: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private onFrame?: (frame: Uint8Array) => void;
  private onClose?: (reason: string) => void;
  private queued: Uint8Array[] = [];
  private closed = false;
  private sock?: Socket<TcpLegCtx>;

  attach(sock: Socket<TcpLegCtx>): void {
    this.sock = sock;
  }

  feed(chunk: Uint8Array): void {
    if (this.closed) return;
    if (this.buf.byteLength + chunk.byteLength > MAX_TCP_BUFFER_BYTES) {
      this.close();
      this.onClose?.("buffer_overflow");
      return;
    }
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;
    while (this.buf.byteLength >= 4) {
      const view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
      const len = view.getUint32(0, true);
      if (len > MAX_WIRE_FRAME_BYTES) {
        this.close();
        this.onClose?.("frame_too_large");
        return;
      }
      if (this.buf.byteLength < 4 + len) break;
      const frame = this.buf.slice(4, 4 + len);
      this.buf = this.buf.slice(4 + len);
      if (this.onFrame) this.onFrame(frame);
      else if (this.queued.length < MAX_STREAM_INCOMING_QUEUE) this.queued.push(frame);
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
    while (this.queued.length > 0) {
      const next = this.queued.shift()!;
      onFrame(next);
    }
    if (this.closed) onClose("closed");
  }

  send(frame: Uint8Array): void {
    if (this.closed || !this.sock) return;
    const out = new Uint8Array(4 + frame.byteLength);
    new DataView(out.buffer).setUint32(0, frame.byteLength, true);
    out.set(frame, 4);
    this.sock.write(out);
  }

  isClosedForDial(): boolean {
    return this.closed;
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

class WsFramedLeg implements FramedLeg {
  private onFrame?: (frame: Uint8Array) => void;
  private onClose?: (reason: string) => void;
  private queued: Uint8Array[] = [];
  private closed = false;
  private readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (ev) => {
      if (this.closed) return;
      const raw =
        ev.data instanceof ArrayBuffer
          ? new Uint8Array(ev.data)
          : typeof ev.data === "string"
            ? new TextEncoder().encode(ev.data)
            : new Uint8Array(ev.data as ArrayBufferLike);
      if (this.onFrame) this.onFrame(raw);
      else this.queued.push(raw);
    });
    ws.addEventListener("close", () => {
      if (this.closed) return;
      this.closed = true;
      this.onClose?.("ws_closed");
    });
    ws.addEventListener("error", () => {
      if (this.closed) return;
      this.closed = true;
      this.onClose?.("ws_error");
    });
  }

  setHandlers(onFrame: (frame: Uint8Array) => void, onClose: (reason: string) => void): void {
    this.onFrame = onFrame;
    this.onClose = onClose;
    while (this.queued.length > 0) {
      onFrame(this.queued.shift()!);
    }
    if (this.closed) onClose("ws_closed");
  }

  send(frame: Uint8Array): void {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(frame);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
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
  private readonly rebindFn?: (newPath: RoutePath) => Promise<FramedLeg>;
  private readonly onObserve: (ev: Partial<ObserveEvent>) => void;
  private readonly onClosed?: () => void;

  private leg: FramedLeg;
  private txSeq = 1n;
  private lastDeliveredRxSeq = 0n;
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
    rebindFn?: (newPath: RoutePath) => Promise<FramedLeg>;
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
  attachNewLeg(newLeg: FramedLeg, newPath: RoutePath): void {
    const oldLeg = this.leg;
    const oldPath = this.route.path;
    this.leg = newLeg;
    this.route = { ...this.route, path: newPath };
    this.lib.streamOp(this.streamHandle, { op: "switch_route", newPath });
    this.bindLeg(newLeg);
    // Detach old leg quietly so its close does NOT trigger a transport drop on the active stream
    oldLeg.setHandlers(() => {}, () => {});
    oldLeg.close();
    this.onObserve({
      kind: "route_changed",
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
          this.lib.mediaPushShard(this.mediaHandle, opened.seq, opened.payload, BigInt(Date.now()) * 1_000_000n);
          const frame = this.lib.mediaTakeFrame(this.mediaHandle, BigInt(Date.now()) * 1_000_000n);
          if (frame) {
            if (this.mediaFrames.length >= MAX_STREAM_MEDIA_FRAMES) this.mediaFrames.shift();
            this.mediaFrames.push(frame);
          }
          return;
        }
        if (opened.kind === TDP2_INPUT) {
          const evs = this.lib.mediaReceiveInput(this.mediaHandle, opened.seq, opened.payload, BigInt(Date.now()) * 1_000_000n);
          for (const e of evs) {
            if (this.inputEvents.length >= MAX_STREAM_INPUT_EVENTS) this.inputEvents.shift();
            this.inputEvents.push(e);
          }
          return;
        }
        // Strict monotonic sequence deduplication across route switches!
        if (opened.seq <= this.lastDeliveredRxSeq) return;
        this.lastDeliveredRxSeq = opened.seq;
        if (opened.kind === TDP2_DATA) {
          this.appBytesRx += opened.payload.byteLength;
          this.pushIncoming(opened.payload);
        } else if (opened.kind === TDP2_FIN) {
          this.remoteFin = true;
          this.pushIncoming(null);
        } else if (opened.kind === TDP2_RESET) {
          const reason = td.decode(opened.payload) || "reset";
          this.handleTransportDrop(reason);
        }
      },
      (reason) => {
        if (this.closed || this.switching || leg !== this.leg) return;
        if (this.remoteFin) return;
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
      if (item === null) {
        this.incomingQueue[this.incomingQueue.length - 1] = null;
      } else {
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
    const laneId = LANE_MAP[lane];
    const seq = this.txSeq;
    const rc = this.lib.streamEnqueueLane(this.streamHandle, laneId, seq, data);
    if (rc === TANDEM_STATUS.ERR_WOULD_BLOCK) {
      throw new TandemError("would_block", `Lane '${lane}' send budget full (backpressure)`);
    }
    this.txSeq += 1n;

    // Drain priority-ordered packets from Blood multi-lane scheduler
    while (true) {
      const pkt = this.lib.streamDequeueLane(this.streamHandle);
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
    this.localFin = true;
    const wire = this.lib.sealFrame(this.txKey, TDP2_FIN, 1, this.txSeq++, new Uint8Array(0));
    this.wireBytesTx += wire.byteLength;
    this.leg.send(wire);
  }

  async switchRoute(newPath: RoutePath): Promise<boolean> {
    if (this.closed || !this.rebindFn) return false;
    this.switching = true;
    try {
      const newLeg = await this.rebindFn(newPath);
      this.attachNewLeg(newLeg, newPath);
      return true;
    } finally {
      this.switching = false;
    }
  }

  async sendMediaFrame(frame: Uint8Array, seq: number): Promise<void> {
    if (this.closed) throw new TandemError("cancelled", "Stream is closed");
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
    this.leg.close();
    this.onObserve({
      kind: "closed",
      streamId: this.streamId,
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
  private readonly lib: TandemNativeLibrary;
  private readonly appId: string;
  private readonly profile: NetworkProfile;
  private readonly keyStore: KeyStore;
  private readonly policy: Required<
    Pick<
      NetworkPolicy,
      "allowLocal" | "allowLan" | "allowIpv6" | "allowUdp" | "allowRelay" | "allowOfflineDirect" | "offlineGrantTtlMs" | "maxParallelProbes" | "connectTimeoutMs"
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
  private relayHostWs?: WebSocket;
  private eventWs?: WebSocket;
  private connectedAuthKey = "";

  private readonly published = new Map<string, PublishedService>();
  private readonly activeStreams = new Map<string, TandemStream>();
  private readonly revokedDevices = new Set<string>();
  private readonly seenOpenIds = new Map<string, number>();
  private readonly cachedOffersByService = new Map<string, Offer[]>();
  private readonly watchSubscribers = new Set<{ service: string; major: number; push: (ev: WatchEvent) => void }>();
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
    const lib = getNativeLibrary(profile.nativeLibPath);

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

  private get relayUrl(): string {
    if (this.profile.relayUrl) return this.profile.relayUrl;
    const u = new URL(this.profile.directoryUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/v1/relay/service-v1";
    return u.toString();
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
      eps.push({ path: "relay", address: this.relayUrl });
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
    this.lib.networkOp(this.netHandle, { op: "network_changed" });
    if (!this.isAuthenticatedActive()) return;
    const changed = this.syncDirectListeners();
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

    if (!this.isAuthenticatedActive()) return;
    const directChanged = this.syncDirectListeners();
    if (!this.policy.allowRelay && prevRelay) {
      const rws = this.relayHostWs;
      this.relayHostWs = undefined;
      if (rws) {
        try { rws.close(); } catch {}
      }
      for (const s of this.activeStreams.values()) {
        if (s.route.path === "relay") {
          s.cancel("relay_disabled").catch(() => {});
        }
      }
    } else if (this.policy.allowRelay && !prevRelay) {
      await this.connectRelayHost();
    }
    if (directChanged) {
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
          port: 0,
          socket: {
            open: (sock) => {
              const leg = new TcpFramedLeg();
              leg.attach(sock);
              sock.data = { leg };
              this.handleIncomingLeg(leg, pathKind);
            },
            data: (sock, data) => {
              sock.data.leg.feed(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            },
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
    this.connectedAuthKey = "";
    const rws = this.relayHostWs;
    this.relayHostWs = undefined;
    if (rws) {
      try { rws.close(); } catch {}
    }
    const ews = this.eventWs;
    this.eventWs = undefined;
    if (ews) {
      try { ews.close(); } catch {}
    }
  }

  private async ensureAuthenticatedRealtimeConnections(): Promise<void> {
    if (this.closed || !this.accountId || !this.networkId || !this.appGrant) return;
    const authKey = `${this.accountId}|${this.networkId}|${this.appId}|${this.appGrant}`;
    const relayAlive =
      !this.policy.allowRelay ||
      (this.relayHostWs !== undefined &&
        (this.relayHostWs.readyState === WebSocket.OPEN || this.relayHostWs.readyState === WebSocket.CONNECTING));
    const eventsAlive =
      this.eventWs !== undefined &&
      (this.eventWs.readyState === WebSocket.OPEN || this.eventWs.readyState === WebSocket.CONNECTING);
    if (this.connectedAuthKey === authKey && relayAlive && eventsAlive) {
      return;
    }
    this.closeRealtimeConnections();
    this.connectedAuthKey = authKey;
    const tasks: Promise<void>[] = [];
    if (this.policy.allowRelay) {
      tasks.push(this.connectRelayHost());
    }
    tasks.push(this.connectEventStream());
    await Promise.all(tasks);
  }

  private async connectRelayHost(): Promise<void> {
    if (this.closed || !this.accountId || !this.networkId || !this.appGrant) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, Math.min(this.policy.connectTimeoutMs, 3_000));
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.relayUrl);
      } catch {
        done();
        return;
      }
      this.relayHostWs = ws;
      ws.addEventListener("open", () => {
        if (this.closed || this.relayHostWs !== ws) {
          try { ws.close(); } catch {}
          done();
          return;
        }
        try {
          ws.send(this.buildWsAuthFrame("host"));
        } catch {
          done();
        }
      });
      ws.addEventListener("error", done, { once: true });
      ws.addEventListener("close", (ev) => {
        if (ev.code === 4003) {
          this.handleSelfRevokedLocal();
        }
        done();
      }, { once: true });
      ws.addEventListener("message", (ev) => {
        if (this.closed || typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as { type?: string; sessionId?: string };
          if (msg.type === "auth_ok") {
            done();
          } else if (msg.type === "incoming_relay" && msg.sessionId) {
            this.acceptRelaySession(msg.sessionId);
          }
        } catch {
          // ignore
        }
      });
    });
  }

  private acceptRelaySession(sessionId: string): void {
    if (this.closed || !this.accountId || !this.networkId || !this.appGrant) return;
    const ws = new WebSocket(this.relayUrl);
    ws.binaryType = "arraybuffer";
    let matched = false;
    let leg: WsFramedLeg | null = null;
    ws.addEventListener("open", () => {
      if (this.closed) {
        try { ws.close(); } catch {}
        return;
      }
      try {
        ws.send(this.buildWsAuthFrame("accept", { sessionId }));
      } catch {
        try { ws.close(); } catch {}
      }
    });
    ws.addEventListener("message", (ev) => {
      if (matched) return;
      const bytes =
        ev.data instanceof ArrayBuffer
          ? new Uint8Array(ev.data)
          : new Uint8Array(ev.data as ArrayBufferLike);
      if (bytes.byteLength === 1 && bytes[0] === 49) {
        matched = true;
        leg = new WsFramedLeg(ws);
        this.handleIncomingLeg(leg, "relay");
      }
    });
  }

  private handleSelfRevokedLocal(): void {
    this.selfRevoked = true;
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
          try { ws.close(); } catch {}
          done();
          return;
        }
        try {
          ws.send(this.buildWsAuthFrame("events"));
        } catch {
          done();
        }
      });
      ws.addEventListener("error", done, { once: true });
      ws.addEventListener("close", (ev) => {
        if (ev.code === 4003) {
          this.handleSelfRevokedLocal();
        }
        done();
      }, { once: true });
      ws.addEventListener("message", (ev) => {
        if (this.closed || typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            accountId?: string;
            revokedDeviceId?: string;
            membershipEpoch?: number;
          };
          if (msg.type === "auth_ok") {
            done();
            return;
          }
          if (msg.type === "revoked" && msg.revokedDeviceId) {
            if (msg.accountId && msg.accountId !== this.accountId) return;
            this.revokedDevices.add(msg.revokedDeviceId);
            if (typeof msg.membershipEpoch === "number" && msg.membershipEpoch > this.membershipEpoch) {
              this.membershipEpoch = msg.membershipEpoch;
            }
            // Immediately drop revoked device's cached offers
            for (const [svc, offers] of this.cachedOffersByService.entries()) {
              this.cachedOffersByService.set(
                svc,
                offers.filter((o) => o.key.deviceId !== msg.revokedDeviceId),
              );
            }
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
            for (const sub of this.watchSubscribers) {
              this.refreshOffers(sub.service, sub.major).catch(() => {});
            }
          }
        } catch {
          // ignore
        }
      });
    });
  }

  private async postDir(req: Record<string, unknown>): Promise<Record<string, unknown>> {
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
      this.membershipEpoch = Number(out.membership_epoch ?? this.membershipEpoch);
      for (const [svc, offers] of this.cachedOffersByService.entries()) {
        this.cachedOffersByService.set(
          svc,
          offers.filter((o) => o.key.deviceId !== params.targetDeviceId),
        );
      }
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
        if (!res.ok) throw new TandemError((res.error as OpenErrorCode) ?? "stale_offer", `lease.renew failed: ${String(res.error)}`);
        entry.offer.expiresAt = newExpiresAt;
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

  /** Fetch a fixed-cutpoint paginated snapshot via Blood WatchView (never wipes old view on mid-page disconnect!). */
  async refreshOffers(service: string, major = 1, pageSize = 32): Promise<readonly Offer[]> {
    let page = 0;
    let snapshotId = "";
    let lastRes: Record<string, unknown> = {};
    try {
      while (true) {
        const snap = await this.postDir({
          op: "snapshot",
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
        if (!snap.ok) {
          this.lib.networkOp(this.netHandle, { op: "watch_abort_snapshot", reason: String(snap.error ?? "disconnected") });
          throw new TandemError((snap.error as OpenErrorCode) ?? "unavailable", `snapshot failed: ${String(snap.error)}`);
        }
        snapshotId = String(snap.snapshotId ?? "");
        lastRes = this.lib.networkOp(this.netHandle, { op: "watch_apply_snapshot", snapshotPage: snap });
        if (!snap.next) break;
        page += 1;
      }
    } catch (err) {
      this.lib.networkOp(this.netHandle, { op: "watch_abort_snapshot", reason: "disconnected" });
      throw err;
    }
    const offers = ((lastRes.offers as Offer[]) ?? []).filter((o) => !this.revokedDevices.has(o.key.deviceId));
    this.cachedOffersByService.set(service, offers);
    return offers;
  }

  async listOffers(service: string, major = 1): Promise<readonly Offer[]> {
    try {
      return await this.refreshOffers(service, major);
    } catch {
      return this.cachedOffersByService.get(service) ?? [];
    }
  }

  getCachedOffers(service: string): readonly Offer[] {
    return (this.cachedOffersByService.get(service) ?? []).filter((o) => !this.revokedDevices.has(o.key.deviceId));
  }

  watch(service: string, major = 1): Subscription<WatchEvent> {
    const queue: WatchEvent[] = [];
    const waiters: Array<(ev: WatchEvent | null) => void> = [];
    let closed = false;

    const push = (ev: WatchEvent) => {
      if (closed) return;
      const w = waiters.shift();
      if (w) w(ev);
      else {
        if (queue.length >= MAX_WATCH_QUEUE) queue.shift();
        queue.push(ev);
      }
    };

    const subEntry = { service, major, push };
    this.watchSubscribers.add(subEntry);

    this.refreshOffers(service, major)
      .then((items) => {
        push({ type: "snapshot", snapshotId: `snap-${Date.now()}`, items, cursor: Date.now() });
      })
      .catch(() => {
        push({ type: "stale", lastCursor: 0, reason: "disconnected" });
      });

    return {
      poll() {
        return queue.splice(0, queue.length);
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.watchSubscribers.delete(subEntry);
        while (waiters.length > 0) waiters.shift()!(null);
      },
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<WatchEvent>> {
            if (queue.length > 0) return { value: queue.shift()!, done: false };
            if (closed) return { value: undefined as unknown as WatchEvent, done: true };
            const ev = await new Promise<WatchEvent | null>((resolve) => waiters.push(resolve));
            if (ev === null) return { value: undefined as unknown as WatchEvent, done: true };
            return { value: ev, done: false };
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

  select(
    eligibleOffers: readonly Offer[],
    options: { preferLocal?: boolean; preferDirect?: boolean; affinity?: string } = {},
  ): Route[] {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    const filtered: Offer[] = [];
    for (const o of eligibleOffers) {
      if (this.revokedDevices.has(o.key.deviceId)) continue;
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
      allowRelay: this.policy.allowRelay,
      nowMs: Date.now(),
    });
    if (!res.ok) {
      throw new TandemError((res.error as OpenErrorCode) ?? "unavailable", `No eligible route available`);
    }
    const routes = (res.routes as Route[]) ?? [];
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

  private async dialLeg(route: Route, sessionId: string, signal?: AbortSignal): Promise<FramedLeg> {
    if (signal?.aborted) {
      throw new TandemError("cancelled", "Dial cancelled before connect");
    }
    if (route.path === "relay") {
      if (this.coordinatorOfflineForTest) {
        throw new TandemError("transportFailedBeforeDispatch", "Relay unavailable while coordinator is offline");
      }
      const relayEndpoint = route.endpoint || this.relayUrl;
      const authFrame = this.buildWsAuthFrame("dial", {
        sessionId,
        targetDeviceId: route.offerKey.deviceId,
        targetInstanceId: route.offerKey.instanceId,
      });
      return await new Promise<FramedLeg>((resolve, reject) => {
        let settled = false;
        const ws = new WebSocket(relayEndpoint);
        ws.binaryType = "arraybuffer";
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        };
        const fail = (err: TandemError) => {
          if (settled) return;
          settled = true;
          cleanup();
          try { ws.close(); } catch {}
          reject(err);
        };
        const onAbort = () => fail(new TandemError("cancelled", "Relay dial cancelled"));
        signal?.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => {
          fail(new TandemError("transportFailedBeforeDispatch", "Relay match timeout"));
        }, this.policy.connectTimeoutMs);
        ws.addEventListener("open", () => {
          if (settled) return;
          try {
            ws.send(authFrame);
          } catch {
            fail(new TandemError("transportFailedBeforeDispatch", "Failed to send relay dial auth"));
          }
        });
        const onMsg = (ev: MessageEvent) => {
          if (settled) return;
          const bytes =
            ev.data instanceof ArrayBuffer
              ? new Uint8Array(ev.data)
              : new Uint8Array(ev.data as ArrayBufferLike);
          if (bytes.byteLength === 1 && bytes[0] === 49) {
            settled = true;
            cleanup();
            ws.removeEventListener("message", onMsg);
            resolve(new WsFramedLeg(ws));
          }
        };
        ws.addEventListener("message", onMsg);
        ws.addEventListener("error", () => {
          fail(new TandemError("transportFailedBeforeDispatch", "Relay WebSocket failed"));
        });
        ws.addEventListener("close", (ev) => {
          if (ev.code === 4003) {
            fail(new TandemError("revoked", "Relay rejected dial: revoked"));
          } else if (ev.code === 4001) {
            fail(new TandemError("denied", `Relay rejected dial: ${ev.reason || "denied"}`));
          } else {
            fail(new TandemError("transportFailedBeforeDispatch", `Relay closed before match (${ev.code})`));
          }
        });
      });
    }

    // Direct TCP (local / lan / ipv6): ordinary app socket, ZERO VPN / ZERO TUN!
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

    const leg = new TcpFramedLeg();
    return await new Promise<FramedLeg>((resolve, reject) => {
      let settled = false;
      let connectedSock: Socket<TcpLegCtx> | null = null;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (err: TandemError) => {
        if (settled) return;
        settled = true;
        cleanup();
        try { connectedSock?.end(); } catch {}
        leg.close();
        reject(err);
      };
      const onAbort = () => fail(new TandemError("cancelled", "Direct TCP connect cancelled"));
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        fail(new TandemError("transportFailedBeforeDispatch", "Direct TCP connect timeout"));
      }, this.policy.connectTimeoutMs);

      Bun.connect<TcpLegCtx>({
        hostname: hp.host,
        port: hp.port,
        data: { leg },
        socket: {
          open(s) {
            connectedSock = s;
            if (settled) {
              try { s.end(); } catch {}
              return;
            }
            settled = true;
            cleanup();
            s.data.leg.attach(s);
            resolve(leg);
          },
          data(s, data) {
            s.data.leg.feed(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          },
          close(s) {
            if (!settled) {
              fail(new TandemError("transportFailedBeforeDispatch", "Direct TCP closed before open"));
              return;
            }
            s.data.leg.handleClosed("tcp_closed");
          },
          error(s) {
            if (!settled) {
              fail(new TandemError("transportFailedBeforeDispatch", "Direct TCP connect error"));
              return;
            }
            s.data.leg.handleClosed("tcp_error");
          },
          connectError(_s, err) {
            fail(new TandemError("transportFailedBeforeDispatch", `Direct dial failed: ${err?.message ?? "connect_error"}`));
          },
        },
      })
        .then((sock) => {
          connectedSock = sock;
          if (settled) {
            // If we already timed out or aborted, close the late socket immediately!
            if (leg.isClosedForDial?.() ?? false) {
              try { sock.end(); } catch {}
            }
            return;
          }
          settled = true;
          cleanup();
          leg.attach(sock);
          resolve(leg);
        })
        .catch((err) => {
          fail(
            new TandemError(
              "transportFailedBeforeDispatch",
              `Direct dial failed: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        });
    });
  }

  async open(
    route: Route,
    purpose: string,
    callerGrant: string,
    signal?: AbortSignal,
  ): Promise<TandemStream> {
    if (this.closed) throw new TandemError("cancelled", "Network is closed");
    if (signal?.aborted) throw new TandemError("cancelled", "Call cancelled before open");
    if (this.revokedDevices.has(route.offerKey.deviceId) || this.revokedDevices.has(this.devicePkHex)) {
      throw new TandemError("revoked", "Device membership has been revoked");
    }

    // Enforce T5.3 offlineDirect policy when coordinator is unreachable
    if (this.coordinatorOfflineForTest) {
      const cached = this.cachedOffersByService
        .get(route.offerKey.service)
        ?.find((o) => canonicalOfferKey(o.key) === canonicalOfferKey(route.offerKey));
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
    const openId = `open-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    const streamId = `str-${openId}`;
    let leg: FramedLeg;
    try {
      leg = await this.dialLeg(route, openId, signal);
    } catch (err) {
      if (err instanceof TandemError && err.code === "transportFailedBeforeDispatch") {
        this.recordPathObservation(route.offerKey, route.path, route.endpoint, {
          latencyMs: Math.max(1, Date.now() - startMs),
          failureRateMilli: 1000,
          stable: false,
          recentSuccess: false,
        });
      }
      throw err;
    }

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
        leg.send(hello);
      });
    } catch (err) {
      if (err instanceof TandemError && err.code === "transportFailedBeforeDispatch") {
        this.recordPathObservation(route.offerKey, route.path, route.endpoint, {
          latencyMs: Math.max(1, Date.now() - startMs),
          failureRateMilli: 1000,
          stable: false,
          recentSuccess: false,
        });
      }
      throw err;
    }

    if (!reply.ok) {
      leg.close();
      const code = (String(reply.code ?? "denied") as OpenErrorCode);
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

    const resolveEndpointForPath = (targetPath: RoutePath): string => {
      if (targetPath === "relay") return this.relayUrl;
      if (targetPath === route.path && route.endpoint) return route.endpoint;
      const cached = this.cachedOffersByService
        .get(route.offerKey.service)
        ?.find((o) => canonicalOfferKey(o.key) === canonical);
      const sanitized = cached ? this.sanitizeOfferEndpoints(cached) : null;
      const match = sanitized?.endpoints.find((ep) => ep.path === targetPath);
      if (match?.address) return match.address;
      if (targetPath === "local" && route.offerKey.deviceId === this.devicePkHex && this.localListenAddr) {
        return this.localListenAddr;
      }
      throw new TandemError("unavailable", `No valid endpoint available for path '${targetPath}'`);
    };

    const rebindFn = async (newPath: RoutePath): Promise<FramedLeg> => {
      const targetEndpoint = resolveEndpointForPath(newPath);
      const rebindRoute: Route = {
        ...route,
        path: newPath,
        endpoint: targetEndpoint,
      };
      const newOpenId = `rebind-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const newLeg = await this.dialLeg(rebindRoute, newOpenId);
      const rSigBody = `Tandem/service-v1/rebind|${newOpenId}|${streamId}|${canonical}`;
      const rSig = this.lib.cryptoOp({ op: "sign", skHex: this.deviceSkHex, message: rSigBody });
      const rebindMsg = te.encode(
        JSON.stringify({
          v: 1,
          scope: "service-v1",
          mode: "rebind",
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
        const timer = setTimeout(() => {
          newLeg.close();
          reject(new TandemError("unavailable", "Rebind timeout"));
        }, this.policy.connectTimeoutMs);
        newLeg.setHandlers(
          (frame) => {
            clearTimeout(timer);
            try {
              const resp = JSON.parse(td.decode(frame)) as { ok?: boolean; code?: string };
              if (resp.ok) resolve();
              else {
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
        newLeg.send(rebindMsg);
      });
      return newLeg;
    };

    const stream = new TandemStream({
      lib: this.lib,
      streamId,
      peer: peerPrincipal,
      route,
      txKey: hexToBytes(String(kx.txHex)),
      rxKey: hexToBytes(String(kx.rxHex)),
      leg,
      onObserve: (ev) => this.recordObserve(ev),
      rebindFn,
      onClosed: () => {
        if (this.activeStreams.get(streamId) === stream) {
          this.activeStreams.delete(streamId);
        }
      },
    });
    this.activeStreams.set(streamId, stream);

    const handshakeMs = Math.max(0, Date.now() - startMs);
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

  private handleIncomingLeg(leg: FramedLeg, incomingPath: RoutePath): void {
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
        };
        try {
          msg = JSON.parse(td.decode(firstFrame));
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
          const rSigBody = `Tandem/service-v1/rebind|${msg.openId}|${msg.streamId}|${canonical}`;
          const v = this.lib.cryptoOp({ op: "verify", pkHex: msg.caller.deviceId, message: rSigBody, sigHex: msg.sigHex ?? "" });
          if (!v.ok || !v.valid) return rejectOpen("denied", "invalid_rebind_sig");
          leg.send(te.encode(JSON.stringify({ ok: true, streamId: msg.streamId })));
          existing.attachNewLeg(leg, incomingPath);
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
          !this.policy.authorizeOpen({ principal: msg.caller, service: msg.offerKey.service, purpose: msg.purpose ?? "" })
        ) {
          return rejectOpen("denied", "local_policy_rejected");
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
        });
        this.activeStreams.set(msg.streamId, stream);

        // Send `ready` BEFORE invoking business handler
        leg.send(
          te.encode(
            JSON.stringify({
              ok: true,
              openId: msg.openId,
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
        )
          .catch(() => stream.cancel("handler_error"))
          .finally(() => {
            this.activeStreams.delete(msg.streamId);
          });
      },
      () => {},
    );
  }

  private recordObserve(ev: Partial<ObserveEvent>): void {
    if (this.closed) return;
    try {
      this.lib.networkOp(this.netHandle, {
        op: "observe_push",
        event: {
          seq: 0,
          kind: ev.kind ?? "selected",
          streamId: ev.streamId ?? "",
          service: ev.service ?? "",
          nodeAlias: ev.nodeAlias ?? "",
          reason: ev.reason ?? "",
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
        },
      });
    } catch {
      // ignore if shutting down
    }
  }

  drainObserveEvents(maxCount = 64): ObserveEvent[] {
    if (this.closed) return [];
    const res = this.lib.networkOp(this.netHandle, { op: "observe_drain", maxCount });
    return (res.events as ObserveEvent[]) ?? [];
  }

  observe(): Subscription<ObserveEvent> {
    let closed = false;
    const selfNet = this;
    return {
      poll() {
        return closed ? [] : selfNet.drainObserveEvents(64);
      },
      close() {
        closed = true;
      },
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<ObserveEvent>> {
            while (!closed && !selfNet.closed) {
              const evs = selfNet.drainObserveEvents(1);
              if (evs.length > 0) return { value: evs[0]!, done: false };
              await Bun.sleep(20);
            }
            return { value: undefined as unknown as ObserveEvent, done: true };
          },
        };
      },
    };
  }

  /** Re-entrant close: stops all streams, leases, sockets, and releases native handle with zero further callbacks. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    this.stopAllLeaseRenewTimers();
    for (const s of this.activeStreams.values()) {
      await s.close();
    }
    this.activeStreams.clear();
    this.published.clear();
    this.watchSubscribers.clear();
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
