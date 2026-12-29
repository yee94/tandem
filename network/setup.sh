#!/bin/sh
# Only the verified helper and its launchd definition become root-owned.
set -eu
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
uid=$(id -u)
label=dev.yee94.tandem.network
dest=/Library/PrivilegedHelperTools/$label
plist=/Library/LaunchDaemons/$label.plist
source=$(cd "$(dirname "$0")/../MacOS" && pwd)/tandem-network
case "${1:-install}" in
install)
    requirement='anchor apple generic and certificate leaf[subject.OU] = "6W97S9B7CZ" and identifier "dev.yee94.tandem.network"'
    codesign --verify --strict -R="$requirement" "$source"
    command=$(cat <<EOF
set -eu
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
tmp=\$(mktemp -d /Library/PrivilegedHelperTools/.tandem.XXXXXXXX)
trap 'rm -rf "\$tmp"' EXIT
install -o root -g wheel -m 755 "\$1" "\$tmp/helper"
codesign --verify --strict -R='$requirement' "\$tmp/helper"
cat >"\$tmp/service.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>$dest</string><string>$uid</string></array>
<key>KeepAlive</key><true/>
</dict></plist>
PLIST
plutil -lint "\$tmp/service.plist"
if launchctl print system/$label >/dev/null 2>&1; then
    launchctl bootout system/$label
    for i in 1 2 3 4 5 6 7 8 9 10; do
        if ! launchctl print system/$label >/dev/null 2>&1; then break; fi
        sleep 1
    done
fi
mv -f "\$tmp/helper" '$dest'
install -m 644 -o root -g wheel "\$tmp/service.plist" '$plist'
for i in 1 2 3 4 5; do
    if launchctl bootstrap system '$plist'; then break; fi
    sleep 1
done
launchctl print system/$label >/dev/null
for i in 1 2 3 4 5; do
    if test -S /var/run/dev.yee94.tandem.sock; then exit 0; fi
    sleep 1
done
exit 1
EOF
    ) ;;
remove)
    command="/bin/launchctl bootout system/$label 2>/dev/null || true
/bin/rm -f '$dest' '$plist' /var/run/dev.yee94.tandem.sock" ;;
*) exit 2 ;;
esac
exec /usr/bin/osascript - "$command" "$source" <<'APPLESCRIPT'
on run argv
    set action to "/bin/sh -c " & quoted form of (item 1 of argv) & " tandem " & quoted form of (item 2 of argv)
    do shell script action with administrator privileges with prompt "Tandem 需要管理员授权来配置域名解析和 TCP 转发。使用本机代理时，Tandem 会将已发布的设备和服务域名加入系统代理例外，退出时移除。"
end run
APPLESCRIPT
