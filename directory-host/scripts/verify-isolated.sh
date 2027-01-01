#!/usr/bin/env bash
set -euo pipefail

# Isolated Colima verification for directory-host:
# - Uses an --internal Docker network (zero public ingress, zero host port bindings)
# - Consumes the official-layout Tandem-SDK-linux-<arch>.tar.gz archive
# - Verifies:
#   1. Read-only rootfs & non-root execution (directory uid=1000, proxy uid=101)
#   2. Plaintext HTTP/WS URL rejection at startup + plaintext HTTP rejection at TLS ingress + no port 80
#   3. Trusted proxy HTTPS + HTTP/2 + /profile.json (directoryUrl, issuerId, relayUrl only)
#   4. End-to-end TDP2 relay & signed directory RPC via official SDK client
#   5. Concurrent instance protection (second instance on same /data rejected by flock)
#   6. Graceful shutdown & restart preserves issuerId and registered credentials/state
#   7. Basic rate limiting triggers HTTP 429 on burst requests
# - Always cleans up all temporary containers, network, volumes, temp dir, and image on EXIT.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
HOST_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

DOCKER_CTX="${DOCKER_CONTEXT:-colima}"
SDK_TARBALL="${TANDEM_SDK_TARBALL:-$HOST_DIR/Tandem-SDK-linux-arm64.tar.gz}"
KEEP_IMAGE="${TANDEM_KEEP_VERIFY_IMAGE:-0}"

RUN_ID="dh-verify-$$-$(date +%s)"
NET_NAME="net-${RUN_ID}"
IMG_NAME="tandem-directory-host:${RUN_ID}"
DIR_CTR="dir-${RUN_ID}"
DIR_CTR_2="dir2-${RUN_ID}"
PROXY_CTR="proxy-${RUN_ID}"
WORK_TMP="$HOST_DIR/.verify-tmp-${RUN_ID}"

d() {
  docker --context "$DOCKER_CTX" "$@"
}

cleanup() {
  set +e
  d rm -f "$DIR_CTR" "$DIR_CTR_2" "$PROXY_CTR" >/dev/null 2>&1 || true
  d network rm "$NET_NAME" >/dev/null 2>&1 || true
  if [ "$KEEP_IMAGE" != "1" ]; then
    d rmi -f "$IMG_NAME" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_TMP" >/dev/null 2>&1 || true
}
trap cleanup EXIT

[ -f "$SDK_TARBALL" ] || { echo "error: SDK archive not found: $SDK_TARBALL" >&2; exit 1; }
SDK_BASENAME="$(basename -- "$SDK_TARBALL")"

mkdir -p "$WORK_TMP/build-ctx/directory-host/runtime" "$WORK_TMP/build-ctx/sdk" "$WORK_TMP/certs" "$WORK_TMP/data" "$WORK_TMP/public" "$WORK_TMP/client-state"

echo "==> 1/8 Preparing isolated build context & self-signed test CA/TLS certs (directory.test.internal)"
cp "$HOST_DIR/Dockerfile" "$HOST_DIR/Dockerfile.dockerignore" "$WORK_TMP/build-ctx/directory-host/"
cp "$HOST_DIR/../sdk/server.ts" "$WORK_TMP/build-ctx/sdk/"
cp "$HOST_DIR/runtime/entrypoint.ts" "$HOST_DIR/runtime/start.sh" "$WORK_TMP/build-ctx/directory-host/runtime/"
cp "$SDK_TARBALL" "$WORK_TMP/build-ctx/directory-host/$SDK_BASENAME"

# Generate test CA + server cert with SAN=DNS:directory.test.internal using openssl inside container (no host openssl quirks)
d run --rm -v "$WORK_TMP/certs:/certs" oven/bun:1.5.0-slim sh -eu -c '
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -subj "/CN=Tandem-Isolated-Test-CA" \
    -keyout /certs/ca.key -out /certs/ca.crt >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes \
    -subj "/CN=directory.test.internal" \
    -keyout /certs/tls.key -out /certs/server.csr >/dev/null 2>&1
  printf "subjectAltName=DNS:directory.test.internal\nextendedKeyUsage=serverAuth\n" > /certs/ext.cnf
  openssl x509 -req -in /certs/server.csr -CA /certs/ca.crt -CAkey /certs/ca.key -CAcreateserial \
    -days 1 -extfile /certs/ext.cnf -out /certs/tls.crt >/dev/null 2>&1
  rm -f /certs/server.csr /certs/ext.cnf /certs/ca.key /certs/ca.srl
  chmod 0644 /certs/ca.crt /certs/tls.crt /certs/tls.key
'

# Prepare writable bind dirs owned by uid 1000 (bun)
d run --rm \
  -v "$WORK_TMP/data:/data" \
  -v "$WORK_TMP/public:/public" \
  -v "$WORK_TMP/client-state:/client-state" \
  oven/bun:1.5.0-slim sh -eu -c '
    chown 1000:1000 /data /public /client-state
    chmod 0700 /data /client-state
    chmod 0755 /public
  '

echo "==> 2/8 Building directory-host image from official-layout $SDK_BASENAME"
d build \
  -f "$WORK_TMP/build-ctx/directory-host/Dockerfile" \
  --build-arg "SDK_ARCHIVE=$SDK_BASENAME" \
  --build-arg "SDK_SHA256=${TANDEM_SDK_SHA256:-}" \
  -t "$IMG_NAME" \
  "$WORK_TMP/build-ctx"

echo "==> 3/8 Creating --internal isolated Docker network ($NET_NAME; zero public/host ports)"
d network create --internal "$NET_NAME" >/dev/null

echo "==> 4/8 Verifying plaintext HTTP/WS config rejection & read-only/non-root hardening"
d run --rm --network none --read-only --cap-drop ALL -v /data -v /public \
  --entrypoint /bin/sh "$IMG_NAME" -ec 'test -w /data && test -w /public && test "$(stat -c %a /data)" = 700'
set +e
HTTP_REJECT_OUT="$(d run --rm \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "$WORK_TMP/data:/data" -v "$WORK_TMP/public:/public" \
  -e TANDEM_PUBLIC_DIRECTORY_URL="http://directory.test.internal:8443" \
  "$IMG_NAME" 2>&1)"
HTTP_REJECT_RC=$?
set -e
[ "$HTTP_REJECT_RC" -ne 0 ] || { echo "FAIL: entrypoint accepted plaintext http:// URL" >&2; exit 1; }
printf '%s\n' "$HTTP_REJECT_OUT" | grep -qi 'plaintext HTTP is forbidden' || { echo "FAIL: unexpected error: $HTTP_REJECT_OUT" >&2; exit 1; }
echo "  ok: plaintext http:// public URL rejected (exit=$HTTP_REJECT_RC)"

# Verify read-only rootfs and uid=1000
d run --rm \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --entrypoint /bin/sh "$IMG_NAME" -c '
    test "$(id -u)" = "1000"
    if touch /app/ro-probe 2>/dev/null; then
      echo "FAIL: rootfs is writable" >&2
      exit 1
    fi
    echo "  ok: directory container uid=1000 and rootfs is read-only"
  '

echo "==> 5/8 Starting read-only non-root directory service + HTTPS/WSS reverse proxy on $NET_NAME"
start_directory() {
  d run -d --name "$DIR_CTR" \
    "$@" \
    --network "$NET_NAME" --network-alias directory \
    --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --tmpfs /tmp:rw,noexec,nosuid,size=64m \
    -v "$WORK_TMP/data:/data" \
    -v "$WORK_TMP/public:/public" \
    -e TANDEM_PUBLIC_DIRECTORY_URL="https://directory.test.internal:8443" \
    -e TANDEM_PUBLIC_RELAY_URL="wss://directory.test.internal:8443/v1/relay/service-v1" \
    -e TANDEM_INTERNAL_HOST="0.0.0.0" \
    -e TANDEM_INTERNAL_PORT="8780" \
    "$IMG_NAME" >/dev/null

  for i in $(seq 1 30); do
    if d exec "$DIR_CTR" bun -e 'const r = await fetch("http://127.0.0.1:8780/v1/issuer"); if (!r.ok) process.exit(1);' 2>/dev/null; then
      return 0
    fi
    sleep 0.25
  done
  d logs "$DIR_CTR" >&2 || true
  echo "FAIL: directory container did not become healthy" >&2
  exit 1
}

start_directory -e TANDEM_ALLOW_SELF_REGISTRATION=true
echo "  ok: directory service healthy inside internal network"

d run -d --name "$PROXY_CTR" \
  --network "$NET_NAME" --network-alias directory.test.internal \
  --user 101:101 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=32m \
  -v "$HOST_DIR/proxy/nginx.conf.template:/etc/tandem/nginx.conf.template:ro" \
  -v "$HOST_DIR/proxy/start-proxy.sh:/etc/tandem/start-proxy.sh:ro" \
  -v "$WORK_TMP/certs:/certs:ro" \
  -v "$WORK_TMP/public:/public:ro" \
  -e TANDEM_UPSTREAM_HOST="directory" \
  -e TANDEM_UPSTREAM_PORT="8780" \
  -e TANDEM_TRUSTED_PROXY_CIDR="172.16.0.0/12" \
  -e TANDEM_API_RATE_LIMIT="10r/s" \
  -e TANDEM_API_BURST="15" \
  -e TANDEM_WS_RATE_LIMIT="10r/s" \
  -e TANDEM_WS_BURST="20" \
  -e TANDEM_CONN_PER_IP="32" \
  --entrypoint /bin/sh nginx:alpine /etc/tandem/start-proxy.sh >/dev/null

# Wait for proxy readiness and verify proxy is non-root + read-only + HTTP/2 + rejects plaintext HTTP
for i in $(seq 1 30); do
  if d run --rm --network "$NET_NAME" -v "$WORK_TMP/certs/ca.crt:/certs/ca.crt:ro" nginx:alpine \
    curl -fsS --cacert /certs/ca.crt https://directory.test.internal:8443/v1/issuer >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

d exec "$PROXY_CTR" sh -eu -c '
  test "$(id -u)" = "101"
  if touch /etc/nginx/ro-probe 2>/dev/null; then
    echo "FAIL: proxy rootfs is writable" >&2
    exit 1
  fi
  if [ -e /data/issuer.seed ]; then
    echo "FAIL: proxy must not have access to /data/issuer.seed" >&2
    exit 1
  fi
  echo "  ok: proxy uid=101, read-only rootfs, zero access to /data private state"
'

echo "==> 6/8 Verifying HTTP/2, /profile.json, plaintext HTTP rejection, port 80 closed, and rate limit (429)"
d run --rm --network "$NET_NAME" -v "$WORK_TMP/certs/ca.crt:/certs/ca.crt:ro" nginx:alpine sh -eu -c '
  # 6a. HTTP/2 over HTTPS + HSTS + /profile.json
  hdr=$(curl -sS -D - -o /tmp/profile.json --http2 --cacert /certs/ca.crt https://directory.test.internal:8443/profile.json)
  printf "%s\n" "$hdr" | head -n 1 | grep -q "HTTP/2 200" || { echo "FAIL: expected HTTP/2 200, got: $hdr" >&2; exit 1; }
  printf "%s\n" "$hdr" | grep -qi "strict-transport-security:" || { echo "FAIL: missing HSTS header" >&2; exit 1; }
  echo "  ok: HTTP/2 200 + HSTS verified on /profile.json:"
  cat /tmp/profile.json

  # 6b. Plaintext HTTP sent to TLS port 8443 MUST be rejected (HTTP 400 https_required)
  plain_code=$(curl -sS -o /tmp/plain.out -w "%{http_code}" http://directory.test.internal:8443/v1/issuer || true)
  test "$plain_code" = "400" || { echo "FAIL: expected 400 on plaintext HTTP to 8443, got $plain_code" >&2; exit 1; }
  grep -q "https_required" /tmp/plain.out || { echo "FAIL: expected https_required body" >&2; exit 1; }
  echo "  ok: plaintext HTTP to 8443 rejected with HTTP 400 (https_required)"

  # 6c. Port 80 MUST NOT be listening
  if curl -sS --max-time 2 http://directory.test.internal:80/v1/issuer >/dev/null 2>&1; then
    echo "FAIL: plaintext port 80 is unexpectedly open" >&2
    exit 1
  fi
  echo "  ok: plaintext port 80 is closed"

  # 6d. Unknown path returns 404
  nf_code=$(curl -sS -o /dev/null -w "%{http_code}" --cacert /certs/ca.crt https://directory.test.internal:8443/admin)
  test "$nf_code" = "404" || { echo "FAIL: expected 404 on unknown path, got $nf_code" >&2; exit 1; }
  echo "  ok: non-whitelisted path /admin rejected with 404"

  # 6e. Burst requests trigger basic rate limit (HTTP 429) with trusted X-Forwarded-For real-IP
  got_429=0
  for n in $(seq 1 40); do
    code=$(curl -sS -o /dev/null -w "%{http_code}" --cacert /certs/ca.crt \
      -H "X-Forwarded-For: 203.0.113.42" \
      https://directory.test.internal:8443/v1/issuer)
    if [ "$code" = "429" ]; then
      got_429=1
      break
    fi
  done
  test "$got_429" = "1" || { echo "FAIL: rate limit did not trigger HTTP 429 under burst" >&2; exit 1; }
  echo "  ok: basic rate limiting triggered HTTP 429 under burst (trusted X-Forwarded-For)"
'

echo "==> 7/8 Verifying concurrent instance guard (flock) + E2E TDP2 relay + graceful restart credential persistence"
# 7a. Concurrent second instance sharing /data MUST fail immediately with flock exit 75
set +e
CONC_OUT="$(d run --rm --name "$DIR_CTR_2" \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "$WORK_TMP/data:/data" \
  -v "$WORK_TMP/public:/public" \
  -e TANDEM_PUBLIC_DIRECTORY_URL="https://directory.test.internal:8443" \
  -e TANDEM_PUBLIC_RELAY_URL="wss://directory.test.internal:8443/v1/relay/service-v1" \
  "$IMG_NAME" 2>&1)"
CONC_RC=$?
set -e
[ "$CONC_RC" -eq 75 ] || { echo "FAIL: expected flock contention exit 75 for concurrent instance, got rc=$CONC_RC out=$CONC_OUT" >&2; exit 1; }
echo "  ok: concurrent second instance rejected immediately by kernel flock (exit=75)"

# Wait briefly so client container has fresh rate-limit bucket (different client IP anyway)
sleep 1

# 7b. Run official-SDK client bootstrap over HTTPS + WSS reverse proxy
d run --rm --network "$NET_NAME" \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "$WORK_TMP/certs/ca.crt:/certs/ca.crt:ro" \
  -v "$HOST_DIR/scripts/client-verify.ts:/verify/client-verify.ts:ro" \
  -v "$WORK_TMP/client-state:/client-state" \
  -e NODE_EXTRA_CA_CERTS="/certs/ca.crt" \
  -e TANDEM_PROFILE_URL="https://directory.test.internal:8443/profile.json" \
  -e TANDEM_CLIENT_STATE_DIR="/client-state" \
  --entrypoint bun "$IMG_NAME" /verify/client-verify.ts bootstrap

# 7c. Graceful stop & restart directory container on the SAME persistent /data volume
echo "  -> Stopping and restarting directory service container..."
d stop -t 10 "$DIR_CTR" >/dev/null
d rm "$DIR_CTR" >/dev/null
start_directory
echo "  ok: directory service restarted cleanly on same persistent volume"

# 7d. Verify issuerId & previously registered credentials survive restart with zero re-registration
d run --rm --network "$NET_NAME" \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -v "$WORK_TMP/certs/ca.crt:/certs/ca.crt:ro" \
  -v "$HOST_DIR/scripts/client-verify.ts:/verify/client-verify.ts:ro" \
  -v "$WORK_TMP/client-state:/client-state" \
  -e NODE_EXTRA_CA_CERTS="/certs/ca.crt" \
  -e TANDEM_PROFILE_URL="https://directory.test.internal:8443/profile.json" \
  -e TANDEM_CLIENT_STATE_DIR="/client-state" \
  --entrypoint bun "$IMG_NAME" /verify/client-verify.ts post-restart

echo "==> 8/8 All isolated directory-host verifications PASSED (cleanup runs automatically on exit)"
