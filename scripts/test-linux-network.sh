#!/bin/sh
# Destructive to Tandem's own installation. Only run on an isolated test machine.
set -eu
cd "$(dirname "$0")/.."
test "$(id -u)" = 0
test ! -e /usr/local/libexec/tandem-network
test ! -e /etc/systemd/system/tandem-network.service
test ! -e /var/run/dev.yee94.tandem.sock
uid=${SUDO_UID:-65534}
user=$(id -nu "$uid")
before=$(sha256sum /etc/nsswitch.conf /etc/hosts)
cleanup() {
    if [ -n "${pid:-}" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
    sh build/network-setup.sh remove
}
trap cleanup EXIT
if [ -d /run/systemd/system ]; then
    sh build/network-setup.sh install "$uid"
    sh build/network-setup.sh install "$uid"
else
    sh build/network-setup.sh install-files "$uid"
    sh build/network-setup.sh install-files "$uid"
    /usr/local/libexec/tandem-network "$uid" &
    pid=$!
fi
getent hosts localhost >/dev/null
runuser -u "$user" -- env TANDEM_SYSTEM_TEST=1 python3 relay/access.py
for i in 1 2 3 4 5; do
    if [ ! -e /run/tandem-network/records ]; then break; fi
    sleep 1
done
test ! -e /run/tandem-network/records
trap - EXIT
cleanup
test "$before" = "$(sha256sum /etc/nsswitch.conf /etc/hosts)"
echo 'Linux resolver install, refresh and removal passed'
