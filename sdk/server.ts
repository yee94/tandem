import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { TandemError, getNativeLibrary, type TandemNativeLibrary } from "./native.ts";

export interface DirectoryServerOptions {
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
const MAX_RELAY_HOSTS = 4096;
const MAX_PENDING_DIALERS = 256;
const MAX_PENDING_FRAMES_PER_DIALER = 16;
const MAX_PENDING_BYTES_PER_DIALER = 256 * 1024;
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
  kind?: "events" | "relay-host" | "relay-dial" | "relay-accept";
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

interface PendingDialer {
  ws: ServerWebSocket<WsData>;
  queue: Uint8Array[];
  queuedBytes: number;
  accountId: string;
  networkId: string;
  appId: string;
  dialerDeviceId: string;
  dialerInstanceId: string;
  targetDeviceId: string;
  targetInstanceId: string;
  timer: ReturnType<typeof setTimeout>;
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

function scopedRelayHostKey(
  accountId: string,
  networkId: string,
  appId: string,
  deviceId: string,
  instanceId: string,
): string {
  return `${accountId}|${networkId}|${appId}|${deviceId}|${instanceId}`;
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

  // Authenticated relay hosts: key = `${accountId}|${networkId}|${appId}|${deviceId}|${instanceId}`
  private readonly relayHosts = new Map<string, ServerWebSocket<WsData>>();
  // Bounded pending dialers waiting for matching authenticated accept WS: key = sessionId
  private readonly pendingDialers = new Map<string, PendingDialer>();
  // Paired relay sockets: ws -> peerWs
  private readonly pairedRelay = new Map<ServerWebSocket<WsData>, ServerWebSocket<WsData>>();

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
    if (!PUBLIC_DIRECTORY_OPS.has(op)) {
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
    const out = this.executeDirectoryOp(sanitized, serverNow);
    const status = out.error === "internal" && out.reason === "persist_failed" ? 500 : 200;
    return Response.json(out, { status });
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
    for (const [k, ws] of [...this.relayHosts.entries()]) {
      if (ws.data.accountId === accountId && ws.data.deviceId === deviceId) {
        this.relayHosts.delete(k);
        try { ws.close(code, reason); } catch {}
      }
    }
    for (const [sid, pending] of [...this.pendingDialers.entries()]) {
      if (
        pending.accountId === accountId &&
        (pending.dialerDeviceId === deviceId || pending.targetDeviceId === deviceId)
      ) {
        clearTimeout(pending.timer);
        this.pendingDialers.delete(sid);
        try { pending.ws.close(code, reason); } catch {}
      }
    }
    for (const [ws, peer] of [...this.pairedRelay.entries()]) {
      if (ws.data.accountId === accountId && ws.data.deviceId === deviceId) {
        this.pairedRelay.delete(ws);
        this.pairedRelay.delete(peer);
        try { ws.close(code, reason); } catch {}
        try { peer.close(code, reason); } catch {}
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
        : role === "host" || role === "dial" || role === "accept";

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
      ws.data.kind = "events";
      this.eventClients.add(ws);
      ws.send(JSON.stringify({ type: "auth_ok", role: "events" }));
      return;
    }

    if (role === "host") {
      const hostKey = scopedRelayHostKey(accountId, networkId, appId, deviceId, instanceId);
      const prev = this.relayHosts.get(hostKey);
      if (!prev && this.relayHosts.size >= MAX_RELAY_HOSTS) {
        ws.close(4013, "capacity_exceeded");
        return;
      }
      ws.data.kind = "relay-host";
      this.relayHosts.set(hostKey, ws);
      if (prev && prev !== ws) {
        try { prev.close(4001, "superseded"); } catch {}
      }
      ws.send(JSON.stringify({ type: "auth_ok", role: "host" }));
      return;
    }

    if (role === "dial") {
      if (!sessionId || !HEX64_RE.test(targetDeviceId) || !targetInstanceId) {
        ws.close(4001, "invalid_auth");
        return;
      }
      if (this.pendingDialers.has(sessionId)) {
        ws.close(4009, "session_exists");
        return;
      }
      if (this.pendingDialers.size >= MAX_PENDING_DIALERS) {
        ws.close(4013, "capacity_exceeded");
        return;
      }
      // Strictly look up target ONLY within the SAME authenticated (accountId, networkId, appId)!
      const targetKey = scopedRelayHostKey(accountId, networkId, appId, targetDeviceId, targetInstanceId);
      const hostWs = this.relayHosts.get(targetKey);
      if (!hostWs) {
        ws.close(4004, "host_unavailable");
        return;
      }
      ws.data.kind = "relay-dial";
      const timer = setTimeout(() => {
        const p = this.pendingDialers.get(sessionId);
        if (p && p.ws === ws) {
          this.pendingDialers.delete(sessionId);
          try { ws.close(4008, "match_timeout"); } catch {}
        }
      }, RELAY_MATCH_TIMEOUT_MS);
      this.pendingDialers.set(sessionId, {
        ws,
        queue: [],
        queuedBytes: 0,
        accountId,
        networkId,
        appId,
        dialerDeviceId: deviceId,
        dialerInstanceId: instanceId,
        targetDeviceId,
        targetInstanceId,
        timer,
      });
      try {
        hostWs.send(
          JSON.stringify({
            type: "incoming_relay",
            sessionId,
            dialerDeviceId: deviceId,
            dialerInstanceId: instanceId,
          }),
        );
      } catch {
        clearTimeout(timer);
        this.pendingDialers.delete(sessionId);
        ws.close(4004, "host_unavailable");
      }
      return;
    }

    if (role === "accept") {
      if (!sessionId) {
        ws.close(4001, "invalid_auth");
        return;
      }
      const pending = this.pendingDialers.get(sessionId);
      if (!pending) {
        ws.close(4004, "session_not_found");
        return;
      }
      // Strict target binding: ONLY the exact intended target (accountId, networkId, appId, deviceId, instanceId) may accept!
      if (
        pending.accountId !== accountId ||
        pending.networkId !== networkId ||
        pending.appId !== appId ||
        pending.targetDeviceId !== deviceId ||
        pending.targetInstanceId !== instanceId
      ) {
        ws.close(4001, "target_mismatch");
        return;
      }
      clearTimeout(pending.timer);
      this.pendingDialers.delete(sessionId);
      ws.data.kind = "relay-accept";
      this.pairedRelay.set(pending.ws, ws);
      this.pairedRelay.set(ws, pending.ws);
      // Signal matched ('1') to both ends and flush any buffered opaque ciphertext frames
      pending.ws.send(new Uint8Array([49]));
      ws.send(new Uint8Array([49]));
      for (const frameBuf of pending.queue) {
        ws.send(frameBuf);
      }
    }
  }

  private onWsMessage(ws: ServerWebSocket<WsData>, message: string | Buffer | Uint8Array): void {
    const d = ws.data;
    if (!d.authenticated) {
      this.authenticateWsFirstFrame(ws, message);
      return;
    }
    if (d.kind === "relay-dial" || d.kind === "relay-accept") {
      const bytes =
        typeof message === "string"
          ? te.encode(message)
          : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
      if (bytes.byteLength > MAX_WS_RELAY_FRAME_BYTES) {
        ws.close(1009, "frame_too_large");
        return;
      }
      const peer = this.pairedRelay.get(ws);
      if (peer) {
        peer.send(bytes);
        return;
      }
      if (d.kind === "relay-dial" && d.sessionId) {
        const pending = this.pendingDialers.get(d.sessionId);
        if (
          pending &&
          pending.queue.length < MAX_PENDING_FRAMES_PER_DIALER &&
          pending.queuedBytes + bytes.byteLength <= MAX_PENDING_BYTES_PER_DIALER
        ) {
          pending.queue.push(bytes.slice());
          pending.queuedBytes += bytes.byteLength;
        }
      }
    }
  }

  private onWsClose(ws: ServerWebSocket<WsData>): void {
    const d = ws.data;
    if (d.authTimer) {
      clearTimeout(d.authTimer);
      d.authTimer = undefined;
    }
    this.eventClients.delete(ws);
    if (d.kind === "relay-host" && d.accountId && d.networkId && d.appId && d.deviceId && d.instanceId) {
      const key = scopedRelayHostKey(d.accountId, d.networkId, d.appId, d.deviceId, d.instanceId);
      if (this.relayHosts.get(key) === ws) this.relayHosts.delete(key);
    }
    if (d.kind === "relay-dial" && d.sessionId) {
      const pending = this.pendingDialers.get(d.sessionId);
      if (pending && pending.ws === ws) {
        clearTimeout(pending.timer);
        this.pendingDialers.delete(d.sessionId);
      }
    }
    const peer = this.pairedRelay.get(ws);
    if (peer) {
      this.pairedRelay.delete(ws);
      this.pairedRelay.delete(peer);
      try {
        peer.close();
      } catch {
        // ignore
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.loginTickets.clear();
    for (const pending of this.pendingDialers.values()) {
      clearTimeout(pending.timer);
      try { pending.ws.close(); } catch {}
    }
    this.pendingDialers.clear();
    for (const ws of this.eventClients) {
      try { ws.close(); } catch {}
    }
    this.eventClients.clear();
    for (const ws of this.relayHosts.values()) {
      try { ws.close(); } catch {}
    }
    this.relayHosts.clear();
    for (const ws of this.pairedRelay.keys()) {
      try { ws.close(); } catch {}
    }
    this.pairedRelay.clear();
    this.server.stop(true);
    this.lib.directoryClose(this.dirHandle);
  }
}
