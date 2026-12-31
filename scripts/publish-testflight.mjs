import { createPrivateKey, sign } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const ASC_API_URL = 'https://api.appstoreconnect.apple.com';
const BUILD_PROCESSING_TIMEOUT_MS = 60 * 60 * 1000;
const BUILD_PROCESSING_POLL_MS = 30 * 1000;
const BUILD_ASSOCIATION_RETRY_LIMIT = 40;
const EXTERNAL_GROUP_RECENT_BUILD_RETENTION = 3;

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

const keyId = requireEnv('APP_STORE_CONNECT_KEY_ID');
const issuerId = requireEnv('APP_STORE_CONNECT_ISSUER_ID');
const privateKeyPath = requireEnv('APP_STORE_CONNECT_PRIVATE_KEY_PATH');
const distribution = process.env.TESTFLIGHT_DISTRIBUTION || 'internal';
if (!['internal', 'external', 'both'].includes(distribution)) {
  throw new Error(`Invalid TESTFLIGHT_DISTRIBUTION: ${distribution}`);
}
const publishExternal = distribution !== 'internal';
let externalGroupId = process.env.TESTFLIGHT_EXTERNAL_BETA_GROUP_ID?.trim() || '';
const bundleId = process.env.TESTFLIGHT_BUNDLE_ID?.trim() || 'dev.yee94.tandem.mobile';
const buildNumber = requireEnv('TESTFLIGHT_BUILD_NUMBER');
const releaseVersion = requireEnv('TESTFLIGHT_VERSION');
const marketingVersion = releaseVersion.split('-')[0];

if (!/^\d+\.\d+\.\d+$/.test(marketingVersion)) {
  throw new Error(`Invalid marketing version derived from ${releaseVersion}.`);
}
if (!existsSync(privateKeyPath)) {
  throw new Error(`App Store Connect private key was not found at ${privateKeyPath}.`);
}

const privateKey = createPrivateKey(readFileSync(privateKeyPath));

function createToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: issuerId, iat: now, exp: now + 20 * 60, aud: 'appstoreconnect-v1' }),
  ).toString('base64url');
  const input = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${input}.${signature}`;
}

async function api(path, init = {}) {
  const response = await fetch(`${ASC_API_URL}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${createToken()}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { response, body };
}

function assertSuccess(result, operation, acceptedStatuses = []) {
  if (result.response.ok || acceptedStatuses.includes(result.response.status)) return result.body;
  const detail = Array.isArray(result.body?.errors)
    ? result.body.errors.map((err) => err.detail || err.title).join('; ')
    : JSON.stringify(result.body);
  throw new Error(`${operation} failed (${result.response.status}): ${detail}`);
}

function query(params) {
  return new URLSearchParams(params).toString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getApp() {
  const apps = [];
  let page = `/v1/apps?${query({ 'filter[bundleId]': bundleId, 'fields[apps]': 'bundleId', limit: '200' })}`;
  while (page) {
    const result = assertSuccess(await api(page), 'Find App Store Connect app');
    apps.push(...(result?.data ?? []).filter((app) => app.attributes?.bundleId === bundleId));
    page = result?.links?.next?.replace(ASC_API_URL, '') ?? null;
  }
  if (apps.length !== 1) throw new Error(`Expected one App Store Connect app for ${bundleId}; found ${apps.length}.`);
  return apps[0];
}

async function findBuild(appId) {
  const result = await api(
    `/v1/builds?${query({
      'filter[app]': appId,
      'filter[version]': buildNumber,
      'fields[builds]': 'processingState,version,uploadedDate,usesNonExemptEncryption',
      limit: '10',
    })}`,
  );
  const candidates = assertSuccess(result, 'Find uploaded TestFlight build')?.data ?? [];
  const builds = [];
  for (const build of candidates) {
    const train = assertSuccess(await api(`/v1/builds/${build.id}/preReleaseVersion`), 'Read build marketing version');
    if (train?.data?.attributes?.version === marketingVersion) builds.push(build);
  }
  if (builds.length > 1) {
    throw new Error(`Expected one build with number ${buildNumber}; found ${builds.length}.`);
  }
  return builds[0] ?? null;
}

async function ensureExportCompliance(build) {
  const uses = build?.attributes?.usesNonExemptEncryption;
  if (uses === true || uses === false) return;
  console.log(`Answering export compliance (usesNonExemptEncryption=false) for build ${buildNumber}.`);
  const result = await api(`/v1/builds/${build.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: false } },
    }),
  });
  assertSuccess(result, 'Answer TestFlight export compliance');
}

async function waitForProcessedBuild(appId) {
  const deadline = Date.now() + BUILD_PROCESSING_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const build = await findBuild(appId);
    if (!build) {
      console.log(`TestFlight build ${marketingVersion} (${buildNumber}) not visible yet; retrying in 30s.`);
    } else {
      const state = build.attributes?.processingState;
      if (state === 'VALID') {
        await ensureExportCompliance(build);
        return build;
      }
      if (state === 'FAILED' || state === 'INVALID') {
        throw new Error(`TestFlight build ${buildNumber} finished with ${state}.`);
      }
      console.log(`TestFlight build ${buildNumber} processing state: ${state ?? 'unknown'}; retrying in 30s.`);
    }
    await sleep(BUILD_PROCESSING_POLL_MS);
  }
  throw new Error(`Timed out waiting for TestFlight build ${buildNumber} to finish processing.`);
}

async function isBuildAssociated(groupId, buildId, visibility) {
  const relationship = `/v1/betaGroups/${groupId}/relationships/builds`;
  let page = `${relationship}?limit=200`;
  while (page) {
    const body = assertSuccess(await api(page), `Verify ${visibility} TestFlight build association`);
    if (body?.data?.some((item) => item.id === buildId)) return true;
    page = body?.links?.next?.replace(ASC_API_URL, '') ?? null;
  }
  const buildGroups = await api(`/v1/builds/${buildId}?${query({ include: 'betaGroups', 'fields[builds]': 'betaGroups', 'fields[betaGroups]': 'name' })}`);
  if (buildGroups.response.ok) {
    const refs = buildGroups.body?.data?.relationships?.betaGroups?.data ?? [];
    if (refs.some((item) => item.id === groupId)) return true;
  }
  return false;
}

async function associateBuild(groupId, buildId, visibility, refreshBuild, automaticallyDistributes = false) {
  const relationship = `/v1/betaGroups/${groupId}/relationships/builds`;
  if (await isBuildAssociated(groupId, buildId, visibility)) return buildId;
  let result;
  for (let attempt = 1; ; attempt += 1) {
    result = await api(relationship, {
      method: 'POST',
      body: JSON.stringify({ data: [{ type: 'builds', id: buildId }] }),
    });
    if (result.response.ok || result.response.status === 409) break;
    if (automaticallyDistributes && result.response.status === 422 && reviewErrorText(result).includes('Cannot add internal group to a build')) {
      const detail = assertSuccess(await api(`/v1/builds/${buildId}/buildBetaDetail`), 'Verify automatic internal TestFlight distribution');
      const state = detail?.data?.attributes?.internalBuildState;
      if (state === 'IN_BETA_TESTING') return buildId;
      throw new Error(`TestFlight automatically distributes to this internal group, but build ${buildId} has internal state ${state ?? 'unknown'}.`);
    }
    if (result.response.status === 404) {
      if (await isBuildAssociated(groupId, buildId, visibility)) return buildId;
      const inverse = await api(`/v1/builds/${buildId}/relationships/betaGroups`, {
        method: 'POST',
        body: JSON.stringify({ data: [{ type: 'betaGroups', id: groupId }] }),
      });
      if (inverse.response.ok || inverse.response.status === 409) {
        result = inverse;
        break;
      }
      if (attempt < BUILD_ASSOCIATION_RETRY_LIMIT) {
        console.log(`Build ${buildId} not attachable to ${visibility} group yet; retrying in 30s.`);
        await sleep(BUILD_PROCESSING_POLL_MS);
        buildId = (await refreshBuild())?.id ?? buildId;
        if (await isBuildAssociated(groupId, buildId, visibility)) return buildId;
        continue;
      }
    }
    break;
  }
  assertSuccess(result, `Add TestFlight build to ${visibility} group`, [409]);
  if (await isBuildAssociated(groupId, buildId, visibility)) return buildId;
  throw new Error(`TestFlight ${visibility} group does not contain build ${buildId}.`);
}

async function removeOldExternalGroupBuilds(currentBuildId) {
  const result = await api(
    `/v1/betaGroups/${externalGroupId}/builds?${query({ limit: '200', 'fields[builds]': 'uploadedDate,version' })}`,
  );
  const body = assertSuccess(result, 'List external TestFlight group builds');
  if (body?.links?.next) return 0;
  const builds = (body?.data ?? [])
    .slice()
    .sort((a, b) => Date.parse(b.attributes?.uploadedDate ?? 0) - Date.parse(a.attributes?.uploadedDate ?? 0));
  const retained = new Set([currentBuildId, ...builds.slice(0, EXTERNAL_GROUP_RECENT_BUILD_RETENTION).map((b) => b.id)]);
  let removed = 0;
  for (const b of builds) {
    if (retained.has(b.id) || !Number.isFinite(Date.parse(b.attributes?.uploadedDate))) continue;
    try {
      const detail = assertSuccess(await api(`/v1/builds/${b.id}/buildBetaDetail`), 'Read external build state');
      if (detail?.data?.attributes?.externalBuildState !== 'WAITING_FOR_BETA_REVIEW') continue;
      assertSuccess(
        await api(`/v1/betaGroups/${externalGroupId}/relationships/builds`, {
          method: 'DELETE',
          body: JSON.stringify({ data: [{ type: 'builds', id: b.id }] }),
        }),
        'Remove old waiting build from external group',
      );
      removed += 1;
    } catch (error) {
      console.warn(`Cleanup deferred for build ${b.id}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return removed;
}

function reviewErrorText(result) {
  if (!Array.isArray(result.body?.errors)) return '';
  return result.body.errors.map((err) => `${err.detail ?? ''} ${err.title ?? ''}`).join(' ');
}

async function submitBetaReview(build) {
  const existing = await api(`/v1/builds/${build.id}/betaAppReviewSubmission`);
  if (existing.response.ok && existing.body?.data) return 'already-submitted';
  if (existing.response.status !== 404) assertSuccess(existing, 'Read Beta App Review submission');

  const result = await api('/v1/betaAppReviewSubmissions', {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'betaAppReviewSubmissions',
        relationships: { build: { data: { type: 'builds', id: build.id } } },
      },
    }),
  });
  const text = reviewErrorText(result);
  if (result.response.status === 422 && text.includes('Submission limit has been reached')) return 'deferred-submission-limit';
  if (result.response.status === 422 && (text.includes('already in beta review') || text.includes('same train'))) return 'deferred-train-in-review';
  assertSuccess(result, 'Submit build for Beta App Review');
  return 'submitted';
}

async function main() {
  const app = await getApp();
  const groups = assertSuccess(await api(`/v1/apps/${app.id}/betaGroups?${query({ limit: '200' })}`), 'List app TestFlight groups');
  const allGroups = groups?.data ?? [];

  if (publishExternal && !externalGroupId) {
    const pubUrl = process.env.TESTFLIGHT_PUBLIC_URL?.trim();
    const matches = allGroups.filter(
      (g) => g.attributes?.isInternalGroup === false && (!pubUrl || g.attributes?.publicLink === pubUrl),
    );
    if (matches.length !== 1) {
      throw new Error(`Expected one external TestFlight group for ${bundleId}; found ${matches.length}.`);
    }
    externalGroupId = matches[0].id;
  }

  const build = await waitForProcessedBuild(app.id);

  if (distribution !== 'external') {
    const internalId = process.env.TESTFLIGHT_INTERNAL_BETA_GROUP_ID?.trim();
    const internalGroups = allGroups.filter((g) => g.attributes?.isInternalGroup && (!internalId || g.id === internalId));
    if (internalGroups.length !== 1) {
      throw new Error(`Expected one internal TestFlight group for ${bundleId}; found ${internalGroups.length}.`);
    }
    const internalGroup = internalGroups[0];
    build.id = await associateBuild(internalGroup.id, build.id, 'internal', () => waitForProcessedBuild(app.id), internalGroup.attributes.hasAccessToAllBuilds === true);
    console.log(`Internal TestFlight build ${marketingVersion} (${buildNumber}): verified`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## iOS Internal TestFlight\n\n- Version: \`${releaseVersion}\` (Build \`${buildNumber}\`)\n- Group: \`${internalGroup.attributes.name}\`\n- Status: verified\n\n`,
      );
    }
  }

  if (!publishExternal) return;

  build.id = await associateBuild(externalGroupId, build.id, 'external', () => waitForProcessedBuild(app.id));
  const reviewStatus = await submitBetaReview(build);
  let removed = 0;
  if (reviewStatus === 'submitted' || reviewStatus === 'already-submitted') {
    removed = await removeOldExternalGroupBuilds(build.id);
  }
  const groupInfo = assertSuccess(await api(`/v1/betaGroups/${externalGroupId}`), 'Read external group')?.data;
  const publicLink = groupInfo?.attributes?.publicLink ?? 'not enabled';

  console.log(`External TestFlight build ${marketingVersion} (${buildNumber}): ${reviewStatus}`);
  console.log(`Public TestFlight link: ${publicLink}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## iOS External TestFlight\n\n- Version: \`${releaseVersion}\` (Build \`${buildNumber}\`)\n- Beta review: \`${reviewStatus}\`\n- Cleaned stale waiting builds: \`${removed}\`\n- Public link: ${publicLink}\n`,
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
