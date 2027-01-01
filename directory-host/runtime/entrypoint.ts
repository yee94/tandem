import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sdkRoot = process.env.TANDEM_SDK_ROOT || "/opt/tandem-sdk";
const serverModulePath = join(sdkRoot, "sdk", "server.ts");

function fail(message: string): never {
  console.error(`directory-host: FATAL: ${message}`);
  process.exit(1);
}

function requireNonRoot(): void {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    fail("refusing to run as root (uid=0)");
  }
}

function validatePublicDirectoryUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    fail(`TANDEM_PUBLIC_DIRECTORY_URL is not a valid URL: ${raw}`);
  }
  if (u.protocol !== "https:") {
    fail(`plaintext HTTP is forbidden for TANDEM_PUBLIC_DIRECTORY_URL (must use https://, got ${u.protocol})`);
  }
  if (u.username || u.password) {
    fail("TANDEM_PUBLIC_DIRECTORY_URL must not contain credentials");
  }
  if (u.search || u.hash) {
    fail("TANDEM_PUBLIC_DIRECTORY_URL must not contain query or fragment");
  }
  return u;
}

function validatePublicRelayUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    fail(`TANDEM_PUBLIC_RELAY_URL is not a valid URL: ${raw}`);
  }
  if (u.protocol !== "wss:") {
    fail(`plaintext WS is forbidden for TANDEM_PUBLIC_RELAY_URL (must use wss://, got ${u.protocol})`);
  }
  if (u.username || u.password) {
    fail("TANDEM_PUBLIC_RELAY_URL must not contain credentials");
  }
  if (u.search || u.hash) {
    fail("TANDEM_PUBLIC_RELAY_URL must not contain query or fragment");
  }
  return u;
}

function atomicWriteFile(destPath: string, content: string, mode: number): void {
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  chmodSync(tmpPath, mode);
  renameSync(tmpPath, destPath);
}

async function main(): Promise<void> {
  requireNonRoot();

  const rawDirUrl = (process.env.TANDEM_PUBLIC_DIRECTORY_URL || "").trim();
  if (!rawDirUrl) {
    fail("TANDEM_PUBLIC_DIRECTORY_URL is required (must be https://...)");
  }
  const dirUrl = validatePublicDirectoryUrl(rawDirUrl);
  const normalizedDirUrl = dirUrl.toString().replace(/\/+$/, "");

  const rawRelayUrl =
    (process.env.TANDEM_PUBLIC_RELAY_URL || "").trim() ||
    `${normalizedDirUrl.replace(/^https:/, "wss:")}/v1/relay/service-v1`;
  const relayUrl = validatePublicRelayUrl(rawRelayUrl);
  const normalizedRelayUrl = relayUrl.toString().replace(/\/+$/, "");

  const dataDir = (process.env.TANDEM_DATA_DIR || "/data").trim();
  const publicDir = (process.env.TANDEM_PUBLIC_DIR || "/public").trim();
  const internalHost = (process.env.TANDEM_INTERNAL_HOST || "0.0.0.0").trim();
  const internalPort = Number(process.env.TANDEM_INTERNAL_PORT || "8780");
  const publicPort = Number(process.env.TANDEM_LINK_PUBLIC_PORT || "8082");
  if (!Number.isInteger(publicPort) || publicPort < 1 || publicPort > 65535) fail('Invalid TANDEM_LINK_PUBLIC_PORT');
  const nativeLibPath = (process.env.TANDEM_SDK_LIB_PATH || join(sdkRoot, "build", "libtandem_sdk.so")).trim();

  if (!Number.isInteger(internalPort) || internalPort < 1 || internalPort > 65535) {
    fail(`invalid TANDEM_INTERNAL_PORT: ${process.env.TANDEM_INTERNAL_PORT}`);
  }
  if (!existsSync(serverModulePath)) {
    fail(`missing SDK server module at ${serverModulePath}`);
  }
  if (!existsSync(nativeLibPath)) {
    fail(`missing native SDK library at ${nativeLibPath}`);
  }

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(publicDir, { recursive: true, mode: 0o755 });

  const lockMetaPath = join(dataDir, ".directory.lock.meta");
  atomicWriteFile(
    lockMetaPath,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + "\n",
    0o600,
  );

  const { TandemDirectoryServer } = await import(serverModulePath);
  const server = await TandemDirectoryServer.start({
    allowDeviceRelays: process.env.TANDEM_ALLOW_DEVICE_RELAYS !== 'false',
    relayOperators: JSON.parse(process.env.TANDEM_RELAY_OPERATORS || '{}'),
    allowSelfRegistration: process.env.TANDEM_ALLOW_SELF_REGISTRATION === "true",
    host: internalHost,
    port: internalPort,
    link: process.env.TANDEM_LEGACY_LINK === 'false' ? false : { binary: join(sdkRoot, 'build', 'tandem-link'), bind: internalHost, port: 8082, publicPort },
    dataDir,
    nativeLibPath,
  });

  // Tighten persisted private files
  for (const sensitive of ["issuer.seed", "directory-state.json"]) {
    const p = join(dataDir, sensitive);
    if (existsSync(p)) {
      chmodSync(p, 0o600);
    }
  }

  // Publish public client profile.json strictly containing ONLY directoryUrl, issuerId, relayUrl
  const publicProfile = {
    directoryUrl: normalizedDirUrl,
    issuerId: server.issuerId,
    relayUrl: normalizedRelayUrl,
  };
  const profilePath = join(publicDir, "profile.json");
  atomicWriteFile(profilePath, JSON.stringify(publicProfile, null, 2) + "\n", 0o644);

  console.log(
    JSON.stringify({
      event: "directory_host_ready",
      internalBind: `${internalHost}:${server.port}`,
      directoryUrl: publicProfile.directoryUrl,
      relayUrl: publicProfile.relayUrl,
      issuerId: publicProfile.issuerId,
      profilePath,
    }),
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ event: "directory_host_shutdown", signal }));
    try {
      await server.close();
    } catch (err) {
      console.error("directory-host: error during shutdown:", err);
    }
    try {
      unlinkSync(lockMetaPath);
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("directory-host: unhandled startup error:", err);
  process.exit(1);
});
