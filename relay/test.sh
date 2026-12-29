#!/bin/sh
set -eu
image=${1:?supply a locally built image}
name=tandem-test-$$
volume=$name-data
cleanup() {
    docker rm -fv "$name" "$name-a" "$name-b" >/dev/null 2>&1 || true
    docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
start() {
    docker run -d --name "$name" --read-only --tmpfs /tmp --cap-drop ALL \
        -p "127.0.0.1:${port:-}:8080" -v "$volume:/data" "$image" >/dev/null
    addr=$(docker port "$name" 8080/tcp)
    port=${addr##*:}
    url="http://$addr/account"
    for i in $(seq 1 30); do
        if [ "$(curl -qs --max-time 2 -o /dev/null -w '%{http_code}' -d probe "$url")" = 403 ]; then return; fi
        sleep 1
    done
    docker logs "$name"
    exit 1
}
admin() { docker exec "$name" tandem server "$@"; }
client() {
    host=$1
    shift
    docker exec -i -e HOME=/tmp "$name-$host" tandem "$@"
}
start
test "$(docker exec "$name" id -u)" != 0
test "$(curl -qs -o /dev/null -w '%{http_code}' "$url")" = 403
test "$(curl -qs -o /dev/null -w '%{http_code}' -d "$(printf '%0769d' 1)" "$url")" = 413
for path in identity authority.cgi tandem; do
    test "$(curl -qs -o /dev/null -w '%{http_code}' "${url%/account}/$path")" = 403
done
pin=$(admin init)
test "$(admin init https://relay.example.org/account)" = "https://relay.example.org/account $pin"
line=$(admin create studio https://relay.example.org/account | sed "s|https://relay.example.org/account|$url|")
test "$(admin accounts)" = studio
if admin create studio https://relay.example.org/account >/dev/null 2>&1; then exit 1; fi
for host in a b; do
    docker run -d --network host --name "$name-$host" --hostname "test-$host" "$image" sleep 180 >/dev/null
    if client "$host" login "$url" "$pin" >/dev/null 2>&1; then exit 1; fi
    printf '%s\n' "$line" | client "$host" login >/dev/null
    test "$(client "$host" whoami)" = studio
done
a=$(client a identity)
b=$(client b identity)
test "$(client a discover)" = "new $b"
test "$(client b discover)" = "new $a"
client a pair "$b" >/dev/null
test "$(client a discover)" = "sent $b"
test "$(client b discover)" = "received $a"
test "$(client b inbox)" = "$a"
client b pair "$a" >/dev/null
test "$(client a status "$b")" = ready
docker rm -f "$name" >/dev/null
start
test "$(admin init)" = "$pin"
test "$(client a whoami)" = studio
test "$(client a status "$b")" = ready
test "$(client a discover)" = "ready $b"
client b forget "$a" >/dev/null
test "$(client a discover)" = "new $b"
new=$(admin rotate studio https://relay.example.org/account | sed "s|https://relay.example.org/account|$url|")
if printf '%s\n' "$line" | client a revoke "$b" >/dev/null 2>&1; then exit 1; fi
printf '%s\n' "$new" | client a revoke "$b" >/dev/null
test -z "$(client a discover)"
if printf '%s\n' "$new" | client b login >/dev/null 2>&1; then exit 1; fi
if client b login "$url" "$pin" >/dev/null 2>&1; then exit 1; fi
echo 'Relay registration, pairing, persistence and revocation passed.'
