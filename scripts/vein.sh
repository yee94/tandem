#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
rev=3fee6eb22f62ae3824d7347c3058fb757c69441c
src="build/vein-$rev"
if [ ! -e "$src/.git" ]; then
    git init -q "$src"
fi
if [ "$(git -C "$src" rev-parse --verify HEAD 2>/dev/null || true)" != "$rev" ]; then
    git -C "$src" fetch --depth=1 https://github.com/atresnjo/vein.git "$rev"
    git -C "$src" checkout --detach "$rev"
fi
blood_bin=$(command -v blood)
export VEIN_BLOOD=$(dirname "$blood_bin")
blood_ver=$("$blood_bin" --version 2>/dev/null | awk '{print $2}' || true)
if [ -n "$blood_ver" ]; then
    perl -pi -e "s/^BLOOD=.*/BLOOD=${blood_ver}/" "$src/bin/vein"
    if [ -f "$src/package.lock" ] && ! grep -q "refs/tags/v${blood_ver}" "$src/package.lock"; then
        (cd "$src" && "$blood_bin" pkg update)
    fi
fi
mkdir -p "$src/apps/controls"
cp mac/vein/* "$src/apps/controls/"
cd "$src"
bin/vein library controls
ditto build/controls-mac-library/TandemControls.framework ../TandemControls.framework
cat LICENSE THIRD_PARTY.md > ../Vein-notices.txt
