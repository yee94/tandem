#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tmp=$(mktemp -d "${RUNNER_TEMP:?}/tandem.XXXXXXXX")
keychain="$tmp/signing.keychain-db"
original=()
while IFS= read -r path; do
    [[ -z "$path" ]] || original+=("$path")
done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"(.*)"$/\1/')
cleanup() {
    if (( ${#original[@]} )); then
        security list-keychains -d user -s "${original[@]}" || true
    fi
    security delete-keychain "$keychain" 2>/dev/null || true
    rm -rf "$tmp"
}
trap cleanup EXIT
password=$(openssl rand -hex 32)
printf %s "${CSC_LINK:?}" | base64 -D > "$tmp/signing.p12"
printf %s "${APP_STORE_CONNECT_PRIVATE_KEY_BASE64:?}" | base64 -D > "$tmp/key.p8"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$tmp/signing.p12" -k "$keychain" -P "${CSC_KEY_PASSWORD:?}" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
# Resolve the identity through the same search list codesign will use.
security list-keychains -d user -s "$keychain"
identity=$(security find-identity -v -p codesigning | awk '/Developer ID Application: .*\(6W97S9B7CZ\)/ {print $2}')
if [[ ! "$identity" =~ ^[A-Fa-f0-9]{40}$ ]]; then
    echo 'Expected one valid Developer ID Application identity for the Tandem team.' >&2
    exit 1
fi
app=build/Tandem.app
codesign --force --timestamp --options runtime -i dev.yee94.tandem.network --sign "$identity" "$app/Contents/MacOS/tandem-network"
codesign --force --timestamp --options runtime -i dev.yee94.tandem.cli --sign "$identity" "$app/Contents/MacOS/tandem"
plutil -replace CFBundleVersion -string "${GITHUB_RUN_NUMBER:?}" "$app/Contents/Info.plist"
for target in "$app/Contents/Frameworks/TandemControls.framework" "$app/Contents/Helpers/Updater.app" "$app"; do
    codesign --force --timestamp --options runtime --sign "$identity" "$target"
done
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "$tmp/submission.zip"
xcrun notarytool submit "$tmp/submission.zip" --wait --key "$tmp/key.p8" \
    --key-id "${APP_STORE_CONNECT_KEY_ID:?}" --issuer "${APP_STORE_CONNECT_ISSUER_ID:?}"
xcrun stapler staple "$app"
xcrun stapler validate "$app"
"$app/Contents/Helpers/Updater.app/Contents/MacOS/updater" verify
sh scripts/archive.sh
