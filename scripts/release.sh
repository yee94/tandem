#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tmp=$(mktemp -d "${RUNNER_TEMP:?}/tandem.XXXXXXXX")
keychain="$tmp/signing.keychain-db"
trap 'security delete-keychain "$keychain" 2>/dev/null || true; rm -rf "$tmp"' EXIT
password=$(openssl rand -hex 32)
printf %s "${CSC_LINK:?}" | base64 -D > "$tmp/signing.p12"
printf %s "${APP_STORE_CONNECT_PRIVATE_KEY_BASE64:?}" | base64 -D > "$tmp/key.p8"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$tmp/signing.p12" -k "$keychain" -P "${CSC_KEY_PASSWORD:?}" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
identity=$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application: .*\(6W97S9B7CZ\)/ {print $2; exit}')
app=build/Tandem.app
plutil -replace CFBundleVersion -string "${GITHUB_RUN_NUMBER:?}" "$app/Contents/Info.plist"
for target in "$app/Contents/Helpers/Updater.app" "$app/Contents/MacOS/tandem" "$app"; do
    codesign --keychain "$keychain" --force --timestamp --options runtime --sign "${identity:?}" "$target"
done
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "$tmp/submission.zip"
xcrun notarytool submit "$tmp/submission.zip" --wait --key "$tmp/key.p8" \
    --key-id "${APP_STORE_CONNECT_KEY_ID:?}" --issuer "${APP_STORE_CONNECT_ISSUER_ID:?}"
xcrun stapler staple "$app"
xcrun stapler validate "$app"
"$app/Contents/Helpers/Updater.app/Contents/MacOS/updater" verify
sh scripts/archive.sh
