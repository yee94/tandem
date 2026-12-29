#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
if [ "$(id -u)" != 0 ]; then exec sudo -- /bin/sh "$0" "$@"; fi
src=$(cd "$(dirname "$0")" && pwd)
unit=tandem-network.service
daemon=/usr/local/libexec/tandem-network
libdir=/usr/lib
for candidate in /usr/lib/"$(uname -m)"-linux-gnu /usr/lib64; do
    if [ -e "$candidate/libc.so.6" ]; then libdir=$candidate; break; fi
done
module=$libdir/libnss_tandem.so.2
config=/etc/nsswitch.conf
action=${1:-install}
case "$action" in
    install|install-files) uid=${2:-${SUDO_UID:-}}; case "$uid" in ''|0|*[!0-9]*) echo 'Specify the non-root Tandem user UID' >&2; exit 2;; esac
        test "$(id -u "$uid")" -gt 0
        getconf GNU_LIBC_VERSION >/dev/null
        test -x "$src/tandem-network"
        test -f "$src/libnss_tandem.so.2"
        if [ "$action" = install ]; then test -d /run/systemd/system || { echo 'Use install-files and supervise tandem-network manually' >&2; exit 1; }; fi;;
    remove) if [ -f /etc/systemd/system/$unit ] && [ -d /run/systemd/system ]; then systemctl disable --now "$unit"; fi;;
    *) exit 2;;
esac
test -f "$config" && test ! -L "$config" || exit 1
tmp=$(mktemp /etc/.tandem-nss.XXXXXX)
trap 'rm -f "$tmp"' EXIT
cp -p "$config" "$tmp"
awk -v action="$action" '
    /^[[:space:]]*hosts[[:space:]]*:/ {
        found++
        sub(/ tandem \[!UNAVAIL=return\]/, "")
        if (action!="remove") {
            if ($0 ~ /:[[:space:]]+files([[:space:]]|$)/ && $0 !~ /files[[:space:]]+\[/) sub(/:[[:space:]]+files/, "& tandem [!UNAVAIL=return]")
            else sub(/:/, ": tandem [!UNAVAIL=return]")
        }
    }
    {print}
    END {if (found!=1) exit 1}
' "$config" >"$tmp"
if [ "$action" = remove ]; then
    mv -f "$tmp" "$config"
    rm -f "$daemon" "$module" "/etc/systemd/system/$unit" /run/tandem-network/records
    if [ -d /run/systemd/system ]; then systemctl daemon-reload; fi
    exit 0
fi
install -d -m 755 /usr/local/libexec /run/tandem-network
install -m 755 "$src/tandem-network" "$daemon.new"
mv -f "$daemon.new" "$daemon"
install -m 644 "$src/libnss_tandem.so.2" "$module.new"
mv -f "$module.new" "$module"
mv -f "$tmp" "$config"
if [ "$action" = install-files ]; then exit 0; fi
cat >"/etc/systemd/system/$unit" <<EOF
[Unit]
Description=Tandem local name resolution and TCP listeners
[Service]
ExecStart=$daemon $uid
RuntimeDirectory=tandem-network
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/run
CapabilityBoundingSet=CAP_CHOWN CAP_NET_BIND_SERVICE CAP_DAC_OVERRIDE
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable "$unit"
systemctl restart "$unit"
