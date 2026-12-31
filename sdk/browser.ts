import {
  TandemError,
  getNativeLibrary,
  hexToBytes,
  type OpenErrorCode,
} from "./native.ts";
import type { Offer } from "./network.ts";

export async function answerLinkChallenge(raw: string, deviceId: string, peerPkHex: string,
  sign: (message: string) => Promise<string> | string, nativeLibPath?: string) {
  const {pkHex, rendezvous, challengeHex} = JSON.parse(raw);
  const lib = getNativeLibrary(nativeLibPath);
  const body = lib.cryptoOp({op:'service_join_body',client:true,pkHex,deviceId,peerPkHex,rendezvous,challengeHex});
  if (!body.ok || typeof body.plaintext !== 'string') throw new TandemError('denied','Invalid link challenge');
  const signature = await sign(body.plaintext);
  const sealed = lib.cryptoOp({op:'seal',pkHex,message:`${body.plaintext}|${signature}`});
  if (!sealed.ok || typeof sealed.cipherHex !== 'string') throw new TandemError('denied','Invalid link response');
  return hexToBytes(sealed.cipherHex);
}

export interface BrowserClientConfig {
  directoryUrl: string;
  relayUrl: string;
  issuerId: string;
  appId: string;
  accountId: string;
  networkId: string;
  deviceId: string;
  instanceId: string;
  appGrant: string;
  /** Ed25519 secret key hex (for standalone browser device keys). Either deviceSkHex or sign is required. */
  deviceSkHex?: string;
  /** Custom Ed25519 detached signer returning 128-hex signature (e.g. WebCrypto / hardware key / delegate). */
  sign?: (message: string) => Promise<string> | string;
  nativeLibPath?: string;
}

const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: false });
const TDP2_DATA = 2;
const TDP2_FIN = 3;

function canonicalOfferKey(k: Offer["key"]): string {
  return `${k.issuerId}|${k.accountId}|${k.networkId}|${k.appId}|${k.deviceId}|${k.instanceId}|${k.service}|${k.offerId}`;
}

function makeNonce(): string {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let out = "";
  for (let i = 0; i < buf.length; i++) out += buf[i]!.toString(16).padStart(2, "0");
  return out;
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/**
 * T5.4 Restricted Browser Encrypted WebSocket Client.
 * Uses ONLY standard WebSocket + HTTP(S) without assuming raw TCP or UDP sockets,
 * while enforcing the exact same Ed25519 HTTP/WS authentication, target-bound relay dial,
 * mutual Ed25519 `service-v1` open/ready verification, X25519 ephemeral session keys,
 * and TDL1/TDP2 XChaCha20-Poly1305 end-to-end encryption (zero signature bypasses).
 */
export class TandemBrowserClient {
  private readonly cfg: BrowserClientConfig;

  constructor(cfg: BrowserClientConfig) {
    this.cfg = cfg;
  }

  private async signMessage(message: string): Promise<string> {
    if (this.cfg.sign) {
      const sig = await this.cfg.sign(message);
      if (typeof sig === "string" && sig.length === 128) return sig;
      throw new TandemError("denied", "Browser signer returned invalid Ed25519 signature");
    }
    if (this.cfg.deviceSkHex) {
      const lib = getNativeLibrary(this.cfg.nativeLibPath);
      const out = lib.cryptoOp({ op: "sign", skHex: this.cfg.deviceSkHex, message });
      if (out.ok && typeof out.sigHex === "string" && out.sigHex.length === 128) {
        return out.sigHex;
      }
      throw new TandemError("denied", "Browser Ed25519 signing failed");
    }
    throw new TandemError("denied", "Browser client requires Ed25519 signer (deviceSkHex or sign callback)");
  }

  async listOffers(service: string, major = 1): Promise<Offer[]> {
    const bodyText = JSON.stringify({
      op: "snapshot",
      networkId: this.cfg.networkId,
      appId: this.cfg.appId,
      deviceId: this.cfg.deviceId,
      instanceId: this.cfg.instanceId,
      appGrant: this.cfg.appGrant,
      service,
      major,
      pageSize: 64,
      snapshotId: "",
      page: 0,
    });
    const timestamp = Date.now();
    const nonce = makeNonce();
    const bodyHash = sha256Hex(te.encode(bodyText));
    const canonical = `Tandem/http-auth/v1|POST|/v1/directory/op|${this.cfg.issuerId}|${this.cfg.deviceId}|${timestamp}|${nonce}|${bodyHash}`;
    const sigHex = await this.signMessage(canonical);

    const resp = await fetch(`${this.cfg.directoryUrl}/v1/directory/op`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tandem-auth-version": "1",
        "x-tandem-device-id": this.cfg.deviceId,
        "x-tandem-timestamp": String(timestamp),
        "x-tandem-nonce": nonce,
        "x-tandem-signature": sigHex,
      },
      body: bodyText,
    });
    const out = (await resp.json()) as { ok?: boolean; error?: string; items?: Offer[] };
    if (!out.ok) {
      throw new TandemError((out.error as OpenErrorCode) ?? "denied", `Browser snapshot failed: ${String(out.error)}`);
    }
    return out.items ?? [];
  }

  async invokeOnce(offer: Offer, purpose: string, payload: Uint8Array): Promise<Uint8Array> {
    const lib = getNativeLibrary(this.cfg.nativeLibPath);
    const openId = `br-${Date.now()}-${makeNonce().slice(0, 12)}`;
    const streamId = `str-${openId}`;

    const eph = lib.cryptoOp({ op: "ephemeral" });
    if (!eph.ok) {
      throw new TandemError("internal", "Failed to generate ephemeral X25519 key");
    }
    const ephPkHex = String(eph.pkHex);
    const ephSkHex = String(eph.skHex);

    const canonical = canonicalOfferKey(offer.key);
    const openSignBody = `Tandem/service-v1|${openId}|${streamId}|${canonical}|${offer.generation}|${offer.revision}|${purpose}|${ephPkHex}`;
    const openSigHex = await this.signMessage(openSignBody);

    const wsTs = Date.now();
    const wsNonce = makeNonce();
    const wsAuthCanonical = `Tandem/ws-auth/v1|dial|${this.cfg.issuerId}|${this.cfg.accountId}|${this.cfg.networkId}|${this.cfg.appId}|${this.cfg.deviceId}|${this.cfg.instanceId}|${openId}|${offer.key.deviceId}|${offer.key.instanceId}|${wsTs}|${wsNonce}`;
    const wsAuthSigHex = await this.signMessage(wsAuthCanonical);

    return await new Promise<Uint8Array>((resolve, reject) => {
      // Connect to bare relay URL — zero identity/grant/target fields in URL query!
      const ws = new WebSocket(this.cfg.relayUrl);
      ws.binaryType = "arraybuffer";
      let settled = false;
      let matched = false;
      let challenged = false;
      let ready = false;
      let rxKey: Uint8Array | null = null;
      let txKey: Uint8Array | null = null;
      const chunks: Uint8Array[] = [];

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(err);
      };

      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            type: "auth",
            v: 1,
            role: "dial",
            issuerId: this.cfg.issuerId,
            accountId: this.cfg.accountId,
            networkId: this.cfg.networkId,
            appId: this.cfg.appId,
            deviceId: this.cfg.deviceId,
            instanceId: this.cfg.instanceId,
            appGrant: this.cfg.appGrant,
            sessionId: openId,
            targetDeviceId: offer.key.deviceId,
            targetInstanceId: offer.key.instanceId,
            timestamp: wsTs,
            nonce: wsNonce,
            sigHex: wsAuthSigHex,
          }),
        );
      });

      ws.addEventListener("error", () =>
        fail(new TandemError(ready ? "delivery_unknown" : "transportFailedBeforeDispatch", "Browser WS error")),
      );
      ws.addEventListener("close", (ev) => {
        if (settled) return;
        if (ev.code === 4003) {
          fail(new TandemError("revoked", "Browser relay rejected: revoked"));
        } else if (ev.code === 4001) {
          fail(new TandemError("denied", `Browser relay rejected: ${ev.reason || "denied"}`));
        } else {
          fail(
            new TandemError(
              ready ? "delivery_unknown" : "transportFailedBeforeDispatch",
              `Browser WS closed (${ev.code}: ${ev.reason || "closed"})`,
            ),
          );
        }
      });

      ws.addEventListener("message", (ev) => {
        if (settled) return;
        if (!challenged && typeof ev.data === 'string') {
          challenged = true;
          void answerLinkChallenge(ev.data, this.cfg.deviceId, offer.key.deviceId, message => this.signMessage(message), this.cfg.nativeLibPath)
            .then(box => ws.send(box)).catch(fail);
          return;
        }
        const raw =
          ev.data instanceof ArrayBuffer
            ? new Uint8Array(ev.data)
            : typeof ev.data === "string"
              ? te.encode(ev.data)
              : new Uint8Array(ev.data as ArrayBufferLike);
        if (!matched) {
          if (challenged && raw.byteLength === 1 && raw[0] === 50) {
            matched = true;
            // Send signed service-v1 open with ZERO business payload
            ws.send(
              te.encode(
                JSON.stringify({
                  v: 1,
                  scope: "service-v1",
                  mode: "open",
                  openId,
                  streamId,
                  offerKey: offer.key,
                  generation: offer.generation,
                  revision: offer.revision,
                  purpose,
                  callerGrant: this.cfg.appGrant,
                  caller: {
                    issuerId: this.cfg.issuerId,
                    accountId: this.cfg.accountId,
                    networkId: this.cfg.networkId,
                    appId: this.cfg.appId,
                    deviceId: this.cfg.deviceId,
                    instanceId: this.cfg.instanceId,
                  },
                  ephPkHex,
                  sigHex: openSigHex,
                }),
              ),
            );
          }
          return;
        }
        if (!ready) {
          let reply: { ok?: boolean; code?: string; ephPkHex?: string; sigHex?: string };
          try {
            reply = JSON.parse(td.decode(raw)) as { ok?: boolean; code?: string; ephPkHex?: string; sigHex?: string };
          } catch {
            return fail(new TandemError("transportFailedBeforeDispatch", "Malformed target ready reply"));
          }
          if (!reply.ok) {
            return fail(new TandemError((reply.code as OpenErrorCode) ?? "denied", "Target rejected browser open"));
          }
          const peerEphPkHex = String(reply.ephPkHex ?? "");
          const peerSigHex = String(reply.sigHex ?? "");
          const replyBody = `Tandem/service-v1/ready|${openId}|${streamId}|${canonical}|${offer.generation}|${offer.revision}|${ephPkHex}|${peerEphPkHex}`;
          const ver = lib.cryptoOp({
            op: "verify",
            pkHex: offer.key.deviceId,
            message: replyBody,
            sigHex: peerSigHex,
          });
          if (!ver.ok || !ver.valid) {
            return fail(new TandemError("denied", "Target ready signature verification failed"));
          }
          const kx = lib.cryptoOp({
            op: "derive_session_keys",
            client: true,
            pkHex: ephPkHex,
            skHex: ephSkHex,
            peerPkHex: peerEphPkHex,
          });
          if (!kx.ok) {
            return fail(new TandemError("internal", "Session key derivation failed"));
          }
          rxKey = hexToBytes(String(kx.rxHex));
          txKey = hexToBytes(String(kx.txHex));
          ready = true;
          // Send encrypted DATA + FIN over the WebSocket relay
          ws.send(lib.sealFrame(txKey, TDP2_DATA, 1, 1n, payload));
          ws.send(lib.sealFrame(txKey, TDP2_FIN, 1, 2n, new Uint8Array(0)));
          return;
        }
        if (!rxKey) return;
        let opened: { kind: number; payload: Uint8Array };
        try {
          opened = lib.openFrame(rxKey, raw);
        } catch {
          return fail(new TandemError("denied", "Encrypted frame authentication failed"));
        }
        if (opened.kind === TDP2_DATA) {
          chunks.push(opened.payload);
        } else if (opened.kind === TDP2_FIN) {
          settled = true;
          const total = chunks.reduce((a, b) => a + b.byteLength, 0);
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          ws.close();
          resolve(merged);
        }
      });
    });
  }
}
