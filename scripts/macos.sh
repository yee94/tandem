#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
app=build/Tandem.app
bin=$app/Contents/MacOS
resources=$app/Contents/Resources
helper=$app/Contents/Helpers/Updater.app
mkdir -p "$bin" "$resources" "$helper/Contents/MacOS"
sh scripts/vein.sh
framework="$app/Contents/Frameworks/TandemControls.framework"
mkdir -p "$app/Contents/Frameworks"
ditto build/TandemControls.framework "$framework"
codesign --force -s - -o runtime "$framework"
install -m 644 build/Vein-notices.txt "$resources/Vein-notices.txt"
install -m 644 scripts/Updater.plist "$helper/Contents/Info.plist"
install -m 755 build/updater "$helper/Contents/MacOS/updater"
codesign --force -s - -o runtime "$helper"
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
install -m 755 build/tandem-network "$bin/tandem-network"
codesign --force -s - -i dev.yee94.tandem.network -o runtime "$bin/tandem-network"
install -m 755 network/setup.sh "$resources/network-setup.sh"
for name in tandem-ui tandem; do
    if otool -L "$bin/$name" | grep -q libsodium; then exit 1; fi
    codesign --force -s - -o runtime "$bin/$name"
done
codesign --force -s - -o runtime "$app"
codesign --verify --deep --strict "$app"
sh scripts/archive.sh
