#!/bin/sh
set -eu
image=${1:?supply a locally built image}
name=tandem-test-$$
volume=$name-data
tmp=$(mktemp -d)
cleanup() {
    rm -rf "$tmp"
    docker rm -fv "$name" "$name-a" "$name-b" "$name-bridge" "$name-link" >/dev/null 2>&1 || true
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
client() (
    host=$1
    shift
    docker exec -i -e HOME=/tmp "$name-$host" tandem "$@"
)
ready() {
    for i in $(seq 1 100); do
        if grep -q "$2" "$1"; then return; fi
        sleep 0.1
    done
    cat "$1" >&2
    exit 1
}
start
test "$(docker exec "$name" id -u)" != 0
test "$(curl -qs -o /dev/null -w '%{http_code}' "$url")" = 403
test "$(dd if=/dev/zero bs=2097153 count=1 2>/dev/null | curl -qs -o /dev/null -w '%{http_code}' --data-binary @- "$url")" = 413
for path in identity authority.cgi tandem; do
    test "$(curl -qs -o /dev/null -w '%{http_code}' "${url%/account}/$path")" = 403
done
pin=$(admin init)
test "$(admin init https://relay.example.org/account)" = "https://relay.example.org/account $pin"
for host in a b; do
    docker run -d --network host --name "$name-$host" --hostname "test-$host" "$image" sleep 180 >/dev/null
    if [ "$host" = a ]; then
        line=$(client a account keygen studio "$url" "$pin")
        public=$(printf '%s\n' "$line" | client a account public)
        admin create studio "$public" >/dev/null
        test "$(admin accounts)" = studio
        if admin create studio "$public" >/dev/null 2>&1; then exit 1; fi
    fi
    if client "$host" login "$url" "$pin" >/dev/null 2>&1; then exit 1; fi
    printf '%s\n' "$line" | client "$host" login >/dev/null
    if [ "$host" = b ]; then
        test "$(client b whoami)" = 'pending studio'
        client a approve "$(client b identity)" >/dev/null
    fi
    test "$(client "$host" whoami)" = studio
done
a=$(client a identity)
b=$(client b identity)
client a domain add Web "$b" 8000 portal >/dev/null
client b domain root team.test >/dev/null
client a domain list | grep -q 'portal.team.test'
client a domain root tandem >/dev/null
test "$(client a discover)" = "ready $b"
test "$(client b discover)" = "ready $a"
test "$(client a status "$b")" = ready
docker rm -f "$name" >/dev/null
start
test "$(admin init)" = "$pin"
test "$(client a whoami)" = studio
test "$(client a status "$b")" = ready
test "$(client a discover)" = "ready $b"
docker run -d --name "$name-bridge" --network host -v "$volume:/data" "$image" tandem server bridge 127.0.0.1:38741 >/dev/null
dd if=/dev/urandom of="$tmp/input" bs=65536 count=65 2>/dev/null
client a traffic on
client b traffic on
for route in direct relay; do
    target=127.0.0.1:38743
    if [ "$route" = direct ]; then target="$target,127.0.0.1:38742"; fi
    client b receive "$a" 127.0.0.1:38742 127.0.0.1:38741 >"$tmp/output" 2>"$tmp/log" &
    pid=$!
    ready "$tmp/log" 'ready'
    client a send "$b" "$target" 127.0.0.1:38741 <"$tmp/input"
    wait "$pid"
    cmp "$tmp/input" "$tmp/output"
    test "$(cat "$tmp/log")" = ready
    client b traffic | grep "transfer $route 0 4259840 "
    client a traffic | grep "transfer $route 4259840 0 "
    client b share "$a" 127.0.0.1:38742 "$port" 127.0.0.1:38741 2>"$tmp/share" &
    sharing=$!
    ready "$tmp/share" 'ready'
    client a connect "$b" "$target" "38744:$port" 127.0.0.1:38741 2>"$tmp/connect" &
    connecting=$!
    ready "$tmp/connect" 'ready'
    test "$(docker exec "$name-a" curl -qs --max-time 10 --http1.0 -o /dev/null -w '%{http_code}' -d probe http://127.0.0.1:38744/account)" = 403
    wait "$connecting"
    wait "$sharing"
    test "$(cat "$tmp/share")" = ready
    test "$(cat "$tmp/connect")" = ready
    client a traffic | grep ' transfer ' | head -1 | grep "transfer $route "
    client b traffic | grep ' transfer ' | head -1 | grep "transfer $route "
done
# A direct TCP connection succeeds, but the two signed service ports differ.
client b share "$a" 127.0.0.1:38742 "$port" 127.0.0.1:38741 2>"$tmp/deny-share" &
sharing=$!
ready "$tmp/deny-share" 'ready'
client a connect "$b" 127.0.0.1:38742 38744:1 127.0.0.1:38741 2>"$tmp/deny-connect" &
connecting=$!
ready "$tmp/deny-connect" 'ready'
if docker exec "$name-a" curl -qs --max-time 10 http://127.0.0.1:38744/account; then exit 1; fi
if wait "$connecting"; then exit 1; fi
if wait "$sharing"; then exit 1; fi
docker run -d --name "$name-link" --network host -v "$volume:/data" "$image" tandem link serve 127.0.0.1:38746 >/dev/null
link() {
    host=$1
    shift
    docker exec -d -e HOME=/tmp -e TANDEM_LINK_ADDR=127.0.0.1:38746 "$name-$host" sh -c 'exec tandem link "$@" >/tmp/link.log 2>&1' sh "$@"
}
await_link() {
    for i in $(seq 1 70); do
        if docker exec "$name-$1" grep -q "^$2" /tmp/link.log 2>/dev/null; then return; fi
        sleep 0.1
    done
    docker logs "$name-link"
    for h in a b; do docker exec "$name-$h" cat /tmp/link.log || true; done
    exit 1
}
link b share "$a" "$port"
await_link b waiting
link a connect "$b" "$port" 38747
await_link a 'local 38747'
await_link b connected
await_link a lan
await_link b lan
for i in 1 2 3 4; do
    docker exec "$name-a" curl -qs --max-time 8 -o /dev/null -w '%{http_code}' -d probe http://127.0.0.1:38747/account >"$tmp/http-$i" &
done
wait
for i in 1 2 3 4; do test "$(cat "$tmp/http-$i")" = 403; done
echo 'Automatic discovery and four multiplexed HTTP requests passed.'
new=$(client a account keygen studio "$url" "$pin")
admin rotate studio "$(printf '%s\n' "$new" | client a account public)" >/dev/null
printf '%s\n' "$new" | client a login >/dev/null
printf '%s\n' "$new" | client b login >/dev/null
client a approve "$b" >/dev/null
test "$(client b whoami)" = studio
if printf '%s\n' "$line" | client a revoke "$b" >/dev/null 2>&1; then exit 1; fi
printf '%s\n' "$new" | client a revoke "$b" >/dev/null
test -z "$(client a discover)"
if printf '%s\n' "$new" | client b login >/dev/null 2>&1; then exit 1; fi
if client b login "$url" "$pin" >/dev/null 2>&1; then exit 1; fi
echo 'Relay registration, automatic access, persistence and revocation passed.'
