#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
contents="$tmp/Tandem.app/Contents"
mkdir -p "$contents/MacOS"
cp scripts/Info.plist "$contents/Info.plist"
ditto build/Tandem.app/Contents/Frameworks "$contents/Frameworks"
ditto assets/svg "$contents/Resources/svg"
xcrun clang -mmacosx-version-min=15.0 -Werror=unguarded-availability -fobjc-arc -framework AppKit -framework QuartzCore scripts/controls-test.m -o "$contents/MacOS/tandem-ui"
"$contents/MacOS/tandem-ui"
