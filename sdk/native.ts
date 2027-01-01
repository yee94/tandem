import { CString, FFIType, dlopen, ptr, type Pointer } from "bun:ffi";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const TANDEM_ABI_MAJOR = 1;
export const TANDEM_ABI_MINOR = 1;

export const TANDEM_CAP_ACCOUNT = 1n << 0n;
export const TANDEM_CAP_SERVICES = 1n << 1n;
export const TANDEM_CAP_STREAM = 1n << 2n;
export const TANDEM_CAP_OBSERVE = 1n << 3n;
export const TANDEM_CAP_MEDIA = 1n << 4n;
export const TANDEM_CAP_OFFLINE_DIRECT = 1n << 5n;
export const TANDEM_CAP_ADAPTIVE_ROUTING = 1n << 6n;
export const TANDEM_CAP_RELAY_SET = 1n << 7n;
export const TANDEM_CAP_RELAY_CHAIN = 1n << 8n;
export const TANDEM_CAP_BASE =
  TANDEM_CAP_ACCOUNT |
  TANDEM_CAP_SERVICES |
  TANDEM_CAP_STREAM |
  TANDEM_CAP_OBSERVE |
  TANDEM_CAP_MEDIA |
  TANDEM_CAP_OFFLINE_DIRECT;
export const TANDEM_CAP_ALL = TANDEM_CAP_BASE | TANDEM_CAP_ADAPTIVE_ROUTING | TANDEM_CAP_RELAY_SET | TANDEM_CAP_RELAY_CHAIN;

export const TANDEM_STATUS = {
  OK: 0,
  ERR_INVALID_ARG: -1,
  ERR_BUFFER_TOO_SMALL: -2,
  ERR_INVALID_HANDLE: -3,
  ERR_BUSY: -4,
  ERR_UNSUPPORTED: -5,
  ERR_DENIED: -6,
  ERR_REVOKED: -7,
  ERR_STALE_MEMBERSHIP: -8,
  ERR_STALE_OFFER: -9,
  ERR_UNAVAILABLE: -10,
  ERR_CURSOR_EXPIRED: -11,
  ERR_WOULD_BLOCK: -12,
  ERR_CANCELLED: -13,
  ERR_DELIVERY_UNKNOWN: -14,
  ERR_TRANSPORT_BEFORE_DISPATCH: -15,
  ERR_INTERNAL: -16,
} as const;

export type OpenErrorCode =
  | "protocol_error"
  | "unavailable"
  | "transportFailedBeforeDispatch"
  | "stale_offer"
  | "unsupported"
  | "denied"
  | "revoked"
  | "cancelled"
  | "delivery_unknown"
  | "stale_membership"
  | "cursor_expired"
  | "would_block"
  | "invalid_arg"
  | "internal";

export class TandemError extends Error {
  readonly code: OpenErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: OpenErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`);
    this.name = "TandemError";
    this.code = code;
    this.details = details;
  }
}

const SYMBOLS = {
  tandem_record_encode: {
    args: [FFIType.u8, FFIType.u8, FFIType.u16, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
    returns: FFIType.i32,
  },
  tandem_record_feed: {
    args: [FFIType.u8, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64],
    returns: FFIType.i32,
  },
  tandem_abi_major: { args: [], returns: FFIType.u32 },
  tandem_abi_minor: { args: [], returns: FFIType.u32 },
  tandem_capabilities: { args: [], returns: FFIType.u64 },
  tandem_crypto_op: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_frame_seal: {
    args: [
      FFIType.ptr, FFIType.u64,
      FFIType.u8, FFIType.u32, FFIType.u64,
      FFIType.ptr, FFIType.u64,
      FFIType.ptr, FFIType.u64,
      FFIType.ptr,
    ],
    returns: FFIType.i32,
  },
  tandem_frame_open: {
    args: [
      FFIType.ptr, FFIType.u64,
      FFIType.ptr, FFIType.u64,
      FFIType.ptr, FFIType.ptr, FFIType.ptr,
      FFIType.ptr, FFIType.u64,
      FFIType.ptr,
    ],
    returns: FFIType.i32,
  },
  tandem_directory_open: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_directory_op: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_directory_close: { args: [FFIType.u64], returns: FFIType.i32 },
  tandem_network_open: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_network_op: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_network_close: { args: [FFIType.u64], returns: FFIType.i32 },
  tandem_stream_open: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_stream_op: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_stream_enqueue_lane: {
    args: [FFIType.u64, FFIType.u8, FFIType.u64, FFIType.ptr, FFIType.u64],
    returns: FFIType.i32,
  },
  tandem_stream_dequeue_lane: {
    args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_stream_close: { args: [FFIType.u64], returns: FFIType.i32 },
  tandem_media_open: { args: [FFIType.ptr], returns: FFIType.i32 },
  tandem_media_shard_counts: {
    args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_encode_shard: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_push_shard: {
    args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.u64],
    returns: FFIType.i32,
  },
  tandem_media_take_frame: {
    args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_feedback: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_prepare_input: {
    args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_receive_input: {
    args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.ptr],
    returns: FFIType.i32,
  },
  tandem_media_close: { args: [FFIType.u64], returns: FFIType.i32 },
  tandem_rt_thread_enter: { args: [], returns: FFIType.i32 },
  tandem_rt_thread_leave: { args: [], returns: FFIType.void },
  tandem_rt_last_trap_code: { args: [], returns: FFIType.i32 },
  tandem_rt_last_trap_msg: { args: [], returns: FFIType.ptr },
  tandem_rt_cdylib_last_trap: { args: [], returns: FFIType.i32 },
} as const;

type NativeLib = ReturnType<typeof dlopen<typeof SYMBOLS>>;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// TDL1 header, nonce, authentication tag and TDP2 header. The ABI still
// supplies the authoritative length and can request a larger output.
const FRAME_OVERHEAD = 16 + 24 + 16 + 9;
function ownedOutput(buffer: Uint8Array, length: number) {
  return length === buffer.length ? buffer : buffer.slice(0, length);
}

function bufPtr(buf: Uint8Array): Pointer | null {
  return buf.byteLength === 0 ? null : ptr(buf);
}

export function defaultLibraryFilename(platform: NodeJS.Platform = process.platform): string {
  switch (platform) {
    case "darwin":
      return "libtandem_sdk.dylib";
    case "linux":
      return "libtandem_sdk.so";
    case "win32":
      return "tandem_sdk.dll";
    default:
      throw new TandemError("unsupported", `Unsupported platform: ${platform}`);
  }
}

export function resolveLibraryPath(explicitPath?: string): string {
  if (explicitPath && explicitPath.length > 0) return explicitPath;
  const envPath = process.env.TANDEM_SDK_LIB_PATH;
  if (envPath && envPath.length > 0) return envPath;
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "build", defaultLibraryFilename());
}

export function verifyAbiHandshake(
  abiMajor: number,
  abiMinor: number,
  capabilities: bigint,
  requiredMajor = TANDEM_ABI_MAJOR,
  requiredCaps = TANDEM_CAP_BASE,
): void {
  if (abiMajor !== requiredMajor) {
    throw new TandemError(
      "unsupported",
      `Incompatible Tandem SDK ABI major version: expected ${requiredMajor}, got ${abiMajor}.${abiMinor}`,
    );
  }
  const missing = requiredCaps & ~capabilities;
  if (missing !== 0n) {
    throw new TandemError(
      "unsupported",
      `Tandem SDK missing required capabilities mask 0x${missing.toString(16)}`,
    );
  }
}

export class TandemNativeLibrary {
  readonly path: string;
  readonly abiMajor: number;
  readonly abiMinor: number;
  readonly capabilities: bigint;
  private readonly lib: NativeLib;
  // Synchronous polling often returns WOULD_BLOCK. Never give this storage to
  // the caller, and discard plaintext before another stream can use it.
  private pollBuffer?: Uint8Array;
  private takePolledBytes(buffer: Uint8Array, size: number) {
    if (buffer !== this.pollBuffer) return ownedOutput(buffer, size);
    const result = buffer.slice(0, size);
    buffer.fill(0, 0, size);
    return result;
  }
  private closed = false;

  constructor(libPath?: string, requiredCaps = TANDEM_CAP_BASE) {
    this.path = resolveLibraryPath(libPath);
    try {
      this.lib = dlopen(this.path, SYMBOLS);
    } catch (err) {
      throw new TandemError(
        "unsupported",
        `Failed to load Tandem native SDK at '${this.path}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      this.lib.symbols.tandem_rt_thread_enter();
      this.checkTrap("tandem_rt_thread_enter");

      const major = this.lib.symbols.tandem_abi_major();
      this.checkTrap("tandem_abi_major");
      const minor = this.lib.symbols.tandem_abi_minor();
      this.checkTrap("tandem_abi_minor");
      const caps = BigInt(this.lib.symbols.tandem_capabilities());
      this.checkTrap("tandem_capabilities");

      verifyAbiHandshake(major, minor, caps, TANDEM_ABI_MAJOR, requiredCaps);
      this.abiMajor = major;
      this.abiMinor = minor;
      this.capabilities = caps;
    } catch (err) {
      this.closed = true;
      try {
        this.lib.close();
      } catch {
        // ignore
      }
      throw err;
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new TandemError("unsupported", "Tandem native library is closed");
    }
  }

  private checkTrap(context: string): void {
    const trap = this.lib.symbols.tandem_rt_last_trap_code();
    if (trap !== 0) {
      const msgPtr = this.lib.symbols.tandem_rt_last_trap_msg();
      let msg = `trap during ${context}`;
      if (msgPtr !== null && msgPtr !== 0) {
        try {
          msg = new CString(msgPtr).toString();
        } catch {
          // keep fallback
        }
      }
      throw new TandemError("internal", `Blood runtime trap (${trap}): ${msg}`);
    }
  }

  private callJsonOp(
    context: string,
    invoke: (
      reqPtr: Pointer | null,
      reqLen: number,
      outPtr: Pointer | null,
      outCap: number,
      neededPtr: Pointer,
    ) => number,
    reqObj: Record<string, unknown>,
    legacyView?: () => Record<string, unknown>,
  ): Record<string, unknown> {
    this.ensureOpen();
    const reqBytes = encoder.encode(JSON.stringify(reqObj));
    const neededArr = new BigUint64Array(1);
    const neededPtr = ptr(neededArr);
    let outBuf = new Uint8Array(Math.max(4096, reqBytes.byteLength * 2));
    let rc = invoke(bufPtr(reqBytes), reqBytes.byteLength, bufPtr(outBuf), outBuf.byteLength, neededPtr);
    this.checkTrap(context);
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      const needed = Number(neededArr[0]!);
      if (!Number.isSafeInteger(needed) || needed <= outBuf.byteLength) {
        throw new TandemError("internal", `${context} returned an invalid required length`);
      }
      // A 1.0 handle already committed a write before reporting the short
      // buffer. Read back a committed view or fail closed, never resubmit it.
      if (this.abiMinor === 0) {
        if (legacyView) return legacyView();
        const op = String(reqObj.op);
        if (
          (context === "tandem_directory_op" &&
            ![
              "snapshot",
              "delta",
              "export_state",
              "issuer_info",
              "list_pending",
              "list_devices",
              "account_status",
              "join_app",
            ].includes(op)) ||
          (context === "tandem_network_op" &&
            !["watch_offers", "info", "select", "offline_check", "observe_drain"].includes(op)) ||
          context === "tandem_stream_op"
        ) {
          throw new TandemError("delivery_unknown", `${context} returned a short result after a legacy mutation`);
        }
      }
      // ABI 1.0 allocates a second snapshot id on retry. Only that legacy
      // read needs room for both decimal id fields growing across a boundary.
      const legacySnapshot = this.abiMinor === 0 && context === "tandem_directory_op" && reqObj.op === "snapshot";
      outBuf = new Uint8Array(needed + (legacySnapshot ? 64 : 0));
      rc = invoke(bufPtr(reqBytes), reqBytes.byteLength, bufPtr(outBuf), outBuf.byteLength, neededPtr);
      this.checkTrap(context);
    }
    if (rc !== TANDEM_STATUS.OK) {
      throw new TandemError(
        rc === TANDEM_STATUS.ERR_INVALID_HANDLE ? "cancelled" : "internal",
        `${context} failed with status ${rc}`,
      );
    }
    const len = Number(neededArr[0]!);
    return JSON.parse(decoder.decode(outBuf.subarray(0, len))) as Record<string, unknown>;
  }

  cryptoOp(req: Record<string, unknown>): Record<string, unknown> {
    return this.callJsonOp(
      "tandem_crypto_op",
      (rp, rl, op, oc, np) => this.lib.symbols.tandem_crypto_op(rp, rl, op, oc, np),
      req,
    );
  }

  sealFrame(txKey: Uint8Array, kind: number, streamId: number, seq: bigint, payload: Uint8Array): Uint8Array {
    this.ensureOpen();
    const neededArr = new BigUint64Array(1);
    let outBuf = new Uint8Array(payload.byteLength + FRAME_OVERHEAD);
    let rc = this.lib.symbols.tandem_frame_seal(
      bufPtr(txKey),
      txKey.byteLength,
      kind,
      streamId,
      seq,
      bufPtr(payload),
      payload.byteLength,
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_frame_seal");
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_frame_seal(
        bufPtr(txKey),
        txKey.byteLength,
        kind,
        streamId,
        seq,
        bufPtr(payload),
        payload.byteLength,
        bufPtr(outBuf),
        outBuf.byteLength,
        ptr(neededArr),
      );
      this.checkTrap("tandem_frame_seal");
    }
    if (rc !== TANDEM_STATUS.OK) {
      throw new TandemError("internal", `tandem_frame_seal failed: ${rc}`);
    }
    return ownedOutput(outBuf, Number(neededArr[0]!));
  }

  encodeRecord(format: 'tcp' | 'service', payload: Uint8Array, kind = 0, seq = 0) {
    this.ensureOpen();
    const service = format === 'service';
    if (payload.length > (service ? 4194304 : 131072) || !Number.isInteger(kind) || kind < 0 || kind > 255) {
      throw new TandemError('protocol_error','Invalid record size or type');
    }
    const out = new Uint8Array(payload.length + (service ? 9 : 4));
    const rc = this.lib.symbols.tandem_record_encode(service ? 1 : 0, kind, seq, bufPtr(payload), payload.length, ptr(out), out.length);
    this.checkTrap('tandem_record_encode');
    if (rc !== TANDEM_STATUS.OK) throw new TandemError('protocol_error','Invalid record');
    return out;
  }

  /** One bounded decoder per receive direction. Input may contain any fraction or number of records. */
  recordDecoder(format: 'tcp' | 'service') {
    const service = format === 'service';
    const header = service ? 9 : 4;
    const state = new Uint32Array(6);
    let scratch = new Uint8Array(header);
    const next = (input: Uint8Array) => {
      this.ensureOpen();
      const seq = state[3]!;
      for (;;) {
        const rc = this.lib.symbols.tandem_record_feed(service ? 1 : 0, bufPtr(input), input.length,
          ptr(scratch), scratch.length, ptr(state), state.length);
        this.checkTrap('tandem_record_feed');
        const size = state[4]!;
        if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL && size > scratch.length) {
          const grown = new Uint8Array(size);
          grown.set(scratch.subarray(0, state[0]));
          scratch = grown;
          continue;
        }
        if (rc === TANDEM_STATUS.ERR_WOULD_BLOCK) return null;
        if (rc !== TANDEM_STATUS.OK || !state[1]) throw new TandemError('protocol_error', 'Invalid stream record');
        const source = state[5] ? input : scratch;
        // Fragmented records transfer ownership of scratch to the reader.
        if (!state[5]) scratch = new Uint8Array(header);
        return {type:state[2]!, seq, payload:source.subarray(header, size), consumed:state[1]!, wireBytes:size};
      }
    };
    return {next, finish() {
      if (state[0]) throw new TandemError('protocol_error', 'Truncated stream record');
    }};
  }

  openFrame(
    rxKey: Uint8Array,
    wire: Uint8Array,
  ): { kind: number; streamId: number; seq: bigint; payload: Uint8Array } {
    this.ensureOpen();
    const kindArr = new Uint8Array(1);
    const streamIdArr = new Uint32Array(1);
    const seqArr = new BigUint64Array(1);
    const neededArr = new BigUint64Array(1);
    let outBuf = new Uint8Array(Math.max(0, wire.byteLength - FRAME_OVERHEAD));
    let rc = this.lib.symbols.tandem_frame_open(
      bufPtr(rxKey),
      rxKey.byteLength,
      bufPtr(wire),
      wire.byteLength,
      ptr(kindArr),
      ptr(streamIdArr),
      ptr(seqArr),
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_frame_open");
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_frame_open(
        bufPtr(rxKey),
        rxKey.byteLength,
        bufPtr(wire),
        wire.byteLength,
        ptr(kindArr),
        ptr(streamIdArr),
        ptr(seqArr),
        bufPtr(outBuf),
        outBuf.byteLength,
        ptr(neededArr),
      );
      this.checkTrap("tandem_frame_open");
    }
    if (rc !== TANDEM_STATUS.OK) {
      throw new TandemError("denied", `Authenticated TDL1 frame open failed (${rc})`);
    }
    return {
      kind: kindArr[0]!,
      streamId: streamIdArr[0]!,
      seq: seqArr[0]!,
      payload: ownedOutput(outBuf, Number(neededArr[0]!)),
    };
  }

  directoryOpen(seedHex = ""): bigint {
    this.ensureOpen();
    const seedBytes = encoder.encode(seedHex);
    const handleArr = new BigUint64Array(1);
    const rc = this.lib.symbols.tandem_directory_open(bufPtr(seedBytes), seedBytes.byteLength, ptr(handleArr));
    this.checkTrap("tandem_directory_open");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("internal", `tandem_directory_open failed: ${rc}`);
    return handleArr[0]!;
  }

  directoryOp(handle: bigint, req: Record<string, unknown>): Record<string, unknown> {
    return this.callJsonOp(
      "tandem_directory_op",
      (rp, rl, op, oc, np) => this.lib.symbols.tandem_directory_op(handle, rp, rl, op, oc, np),
      req,
    );
  }

  directoryClose(handle: bigint): number {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_directory_close(handle);
    this.checkTrap("tandem_directory_close");
    return rc;
  }

  networkOpen(config: Record<string, unknown>): bigint {
    this.ensureOpen();
    const cfgBytes = encoder.encode(JSON.stringify(config));
    const handleArr = new BigUint64Array(1);
    const rc = this.lib.symbols.tandem_network_open(bufPtr(cfgBytes), cfgBytes.byteLength, ptr(handleArr));
    this.checkTrap("tandem_network_open");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("invalid_arg", `tandem_network_open failed: ${rc}`);
    return handleArr[0]!;
  }

  networkOp(handle: bigint, req: Record<string, unknown>): Record<string, unknown> {
    return this.callJsonOp(
      "tandem_network_op",
      (rp, rl, op, oc, np) => this.lib.symbols.tandem_network_op(handle, rp, rl, op, oc, np),
      req,
      this.abiMinor === 0 && (req.op === "watch_apply_snapshot" || req.op === "watch_abort_snapshot")
        ? () => {
            const view = this.networkOp(handle, { op: "watch_offers" });
            const page = req.snapshotPage as { ok?: boolean; next?: string; cursor?: number } | undefined;
            return { ...view, swapped: !!page?.ok && !page.next && view.cursor === page.cursor && !view.staleReason };
          }
        : undefined,
    );
  }

  networkClose(handle: bigint): number {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_network_close(handle);
    this.checkTrap("tandem_network_close");
    return rc;
  }

  streamOpen(streamId: string, initialPath: string): bigint {
    this.ensureOpen();
    const sid = encoder.encode(streamId);
    const p = encoder.encode(initialPath);
    const handleArr = new BigUint64Array(1);
    const rc = this.lib.symbols.tandem_stream_open(bufPtr(sid), sid.byteLength, bufPtr(p), p.byteLength, ptr(handleArr));
    this.checkTrap("tandem_stream_open");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("invalid_arg", `tandem_stream_open failed: ${rc}`);
    return handleArr[0]!;
  }

  streamOp(handle: bigint, req: Record<string, unknown>): Record<string, unknown> {
    return this.callJsonOp(
      "tandem_stream_op",
      (rp, rl, op, oc, np) => this.lib.symbols.tandem_stream_op(handle, rp, rl, op, oc, np),
      req,
    );
  }

  streamEnqueueLane(handle: bigint, lane: number, seq: bigint, data: Uint8Array): number {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_stream_enqueue_lane(handle, lane, seq, bufPtr(data), data.byteLength);
    this.checkTrap("tandem_stream_enqueue_lane");
    return rc;
  }

  streamDequeueLane(handle: bigint, sizeHint = 0): { lane: number; seq: bigint; data: Uint8Array } | null {
    this.ensureOpen();
    const laneArr = new Uint8Array(1);
    const seqArr = new BigUint64Array(1);
    const neededArr = new BigUint64Array(1);
    // The scheduler can choose another lane. A hint only sizes the first
    // output, never selects the packet or changes the native length check.
    let outBuf = sizeHint > 0 && sizeHint <= 65536 && Number.isInteger(sizeHint)
      ? new Uint8Array(sizeHint)
      : (this.pollBuffer ??= new Uint8Array(65536));
    let rc = this.lib.symbols.tandem_stream_dequeue_lane(
      handle,
      ptr(laneArr),
      ptr(seqArr),
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_stream_dequeue_lane");
    if (rc === TANDEM_STATUS.ERR_WOULD_BLOCK) return null;
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_stream_dequeue_lane(
        handle,
        ptr(laneArr),
        ptr(seqArr),
        bufPtr(outBuf),
        outBuf.byteLength,
        ptr(neededArr),
      );
      this.checkTrap("tandem_stream_dequeue_lane");
    }
    if (rc !== TANDEM_STATUS.OK) return null;
    return { lane: laneArr[0]!, seq: seqArr[0]!, data: this.takePolledBytes(outBuf, Number(neededArr[0]!)) };
  }

  streamClose(handle: bigint): number {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_stream_close(handle);
    this.checkTrap("tandem_stream_close");
    return rc;
  }

  mediaOpen(): bigint {
    this.ensureOpen();
    const handleArr = new BigUint64Array(1);
    const rc = this.lib.symbols.tandem_media_open(ptr(handleArr));
    this.checkTrap("tandem_media_open");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("internal", `tandem_media_open failed: ${rc}`);
    return handleArr[0]!;
  }

  mediaShardCounts(handle: bigint, frameLen: number): { dataShards: number; parityShards: number } {
    this.ensureOpen();
    const dArr = new BigUint64Array(1);
    const pArr = new BigUint64Array(1);
    const rc = this.lib.symbols.tandem_media_shard_counts(handle, BigInt(frameLen), ptr(dArr), ptr(pArr));
    this.checkTrap("tandem_media_shard_counts");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("internal", `tandem_media_shard_counts failed: ${rc}`);
    return { dataShards: Number(dArr[0]!), parityShards: Number(pArr[0]!) };
  }

  mediaEncodeShard(handle: bigint, frame: Uint8Array, index: number): Uint8Array {
    this.ensureOpen();
    const neededArr = new BigUint64Array(1);
    let outBuf = new Uint8Array(1200);
    let rc = this.lib.symbols.tandem_media_encode_shard(
      handle,
      bufPtr(frame),
      frame.byteLength,
      BigInt(index),
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_media_encode_shard");
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_media_encode_shard(
        handle,
        bufPtr(frame),
        frame.byteLength,
        BigInt(index),
        bufPtr(outBuf),
        outBuf.byteLength,
        ptr(neededArr),
      );
      this.checkTrap("tandem_media_encode_shard");
    }
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("invalid_arg", `tandem_media_encode_shard failed: ${rc}`);
    return outBuf.slice(0, Number(neededArr[0]!));
  }

  mediaPushShard(handle: bigint, seq: bigint, shard: Uint8Array, nowNs: bigint): void {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_media_push_shard(handle, seq, bufPtr(shard), shard.byteLength, nowNs);
    this.checkTrap("tandem_media_push_shard");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("internal", `tandem_media_push_shard failed: ${rc}`);
  }

  mediaTakeFrame(handle: bigint, nowNs: bigint): Uint8Array | null {
    this.ensureOpen();
    const neededArr = new BigUint64Array(1);
    let outBuf = this.pollBuffer ??= new Uint8Array(65536);
    let rc = this.lib.symbols.tandem_media_take_frame(handle, nowNs, bufPtr(outBuf), outBuf.byteLength, ptr(neededArr));
    this.checkTrap("tandem_media_take_frame");
    if (rc === TANDEM_STATUS.ERR_WOULD_BLOCK) return null;
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_media_take_frame(handle, nowNs, bufPtr(outBuf), outBuf.byteLength, ptr(neededArr));
      this.checkTrap("tandem_media_take_frame");
    }
    if (rc !== TANDEM_STATUS.OK) return null;
    return this.takePolledBytes(outBuf, Number(neededArr[0]!));
  }

  mediaPrepareInput(handle: bigint, rawEvent: Uint8Array): { seq: bigint; reliable: boolean; payload: Uint8Array } {
    this.ensureOpen();
    const seqArr = new BigUint64Array(1);
    const relArr = new Uint8Array(1);
    const neededArr = new BigUint64Array(1);
    const outBuf = new Uint8Array(128);
    const rc = this.lib.symbols.tandem_media_prepare_input(
      handle,
      bufPtr(rawEvent),
      rawEvent.byteLength,
      ptr(seqArr),
      ptr(relArr),
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_media_prepare_input");
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("invalid_arg", `tandem_media_prepare_input failed: ${rc}`);
    return { seq: seqArr[0]!, reliable: relArr[0]! !== 0, payload: outBuf.slice(0, Number(neededArr[0]!)) };
  }

  mediaReceiveInput(handle: bigint, seq: bigint, payload: Uint8Array, nowNs: bigint): Uint8Array[] {
    this.ensureOpen();
    const neededArr = new BigUint64Array(1);
    let outBuf = new Uint8Array(4096);
    let rc = this.lib.symbols.tandem_media_receive_input(
      handle,
      seq,
      bufPtr(payload),
      payload.byteLength,
      nowNs,
      bufPtr(outBuf),
      outBuf.byteLength,
      ptr(neededArr),
    );
    this.checkTrap("tandem_media_receive_input");
    if (rc === TANDEM_STATUS.ERR_BUFFER_TOO_SMALL) {
      outBuf = new Uint8Array(Number(neededArr[0]!));
      rc = this.lib.symbols.tandem_media_receive_input(
        handle,
        seq,
        bufPtr(payload),
        payload.byteLength,
        nowNs,
        bufPtr(outBuf),
        outBuf.byteLength,
        ptr(neededArr),
      );
      this.checkTrap("tandem_media_receive_input");
    }
    if (rc !== TANDEM_STATUS.OK) throw new TandemError("invalid_arg", `tandem_media_receive_input failed: ${rc}`);
    const parsed = JSON.parse(decoder.decode(outBuf.subarray(0, Number(neededArr[0]!)))) as { eventsHex?: string[] };
    return (parsed.eventsHex ?? []).map((h) => hexToBytes(h));
  }

  mediaClose(handle: bigint): number {
    this.ensureOpen();
    const rc = this.lib.symbols.tandem_media_close(handle);
    this.checkTrap("tandem_media_close");
    return rc;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.lib.symbols.tandem_rt_thread_leave();
    } catch {
      // ignore
    }
    this.lib.close();
  }
}

export function hexToBytes(hex: string): Uint8Array {
  if (typeof Uint8Array.fromHex === 'function') return Uint8Array.fromHex(hex);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  if (typeof bytes.toHex === 'function') return bytes.toHex();
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i]!.toString(16).padStart(2, "0");
  }
  return s;
}

const libraryCache = new Map<string, TandemNativeLibrary>();

export function getNativeLibrary(libPath?: string): TandemNativeLibrary {
  const resolved = resolveLibraryPath(libPath);
  const existing = libraryCache.get(resolved);
  if (existing && !existing.isClosed) return existing;
  const lib = new TandemNativeLibrary(resolved);
  libraryCache.set(resolved, lib);
  return lib;
}
