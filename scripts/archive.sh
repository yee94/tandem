#!/bin/sh
set -eu
cd "$(dirname "$0")/../build"
zip=Tandem-macOS-arm64.zip
rm -f "$zip"
ditto -c -k --keepParent Tandem.app "$zip"
shasum -a 256 "$zip" > "$zip.sha256"
version=$(plutil -extract CFBundleShortVersionString raw Tandem.app/Contents/Info.plist)
printf '%s\tsha256:%s\n' "$version" "$(cut -d' ' -f1 "$zip.sha256")" > macos.tsv
