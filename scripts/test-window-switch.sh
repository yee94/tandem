#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
contents="$tmp/Tandem.app/Contents"
mkdir -p "$contents/MacOS"
cp scripts/Info.plist "$contents/"
clang -fmodules -fobjc-arc -Wno-c23-extensions scripts/window-switch-test.m -o "$contents/MacOS/tandem-ui"
cp "$contents/MacOS/tandem-ui" "$contents/MacOS/tandem"
"$contents/MacOS/tandem-ui"
