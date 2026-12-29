import { readFileSync, writeFileSync } from 'node:fs';

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const version = requireEnv('MOBILE_VERSION');
const buildRaw = requireEnv('MOBILE_BUILD');
const channelRaw = (process.env.MOBILE_CHANNEL || (version.includes('-') ? 'beta' : 'stable')).trim().toLowerCase();
const androidUrl = requireEnv('MOBILE_ANDROID_URL');
const iosUrl = requireEnv('MOBILE_IOS_URL');
const outputPath = process.env.MOBILE_MANIFEST_OUT?.trim() || 'build/mobile-manifest.tsv';

let shaHex = process.env.MOBILE_ANDROID_SHA256?.trim() || '';
if (!shaHex && process.env.MOBILE_ANDROID_SHA256_FILE) {
  shaHex = readFileSync(process.env.MOBILE_ANDROID_SHA256_FILE, 'utf8').trim().split(/\s+/)[0] || '';
}
shaHex = shaHex.replace(/^sha256:/i, '').toLowerCase();

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[A-Za-z0-9]+\.[0-9]+)?$/.test(version)) {
  throw new Error(`Invalid MOBILE_VERSION: ${version}`);
}
if (!/^[1-9]\d{0,8}$/.test(buildRaw)) {
  throw new Error(`Invalid MOBILE_BUILD: ${buildRaw}`);
}
if (channelRaw !== 'stable' && channelRaw !== 'beta') {
  throw new Error(`Invalid MOBILE_CHANNEL: ${channelRaw}`);
}
if (!/^https:\/\/\S+$/.test(androidUrl)) {
  throw new Error(`Invalid MOBILE_ANDROID_URL (must be HTTPS): ${androidUrl}`);
}
if (!/^[0-9a-f]{64}$/.test(shaHex)) {
  throw new Error(`Invalid Android APK SHA-256 digest: ${shaHex}`);
}
if (!/^https:\/\/\S+$/.test(iosUrl)) {
  throw new Error(`Invalid MOBILE_IOS_URL (must be HTTPS): ${iosUrl}`);
}

const rawNotes = (process.env.MOBILE_NOTES || `Tandem Mobile v${version} (build ${buildRaw})`)
  .replace(/[\t\r\n]+/g, ' ')
  .trim();

const line = [
  version,
  buildRaw,
  channelRaw,
  androidUrl,
  `sha256:${shaHex}`,
  iosUrl,
  rawNotes,
].join('\t');

writeFileSync(outputPath, `${line}\n`, 'utf8');
console.log(`Wrote ${outputPath}: ${line}`);
