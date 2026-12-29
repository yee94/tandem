#!/bin/sh
set -eu
relay=${1:?relay image}
web=${2:?web image}
name=tandem-web-test-$$
volume=$name-data
cleanup() {
    docker rm -fv "$name" "$name-relay" >/dev/null 2>&1 || true
    docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
test "$(docker compose -f relay/compose.yaml config --services)" = relay
docker run -d --name "$name-relay" -v "$volume:/data" "$relay" >/dev/null
docker exec "$name-relay" tandem server init >/dev/null
card=$(docker exec -e HOME=/tmp "$name-relay" tandem identity)
start() {
    docker run -d --name "$name" -v "$volume:/data" --read-only --tmpfs /tmp --cap-drop ALL \
        -p 127.0.0.1::8080 "$web" >/dev/null
    url=http://$(docker port "$name" 8080/tcp)
    curl -qfsS --retry 4 --retry-connrefused "$url/" >/dev/null
    key=$(docker exec "$name" cat /tmp/tandem-key)
    test "${#key}" -eq 32
}
post() {
    printf 'X-Tandem-Key: %s\n' "$key" | curl -qfsS -H @- --data-binary "$1" "$url/admin"
}
start
test "$(curl -qs -o /dev/null -w '%{http_code}' -d list "$url/admin")" = 401
test "$(curl -qs -o /dev/null -w '%{http_code}' -H 'Host: invalid.example' -d list "$url/admin")" = 403
test "$(post init)" = "$(docker exec "$name-relay" tandem server init)"
testclient() { docker exec -i -e HOME=/tmp "$name-relay" tandem "$@"; }
line=$(testclient account keygen studio http://127.0.0.1:8080/account "$(post init)")
public=$(printf '%s\n' "$line" | testclient account public)
test "$(post "$(printf 'create\tstudio\t%s' "$public")")" = "$public"
test "$(post accounts)" = studio
test "$(post "$(printf 'rotate\tstudio\t%s' "$public")")" = "$public"
printf '%s\n' "$line" | testclient login >/dev/null
test "$(docker exec "$name-relay" tandem server list)" = "studio $card"
old=$key
docker rm -f "$name" >/dev/null
start
test "$old" != "$key"
test "$(post list)" = "studio $card"
post "$(printf 'remove\tstudio\t%s' "$card")"
docker rm -f "$name" >/dev/null
test -z "$(docker exec "$name-relay" tandem server list)"
if docker exec -e HOME=/tmp "$name-relay" tandem whoami >/dev/null 2>&1; then exit 1; fi
echo 'Web authentication, shared registry, code rotation and revocation passed.'
