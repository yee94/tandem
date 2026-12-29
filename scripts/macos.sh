#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
app=build/Tandem.app
bin=$app/Contents/MacOS
resources=$app/Contents/Resources
mkdir -p "$bin" "$resources"
install -m 644 scripts/Info.plist "$app/Contents/Info.plist"
install -m 644 assets/Tandem.icns "$resources/Tandem.icns"
install -m 644 assets/app-icon.svg "$resources/app-icon.svg"
mkdir -p "$resources/svg" build/svg
for file in assets/svg/*; do
    install -m 644 "$file" "$resources/svg/"
    install -m 644 "$file" build/svg/
done
install -m 644 THIRD_PARTY_NOTICES.txt "$resources/THIRD_PARTY_NOTICES.txt"
# Older development builds bundled the local frame experiments.
rm -f "$bin/tandem-relay" "$bin/tandem-lab"
install -m 755 build/tandem-ui "$bin/tandem-ui"
install -m 755 build/tandem-app-cli "$bin/tandem"
for name in tandem-ui tandem; do
    if otool -L "$bin/$name" | grep -q libsodium; then exit 1; fi
    codesign --force -s - -o runtime "$bin/$name"
done
codesign --force -s - -o runtime "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" build/Tandem-macOS-arm64.zip
