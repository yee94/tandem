import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { TandemError, getNativeLibrary, type TandemNativeLibrary } from "./native.ts";
import { startServiceLink, type LinkOptions } from './link-server.ts';

export interface DirectoryServerOptions {
  link?: LinkOptions;
  /** Allow remote clients to create accounts. Trusted in-process provisioning uses handleOp. */
  allowSelfRegistration?: boolean;
  host?: string;
  port?: number;
  seedHex?: string;
  dataDir?: string;
  nativeLibPath?: string;
  /** Optional server-side clock override for deterministic tests. External client nowMs is NEVER trusted. */
  now?: () => number;
}

const PUBLIC_DIRECTORY_OPS = new Set([
  "register",
  "sign_in",
  "create_login_ticket",
  "redeem_login_ticket",
  "approve",
  "reject",
  "claim_decision",
  "revoke",
  "recover",
  "sign_out",
  "join_app",
  "list_pending",
  "account_status",
  "list_devices",
  "publish",
  "renew",
  "withdraw",
  "snapshot",
  "delta",
]);

const ALWAYS_MUTATING_OPS = new Set([
  "register",
  "sign_in",
  "redeem_login_ticket",
  "approve",
  "reject",
  "revoke",
  "recover",
  "sign_out",
  "publish",
  "renew",
  "withdraw",
]);

const MAX_HTTP_BODY_BYTES = 256 * 1024;
const MAX_WS_AUTH_FRAME_BYTES = 16 * 1024;
const MAX_WS_RELAY_FRAME_BYTES = 128 * 1024;
const MAX_EVENT_CLIENTS = 4096;
const MAX_BROWSER_LINKS = 256;
const MAX_REPLAY_NONCES = 8192;
const DEFAULT_LOGIN_TICKET_TTL_MS = 5 * 60_000;
const MAX_LOGIN_TICKETS = 4096;
const MAX_LOGIN_TICKETS_PER_ACCOUNT = 64;
const AUTH_CLOCK_SKEW_MS = 60_000;
const WS_AUTH_TIMEOUT_MS = 5_000;
const RELAY_MATCH_TIMEOUT_MS = 15_000;
const NONCE_RE = /^[a-zA-Z0-9._-]{8,128}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX128_RE = /^[0-9a-f]{128}$/;

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: false });

interface LoginTicketRecord {
  accountId: string;
  networkId: string;
  issuerDeviceId: string;
  issuerAppId: string;
  issuerInstanceId: string;
  issuedEpoch: number;
  createdAt: number;
  expiresAt: number;
}

interface WsData {
  endpoint: "events" | "relay";
  authenticated: boolean;
  browser?: { send: (bytes: Uint8Array) => void; close: () => void };
  grant?: string;
  accountId?: string;
  networkId?: string;
  appId?: string;
  deviceId?: string;
  instanceId?: string;
  sessionId?: string;
  targetDeviceId?: string;
  targetInstanceId?: string;
  authTimer?: ReturnType<typeof setTimeout>;
}

let atomicSeq = 0;

function atomicWriteFileSync(targetPath: string, content: string | Uint8Array): void {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${++atomicSeq}`;
  const bytes = typeof content === "string" ? te.encode(content) : content;
  let fd = -1;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
      if (written <= 0) throw new Error("Short write during atomic persistence");
      offset += written;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function extractCallerDeviceIds(op: string, body: Record<string, unknown>): string[] | null {
  if (op === "publish") {
    const offer = body.offer as { key?: { deviceId?: unknown } } | undefined;
    const id = offer?.key?.deviceId;
    return typeof id === "string" && id.length > 0 ? [id] : null;
  }
  if (op === "renew" || op === "withdraw") {
    const devId = body.deviceId;
    const key = body.key as { deviceId?: unknown } | undefined;
    const keyDevId = key?.deviceId;
    if (typeof devId !== "string" || typeof keyDevId !== "string" || !devId || !keyDevId) return null;
    return [devId, keyDevId];
  }
  const id = body.deviceId;
  return typeof id === "string" && id.length > 0 ? [id] : null;
}

/**
 * Authoritative Tandem Account, Service Directory & Encrypted `service-v1` Relay Server.
 * All account/membership/app-grant/directory invariants execute inside the Blood native
 * `libtandem_sdk` engine (`tandem_directory_*`). Every external HTTP & WebSocket request
 * is cryptographically authenticated via Ed25519 signatures, bounded replay caches,
 * server-authoritative time, strict account/app/target isolation, and atomic persistence.
 */
export class TandemDirectoryServer {
  private link?: Awaited<ReturnType<typeof startServiceLink>>;
  readonly directoryUrl: string;
  readonly relayUrl: string;
  readonly issuerId: string;
  readonly port: number;
  readonly host: string;

  private readonly lib: TandemNativeLibrary;
  private readonly dirHandle: bigint;
  private readonly server: Server<WsData>;
  private readonly dataDir?: string;
  private readonly now: () => number;
  private lastPersistedStateJson: string;

  // Bounded replay cache: key = `${deviceId}|${nonce}` -> expiresAtMs
  private readonly seenNonces = new Map<string, number>();

  // In-memory short-lived one-time login tickets (NEVER persisted to disk): key = sha256Hex(ticket)
  private readonly loginTickets = new Map<string, LoginTicketRecord>();

  // Authenticated live event push subscribers (strictly scoped by accountId/networkId/appId)
  private readonly eventClients = new Set<ServerWebSocket<WsData>>();

  private readonly browsers = new Set<ServerWebSocket<WsData>>();

  private closed = false;

  private constructor(
    lib: TandemNativeLibrary,
    dirHandle: bigint,
    issuerId: string,
    server: Server<WsData>,
    host: string,
    now: () => number,
    initialStateJson: string,
    private readonly allowSelfRegistration: boolean,
    dataDir?: string,
  ) {
    this.lib = lib;
    this.dirHandle = dirHandle;
    this.issuerId = issuerId;
    this.server = server;
    this.host = host;
    this.port = server.port ?? 0;
    this.directoryUrl = `http://${host}:${this.port}`;
    this.relayUrl = `ws://${host}:${this.port}/v1/relay/service-v1`;
    this.now = now;
    this.lastPersistedStateJson = initialStateJson;
    this.dataDir = dataDir;
  }

  static async start(options: DirectoryServerOptions = {}): Promise<TandemDirectoryServer> {
    const lib = getNativeLibrary(options.nativeLibPath);
    const host = options.host ?? "127.0.0.1";
    const port = options.port ?? 0;
    const now = options.now ?? (() => Date.now());

    let seedHex = options.seedHex ?? "";
    let stateFile: string | undefined;
    if (options.dataDir) {
      mkdirSync(options.dataDir, { recursive: true });
      const seedFile = join(options.dataDir, "issuer.seed");
      stateFile = join(options.dataDir, "directory-state.json");
      if (!seedHex && existsSync(seedFile)) {
        seedHex = readFileSync(seedFile, "utf8").trim();
        if (!HEX64_RE.test(seedHex)) {
          throw new TandemError("internal", "Corrupted issuer.seed file");
        }
      } else if (!seedHex) {
        const kp = lib.cryptoOp({ op: "keygen" });
        seedHex = String(kp.seedHex ?? "");
        if (!HEX64_RE.test(seedHex)) {
          throw new TandemError("internal", "Failed to generate issuer seed");
        }
        atomicWriteFileSync(seedFile, seedHex);
      }
    }

    const dirHandle = lib.directoryOpen(seedHex);
    let initialStateJson = "";
    try {
      if (stateFile && existsSync(stateFile)) {
        const saved = readFileSync(stateFile, "utf8");
        const imp = lib.directoryOp(dirHandle, { op: "import_state", stateJson: saved });
        if (!imp.ok) {
          throw new TandemError(
            "internal",
            `Failed to restore directory state from ${stateFile}: ${String(imp.error ?? "invalid_state")}`,
          );
        }
        initialStateJson = saved;
      } else {
        const exp = lib.directoryOp(dirHandle, { op: "export_state" });
        initialStateJson = JSON.stringify(exp);
      }
    } catch (err) {
      lib.directoryClose(dirHandle);
      throw err;
    }

    const info = lib.directoryOp(dirHandle, { op: "issuer_info" });
    const issuerId = String(info.issuerId ?? "");

    let instance!: TandemDirectoryServer;

    const server = Bun.serve<WsData>({
      hostname: host,
      port,
      fetch(req, srv) {
        const url = new URL(req.url);

        // WebSocket upgrade for live events (strictly authenticated via first frame; URL params ignored!)
        if (url.pathname === "/v1/events") {
          const ok = srv.upgrade(req, {
            data: { endpoint: "events", authenticated: false },
          });
          return ok ? undefined : new Response("upgrade failed", { status: 400 });
        }

        // WebSocket upgrade for encrypted `service-v1` relay (strictly authenticated via first frame!)
        if (url.pathname === "/v1/relay/service-v1") {
          const ok = srv.upgrade(req, {
            data: { endpoint: "relay", authenticated: false },
          });
          return ok ? undefined : new Response("upgrade failed", { status: 400 });
        }

        if (req.method === "GET" && url.pathname === "/v1/issuer") {
          return Response.json({ ok: true, issuerId: instance.issuerId });
        }

        if (req.method === "POST" && url.pathname === "/v1/directory/op") {
          return instance.handleHttpDirectoryOp(req);
        }

        return new Response("Not Found", { status: 404 });
      },
      websocket: {
        maxPayloadLength: MAX_WS_RELAY_FRAME_BYTES + 1024,
        open(ws) {
          instance.onWsOpen(ws);
        },
        message(ws, message) {
          instance.onWsMessage(ws, message);
        },
        close(ws) {
          instance.onWsClose(ws);
        },
      },
    });

    instance = new TandemDirectoryServer(lib, dirHandle, issuerId, server, host, now, initialStateJson, options.allowSelfRegistration === true, options.dataDir);
    const binary = options.link?.binary ?? process.env.TANDEM_LINK_BIN ?? join(import.meta.dir, '..', 'build', process.platform === 'win32' ? 'tandem-link.exe' : 'tandem-link');
    if (options.link || process.env.TANDEM_LINK_BIN || existsSync(binary)) {
      try {
        instance.link = await startServiceLink(options.link ?? {binary,bind:'127.0.0.1',port:0});
      } catch (error) { await instance.close(); throw error; }
    }
    return instance;
  }

  private checkAndRecordNonce(deviceId: string, nonce: string, nowMs: number): boolean {
    if (!NONCE_RE.test(nonce)) return false;
    const key = `${deviceId}|${nonce}`;
    const existing = this.seenNonces.get(key);
    if (existing !== undefined && existing > nowMs) {
      return false;
    }
    if (this.seenNonces.size >= MAX_REPLAY_NONCES) {
      for (const [k, exp] of this.seenNonces.entries()) {
        if (exp <= nowMs) this.seenNonces.delete(k);
      }
      while (this.seenNonces.size >= MAX_REPLAY_NONCES) {
        const oldest = this.seenNonces.keys().next().value;
        if (oldest === undefined) break;
        this.seenNonces.delete(oldest);
      }
    }
    this.seenNonces.set(key, nowMs + AUTH_CLOCK_SKEW_MS * 2);
    return true;
  }

  private async handleHttpDirectoryOp(req: Request): Promise<Response> {
    if (this.closed) {
      return Response.json({ ok: false, error: "unavailable" }, { status: 503 });
    }

    const clHeader = req.headers.get("content-length");
    if (clHeader !== null && Number(clHeader) > MAX_HTTP_BODY_BYTES) {
      return Response.json({ ok: false, error: "invalid_arg", reason: "payload_too_large" }, { status: 413 });
    }

    let rawBytes: Uint8Array;
    try {
      rawBytes = new Uint8Array(await req.arrayBuffer());
    } catch {
      return Response.json({ ok: false, error: "invalid_arg" }, { status: 400 });
    }
    if (rawBytes.byteLength > MAX_HTTP_BODY_BYTES) {
      return Response.json({ ok: false, error: "invalid_arg", reason: "payload_too_large" }, { status: 413 });
    }

    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(td.decode(rawBytes));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return Response.json({ ok: false, error: "invalid_arg" }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: "invalid_arg" }, { status: 400 });
    }

    const op = typeof body.op === "string" ? body.op : "";
    if (op === "register" && !this.allowSelfRegistration) {
      return Response.json({ ok: false, error: "denied", reason: "self_registration_disabled" }, { status: 403 });
    }
    if (op !== 'open_link' && !PUBLIC_DIRECTORY_OPS.has(op)) {
      return Response.json({ ok: false, error: "denied" }, { status: 403 });
    }

    // Verify HTTP Ed25519 caller signature, server clock window, nonce replay, and deviceId binding
    const authDeviceId = req.headers.get("x-tandem-device-id") ?? "";
    const tsHeader = req.headers.get("x-tandem-timestamp") ?? "";
    const nonce = req.headers.get("x-tandem-nonce") ?? "";
    const sigHex = req.headers.get("x-tandem-signature") ?? "";

    if (!HEX64_RE.test(authDeviceId) || !tsHeader || !nonce || !HEX128_RE.test(sigHex)) {
      return Response.json({ ok: false, error: "denied", reason: "missing_auth" }, { status: 401 });
    }

    const tsNum = Number(tsHeader);
    const serverNow = this.now();
    if (!Number.isSafeInteger(tsNum) || Math.abs(serverNow - tsNum) > AUTH_CLOCK_SKEW_MS) {
      return Response.json({ ok: false, error: "denied", reason: "timestamp_out_of_range" }, { status: 401 });
    }

    const bodyDeviceIds = extractCallerDeviceIds(op, body);
    if (!bodyDeviceIds || bodyDeviceIds.some((id) => id !== authDeviceId)) {
      return Response.json({ ok: false, error: "denied", reason: "device_mismatch" }, { status: 401 });
    }

    const bodyHash = sha256Hex(rawBytes);
    const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${this.issuerId}|${authDeviceId}|${tsHeader}|${nonce}|${bodyHash}`;
    const ver = this.lib.cryptoOp({
      op: "verify",
      pkHex: authDeviceId,
      message: canonical,
      sigHex,
    });
    if (!ver.ok || !ver.valid) {
      return Response.json({ ok: false, error: "denied", reason: "invalid_signature" }, { status: 401 });
    }

    if (!this.checkAndRecordNonce(authDeviceId, nonce, serverNow)) {
      return Response.json({ ok: false, error: "denied", reason: "nonce_replayed" }, { status: 401 });
    }

    // Server ALWAYS enforces its own clock; ignore any client-supplied nowMs!
    const { nowMs: _ignoredClientNow, ...sanitized } = body;
    const out = op === 'open_link' ? this.openServiceLink(sanitized, serverNow) : this.executeDirectoryOp(sanitized, serverNow);
    const status = out.error === "internal" && out.reason === "persist_failed" ? 500 : 200;
    return Response.json(out, { status });
  }

  private openServiceLink(body: Record<string, unknown>, nowMs: number): Record<string, unknown> {
    if (!this.link || this.closed) return {ok:false,error:'unavailable'};
    const {accountId, networkId, appId, deviceId, instanceId, appGrant, targetDeviceId, targetInstanceId} = body;
    if (typeof deviceId !== 'string' || typeof targetDeviceId !== 'string' || !HEX64_RE.test(targetDeviceId) ||
        typeof targetInstanceId !== 'string' || !targetInstanceId || !appGrant || deviceId === targetDeviceId) return {ok:false,error:'denied'};
    const check = this.lib.directoryOp(this.dirHandle, {op:'join_app',networkId,appId,deviceId,instanceId,appGrant,nowMs});
    const membership = check.membership as {principal?: {accountId?: string}} | undefined;
    if (!check.ok || !accountId || membership?.principal?.accountId !== accountId) return {ok:false,error:'denied'};
    const target = [...this.eventClients].find(({data:d}) => d.authenticated && d.accountId === accountId &&
      d.appId === appId && d.networkId === networkId && d.deviceId === targetDeviceId && d.instanceId === targetInstanceId);
    if (!target || !target.data.grant) return {ok:false,error:'unavailable'};
    const peer = this.lib.directoryOp(this.dirHandle, {op:'join_app',networkId,appId,deviceId:targetDeviceId,
      instanceId:targetInstanceId,appGrant:target.data.grant,nowMs});
    if (!peer.ok) return {ok:false,error:'denied'};
    try {
      const match = this.link.pair(deviceId,targetDeviceId);
      if (target.send(JSON.stringify({type:'incoming_link',peerPkHex:deviceId,peerInstanceId:instanceId,...match})) === 0) { this.link.cancel(match.rendezvous); return {ok:false,error:'unavailable'}; }
      return {ok:true,...match};
    } catch { return {ok:false,error:'unavailable'}; }
  }

  /** Internal/programmatic op entrypoint (always uses server clock by default). */
  handleOp(req: Record<string, unknown>): Record<string, unknown> {
    if (this.closed) {
      return { ok: false, error: "unavailable" };
    }
    const op = String(req.op ?? "");
    if (!PUBLIC_DIRECTORY_OPS.has(op) && op !== "issuer_info" && op !== "expire_stale") {
      return { ok: false, error: "denied" };
    }
    const { nowMs: _ignored, ...sanitized } = req;
    return this.executeDirectoryOp(sanitized, this.now());
  }

  private shouldPersistAfterOp(op: string, result: Record<string, unknown>): boolean {
    if (!result.ok) return false;
    if (ALWAYS_MUTATING_OPS.has(op)) return true;
    if (op === "claim_decision") {
      const dec = result.decision as { sealedGrant?: string } | undefined;
      return Boolean(dec?.sealedGrant) || result.state === "expired";
    }
    if (op === "expire_stale") {
      return Number(result.count ?? 0) > 0;
    }
    // Pure reads (account_status, list_devices, list_pending, join_app, snapshot, delta, issuer_info) NEVER write disk!
    return false;
  }

  private pruneExpiredLoginTickets(nowMs: number): void {
    for (const [k, rec] of this.loginTickets.entries()) {
      if (rec.expiresAt <= nowMs) {
        this.loginTickets.delete(k);
      }
    }
  }

  private invalidateAccountLoginTickets(accountId: string): void {
    if (!accountId) return;
    for (const [k, rec] of this.loginTickets.entries()) {
      if (rec.accountId === accountId) {
        this.loginTickets.delete(k);
      }
    }
  }

  private invalidateIssuerLoginTickets(accountId: string, issuerDeviceId: string): void {
    if (!accountId || !issuerDeviceId) return;
    for (const [k, rec] of this.loginTickets.entries()) {
      if (rec.accountId === accountId && rec.issuerDeviceId === issuerDeviceId) {
        this.loginTickets.delete(k);
      }
    }
  }

  private executeCreateLoginTicket(req: Record<string, unknown>, serverNow: number): Record<string, unknown> {
    const accountId = typeof req.accountId === "string" ? req.accountId : "";
    if (req.networkId !== undefined && typeof req.networkId !== "string") {
      return { ok: false, error: "invalid_arg" };
    }
    const networkId = typeof req.networkId === "string" ? req.networkId : "";
    const appId = typeof req.appId === "string" ? req.appId : "";
    const deviceId = typeof req.deviceId === "string" ? req.deviceId : "";
    const instanceId = typeof req.instanceId === "string" ? req.instanceId : "";
    const appGrant = typeof req.appGrant === "string" ? req.appGrant : "";

    if (!accountId || !appId || !HEX64_RE.test(deviceId) || !instanceId || !appGrant) {
      return { ok: false, error: "denied" };
    }

    // Reuse authoritative native list_pending check (verifies active non-revoked admin/approver + valid appGrant + account binding)
    const authCheck = this.lib.directoryOp(this.dirHandle, {
      op: "list_pending",
      accountId,
      networkId,
      appId,
      deviceId,
      instanceId,
      appGrant,
      nowMs: serverNow,
    });
    if (!authCheck.ok) {
      return { ok: false, error: String(authCheck.error ?? "denied") };
    }

    const statusCheck = this.lib.directoryOp(this.dirHandle, {
      op: "account_status",
      accountId,
      networkId,
      appId,
      deviceId,
      instanceId,
      appGrant,
      nowMs: serverNow,
    });
    if (!statusCheck.ok) {
      return { ok: false, error: String(statusCheck.error ?? "denied") };
    }

    const resolvedNetworkId = String(statusCheck.networkId ?? "");
    const issuedEpoch = Number(statusCheck.membershipEpoch ?? 0);
    if (!resolvedNetworkId || !Number.isSafeInteger(issuedEpoch) || issuedEpoch <= 0) {
      return { ok: false, error: "denied" };
    }

    this.pruneExpiredLoginTickets(serverNow);
    let accountTicketCount = 0;
    let oldestAccountTicketKey: string | undefined;
    for (const [k, rec] of this.loginTickets.entries()) {
      if (rec.accountId === accountId) {
        if (oldestAccountTicketKey === undefined) oldestAccountTicketKey = k;
        accountTicketCount += 1;
      }
    }
    if (accountTicketCount >= MAX_LOGIN_TICKETS_PER_ACCOUNT && oldestAccountTicketKey !== undefined) {
      this.loginTickets.delete(oldestAccountTicketKey);
    }
    if (this.loginTickets.size >= MAX_LOGIN_TICKETS) {
      return { ok: false, error: "would_block" };
    }

    const rawBytes = new Uint8Array(32);
    crypto.getRandomValues(rawBytes);
    let ticket = "";
    for (let i = 0; i < rawBytes.length; i++) {
      ticket += rawBytes[i]!.toString(16).padStart(2, "0");
    }
    const ticketHash = sha256Hex(te.encode(ticket));
    const grantParts = appGrant.split("|");
    const grantExpiresAt = grantParts.length === 10 ? Number(grantParts[8]) : Number.NaN;
    const maxExpiresAt = serverNow + DEFAULT_LOGIN_TICKET_TTL_MS;
    const expiresAt =
      Number.isSafeInteger(grantExpiresAt) && grantExpiresAt > serverNow
        ? Math.min(maxExpiresAt, grantExpiresAt)
        : maxExpiresAt;
    this.loginTickets.set(ticketHash, {
      accountId,
      networkId: resolvedNetworkId,
      issuerDeviceId: deviceId,
      issuerAppId: appId,
      issuerInstanceId: instanceId,
      issuedEpoch,
      createdAt: serverNow,
      expiresAt,
    });
    return { ok: true, ticket, expiresAt };
  }

  private executeRedeemLoginTicket(req: Record<string, unknown>, serverNow: number): Record<string, unknown> {
    // Clients are strictly forbidden from specifying target accountId or networkId.
    if (req.accountId !== undefined || req.networkId !== undefined) {
      return { ok: false, error: "denied" };
    }

    const ticket = typeof req.ticket === "string" ? req.ticket : "";
    const requestId = typeof req.requestId === "string" ? req.requestId : "";
    const appId = typeof req.appId === "string" ? req.appId : "";
    const deviceId = typeof req.deviceId === "string" ? req.deviceId : "";
    const instanceId = typeof req.instanceId === "string" ? req.instanceId : "";
    if (req.displayName !== undefined && typeof req.displayName !== "string") {
      return { ok: false, error: "invalid_arg" };
    }
    const displayName = typeof req.displayName === "string" ? req.displayName : "";

    if (!HEX64_RE.test(ticket) || !requestId || !appId || !HEX64_RE.test(deviceId) || !instanceId) {
      return { ok: false, error: "invalid_arg" };
    }

    const ticketHash = sha256Hex(te.encode(ticket));
    const record = this.loginTickets.get(ticketHash);
    if (!record) {
      return { ok: false, error: "denied" };
    }
    // Single-use: consume immediately before any further check to prevent replay or concurrent reuse.
    this.loginTickets.delete(ticketHash);

    if (record.expiresAt <= serverNow) {
      return { ok: false, error: "expired" };
    }

    // Re-verify authoritative issuer state, membership epoch, and applicant eligibility inside native engine.
    const issuerStatus = this.lib.directoryOp(this.dirHandle, {
      op: "account_status",
      accountId: record.accountId,
      networkId: record.networkId,
      deviceId: record.issuerDeviceId,
      nowMs: serverNow,
    });
    if (!issuerStatus.ok) {
      this.invalidateIssuerLoginTickets(record.accountId, record.issuerDeviceId);
      return { ok: false, error: "denied" };
    }
    const currentEpoch = Number(issuerStatus.membershipEpoch ?? 0);
    const resolvedNetworkId = String(issuerStatus.networkId ?? "");
    if (currentEpoch !== record.issuedEpoch || resolvedNetworkId !== record.networkId) {
      this.invalidateAccountLoginTickets(record.accountId);
      return { ok: false, error: "denied" };
    }

    const devices =
      (issuerStatus.devices as Array<{
        deviceId?: string;
        active?: boolean;
        revoked?: boolean;
        role?: string;
        allowedApps?: string[];
      }>) ?? [];
    const issuerDev = devices.find((d) => d.deviceId === record.issuerDeviceId);
    if (
      !issuerDev ||
      issuerDev.revoked ||
      !issuerDev.active ||
      (issuerDev.role !== "admin" && issuerDev.role !== "approver") ||
      !Array.isArray(issuerDev.allowedApps) ||
      !issuerDev.allowedApps.includes(record.issuerAppId)
    ) {
      this.invalidateIssuerLoginTickets(record.accountId, record.issuerDeviceId);
      return { ok: false, error: "denied" };
    }

    const applicantDev = devices.find((d) => d.deviceId === deviceId);
    if (applicantDev) {
      if (applicantDev.revoked) {
        return { ok: false, error: "revoked", state: "rejected" };
      }
      if (applicantDev.active && Array.isArray(applicantDev.allowedApps) && applicantDev.allowedApps.includes(appId)) {
        return { ok: false, error: "denied" };
      }
    }

    const signInRes = this.lib.directoryOp(this.dirHandle, {
      op: "sign_in",
      requestId,
      accountId: record.accountId,
      networkId: record.networkId,
      appId,
      deviceId,
      instanceId,
      displayName,
      nowMs: serverNow,
    });
    if (!signInRes.ok) {
      return signInRes;
    }
    // Hard invariant: login ticket redemption only creates a pending approval request, never grants active/app_grant directly.
    if (signInRes.state !== "pending" || (typeof signInRes.app_grant === "string" && signInRes.app_grant.length > 0)) {
      return { ok: false, error: "denied" };
    }

    return {
      ...signInRes,
      accountId: record.accountId,
      networkId: record.networkId,
    };
  }

  private executeDirectoryOp(req: Record<string, unknown>, serverNow: number): Record<string, unknown> {
    if (this.closed) {
      return { ok: false, error: "unavailable" };
    }
    const op = String(req.op ?? "");
    if (op === "create_login_ticket") {
      return this.executeCreateLoginTicket(req, serverNow);
    }

    const result =
      op === "redeem_login_ticket"
        ? this.executeRedeemLoginTicket(req, serverNow)
        : this.lib.directoryOp(this.dirHandle, { ...req, nowMs: serverNow });

    if (result.ok && this.shouldPersistAfterOp(op, result)) {
      const persistOk = this.persistAtomicallyOrRollback();
      if (!persistOk) {
        return { ok: false, error: "internal", reason: "persist_failed" };
      }
    }

    if (result.ok) {
      this.handlePostMutationSideEffects(op, req, result);
    }
    return result;
  }

  private persistAtomicallyOrRollback(): boolean {
    if (!this.dataDir) return true;
    try {
      const exported = this.lib.directoryOp(this.dirHandle, { op: "export_state" });
      const nextJson = JSON.stringify(exported);
      atomicWriteFileSync(join(this.dataDir, "directory-state.json"), nextJson);
      this.lastPersistedStateJson = nextJson;
      return true;
    } catch {
      // Roll back in-memory state to last durably persisted snapshot so memory never diverges from disk!
      if (this.lastPersistedStateJson) {
        try {
          this.lib.directoryOp(this.dirHandle, { op: "import_state", stateJson: this.lastPersistedStateJson });
        } catch {
          // ignore rollback error
        }
      }
      return false;
    }
  }

  private handlePostMutationSideEffects(
    op: string,
    req: Record<string, unknown>,
    result: Record<string, unknown>,
  ): void {
    if (op === "approve" || op === "reject" || op === "recover") {
      const accountId = String(req.accountId ?? "");
      this.invalidateAccountLoginTickets(accountId);
      return;
    }

    if (op === "revoke") {
      const accountId = String(req.accountId ?? "");
      const networkId = String(result.network_id ?? req.networkId ?? "");
      const targetDeviceId = String(req.targetDeviceId ?? "");
      this.invalidateAccountLoginTickets(accountId);
      this.broadcastAccountEvent(accountId, networkId, {
        type: "revoked",
        accountId,
        networkId,
        revokedDeviceId: targetDeviceId,
        membershipEpoch: result.membership_epoch,
      });
      this.disconnectDeviceSockets(accountId, targetDeviceId, 4003, "revoked");
      return;
    }

    if (op === "sign_out") {
      const accountId = String(req.accountId ?? "");
      const deviceId = String(req.deviceId ?? "");
      this.invalidateIssuerLoginTickets(accountId, deviceId);
      this.disconnectDeviceSockets(accountId, deviceId, 4001, "signed_out");
      this.broadcastAccountEvent(accountId, "", {
        type: "directory_changed",
        accountId,
      });
      return;
    }

    if (op === "publish" || op === "renew" || op === "withdraw") {
      const key = (op === "publish" ? (req.offer as { key?: Record<string, unknown> } | undefined)?.key : (req.key as Record<string, unknown> | undefined)) ?? {};
      const accountId = String(key.accountId ?? "");
      const networkId = String(key.networkId ?? "");
      const appId = String(key.appId ?? "");
      const service = String(key.service ?? "");
      this.broadcastAppEvent(accountId, networkId, appId, {
        type: "directory_changed",
        accountId,
        networkId,
        appId,
        service,
        cursor: result.cursor,
      });
    }
  }

  private disconnectDeviceSockets(accountId: string, deviceId: string, code: number, reason: string): void {
    for (const ws of [...this.eventClients]) {
      if (ws.data.accountId === accountId && ws.data.deviceId === deviceId) {
        this.eventClients.delete(ws);
        try { ws.close(code, reason); } catch {}
      }
    }
    this.link?.revoke(deviceId);
    for (const ws of this.browsers) {
      if (ws.data.accountId === accountId && (ws.data.deviceId === deviceId || ws.data.targetDeviceId === deviceId)) {
        ws.data.browser?.close();
        ws.close(code, reason);
      }
    }
  }

  private broadcastAccountEvent(accountId: string, networkId: string, ev: Record<string, unknown>): void {
    const encoded = JSON.stringify(ev);
    for (const ws of this.eventClients) {
      if (ws.data.accountId !== accountId) continue;
      if (networkId && ws.data.networkId !== networkId) continue;
      try {
        ws.send(encoded);
      } catch {
        this.eventClients.delete(ws);
      }
    }
  }

  private broadcastAppEvent(accountId: string, networkId: string, appId: string, ev: Record<string, unknown>): void {
    const encoded = JSON.stringify(ev);
    for (const ws of this.eventClients) {
      if (ws.data.accountId !== accountId || ws.data.networkId !== networkId || ws.data.appId !== appId) continue;
      try {
        ws.send(encoded);
      } catch {
        this.eventClients.delete(ws);
      }
    }
  }

  private onWsOpen(ws: ServerWebSocket<WsData>): void {
    ws.data.authTimer = setTimeout(() => {
      if (!ws.data.authenticated) {
        try { ws.close(4008, "auth_timeout"); } catch {}
      }
    }, WS_AUTH_TIMEOUT_MS);
  }

  private authenticateWsFirstFrame(ws: ServerWebSocket<WsData>, message: string | Buffer | Uint8Array): void {
    if (ws.data.authTimer) {
      clearTimeout(ws.data.authTimer);
      ws.data.authTimer = undefined;
    }

    const rawBytes =
      typeof message === "string"
        ? te.encode(message)
        : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    if (rawBytes.byteLength > MAX_WS_AUTH_FRAME_BYTES) {
      ws.close(4001, "invalid_auth");
      return;
    }

    let frame: {
      type?: unknown;
      v?: unknown;
      role?: unknown;
      issuerId?: unknown;
      accountId?: unknown;
      networkId?: unknown;
      appId?: unknown;
      deviceId?: unknown;
      instanceId?: unknown;
      appGrant?: unknown;
      sessionId?: unknown;
      targetDeviceId?: unknown;
      targetInstanceId?: unknown;
      timestamp?: unknown;
      nonce?: unknown;
      sigHex?: unknown;
    };
    try {
      const parsed = JSON.parse(td.decode(rawBytes));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        ws.close(4001, "invalid_auth");
        return;
      }
      frame = parsed;
    } catch {
      ws.close(4001, "invalid_auth");
      return;
    }

    const role = typeof frame.role === "string" ? frame.role : "";
    const issuerId = typeof frame.issuerId === "string" ? frame.issuerId : "";
    const accountId = typeof frame.accountId === "string" ? frame.accountId : "";
    const networkId = typeof frame.networkId === "string" ? frame.networkId : "";
    const appId = typeof frame.appId === "string" ? frame.appId : "";
    const deviceId = typeof frame.deviceId === "string" ? frame.deviceId : "";
    const instanceId = typeof frame.instanceId === "string" ? frame.instanceId : "";
    const appGrant = typeof frame.appGrant === "string" ? frame.appGrant : "";
    const sessionId = typeof frame.sessionId === "string" ? frame.sessionId : "";
    const targetDeviceId = typeof frame.targetDeviceId === "string" ? frame.targetDeviceId : "";
    const targetInstanceId = typeof frame.targetInstanceId === "string" ? frame.targetInstanceId : "";
    const tsNum = typeof frame.timestamp === "number" ? frame.timestamp : Number.NaN;
    const nonce = typeof frame.nonce === "string" ? frame.nonce : "";
    const sigHex = typeof frame.sigHex === "string" ? frame.sigHex : "";

    const validRole =
      ws.data.endpoint === "events"
        ? role === "events"
        : role === "dial";

    if (
      frame.type !== "auth" ||
      frame.v !== 1 ||
      !validRole ||
      issuerId !== this.issuerId ||
      !accountId ||
      !networkId ||
      !appId ||
      !HEX64_RE.test(deviceId) ||
      !instanceId ||
      !appGrant ||
      !HEX128_RE.test(sigHex)
    ) {
      ws.close(4001, "invalid_auth");
      return;
    }

    const serverNow = this.now();
    if (!Number.isSafeInteger(tsNum) || Math.abs(serverNow - tsNum) > AUTH_CLOCK_SKEW_MS) {
      ws.close(4001, "invalid_auth");
      return;
    }

    const canonical = `Tandem/ws-auth/v1|${role}|${issuerId}|${accountId}|${networkId}|${appId}|${deviceId}|${instanceId}|${sessionId}|${targetDeviceId}|${targetInstanceId}|${tsNum}|${nonce}`;
    const ver = this.lib.cryptoOp({
      op: "verify",
      pkHex: deviceId,
      message: canonical,
      sigHex,
    });
    if (!ver.ok || !ver.valid) {
      ws.close(4001, "invalid_auth");
      return;
    }

    if (!this.checkAndRecordNonce(deviceId, nonce, serverNow)) {
      ws.close(4001, "invalid_auth");
      return;
    }

    // Verify active non-revoked membership and issuer-signed appGrant inside native engine
    const joinCheck = this.lib.directoryOp(this.dirHandle, {
      op: "join_app",
      networkId,
      appId,
      deviceId,
      instanceId,
      appGrant,
      nowMs: serverNow,
    });
    if (!joinCheck.ok) {
      ws.close(joinCheck.error === "revoked" ? 4003 : 4001, String(joinCheck.error ?? "denied"));
      return;
    }
    const mem = joinCheck.membership as { principal?: { accountId?: string } } | undefined;
    if (mem?.principal?.accountId !== accountId) {
      ws.close(4001, "denied");
      return;
    }

    ws.data.authenticated = true;
    ws.data.accountId = accountId;
    ws.data.networkId = networkId;
    ws.data.appId = appId;
    ws.data.deviceId = deviceId;
    ws.data.instanceId = instanceId;
    ws.data.sessionId = sessionId;
    ws.data.targetDeviceId = targetDeviceId;
    ws.data.targetInstanceId = targetInstanceId;

    if (role === "events") {
      if (this.eventClients.size >= MAX_EVENT_CLIENTS) {
        ws.close(4013, "capacity_exceeded");
        return;
      }
      ws.data.grant = appGrant;
      this.eventClients.add(ws);
      ws.send(JSON.stringify({ type: "auth_ok", role: "events" }));
      return;
    }

    if (!sessionId || !this.link || this.browsers.size >= MAX_BROWSER_LINKS) {
      ws.close(4001, "link_unavailable");
      return;
    }
    const match = this.openServiceLink({accountId,networkId,appId,deviceId,instanceId,appGrant,targetDeviceId,targetInstanceId}, serverNow);
    if (!match.ok) { ws.close(4001, "link_denied"); return; }
    // The browser adapter translates message boundaries only. The native broker
    // owns challenge verification, peer matching and all forwarding decisions.
    const socket = this.link.browserSocket();
    const decoder = this.lib.recordDecoder('tcp');
    const challenge = Buffer.alloc(32);
    let received = 0;
    let phase: 'nonce' | 'box' | 'ack' | 'data' = 'nonce';
    this.browsers.add(ws);
    socket.setTimeout(RELAY_MATCH_TIMEOUT_MS, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      this.link?.cancel(String(match.rendezvous));
      this.browsers.delete(ws);
      ws.close();
    });
    socket.on('data', chunk => {
      if (phase === 'nonce') {
        if (received + chunk.length > challenge.length) return socket.destroy();
        challenge.set(chunk, received);
        received += chunk.length;
        if (received === challenge.length) {
          phase = 'box';
          ws.send(JSON.stringify({...match, challengeHex:challenge.toString('hex')}));
        }
        return;
      }
      if (phase === 'ack') {
        if (chunk[0] !== 50) return socket.destroy();
        socket.setTimeout(0);
        phase = 'data';
        ws.send(chunk.subarray(0,1));
        chunk = chunk.subarray(1);
      }
      if (phase !== 'data') return socket.destroy();
      try {
        while (chunk.length) {
          const record = decoder.next(chunk);
          if (!record) break;
          if (ws.send(record.payload) === 0 || ws.getBufferedAmount() > 1024 * 1024) return socket.destroy();
          chunk = chunk.subarray(record.consumed);
        }
      } catch { socket.destroy(); }
    });
    const lib = this.lib;
    ws.data.browser = {
      close() { socket.destroy(); },
      send(bytes) {
        if (phase === 'box') phase = 'ack';
        else if (phase !== 'data') { socket.destroy(); return; }
        if (!bytes.length || bytes.length > MAX_WS_RELAY_FRAME_BYTES || socket.writableLength > 1024 * 1024) {
          socket.destroy(); return;
        }
        socket.write(lib.encodeRecord('tcp',bytes));
      },
    };
  }

  private onWsMessage(ws: ServerWebSocket<WsData>, message: string | Buffer | Uint8Array): void {
    if (!ws.data.authenticated) return this.authenticateWsFirstFrame(ws, message);
    if (ws.data.browser && typeof message !== 'string') ws.data.browser.send(message);
    else if (ws.data.browser) ws.close(4001, 'binary_required');
  }

  private onWsClose(ws: ServerWebSocket<WsData>): void {
    const d = ws.data;
    if (d.authTimer) {
      clearTimeout(d.authTimer);
      d.authTimer = undefined;
    }
    this.eventClients.delete(ws);
    this.browsers.delete(ws);
    d.browser?.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.loginTickets.clear();
    for (const ws of this.eventClients) {
      try { ws.close(); } catch {}
    }
    this.eventClients.clear();
    for (const ws of this.browsers) ws.data.browser?.close();
    this.browsers.clear();
    this.server.stop(true);
    await this.link?.close();
    this.lib.directoryClose(this.dirHandle);
  }
}
