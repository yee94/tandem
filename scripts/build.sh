#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=$PWD
export PATH="$HOME/.blood/bin:$PATH"
mkdir -p build
if [ "$(uname -s)" = Darwin ]; then
    sh scripts/screen.sh
    for target in cli/native embedded/native lab/bench/native; do
        mkdir -p "$target"
        install -m 644 /opt/homebrew/lib/libsodium.a "$target/libsodium.a"
    done
fi
(
    cd cli
    blood build tandem.main -o "$root/build/tandem"
    if [ "$(uname -s)" = Darwin ]; then
        blood build tandem.app.main -o "$root/build/tandem-app-cli"
    fi
    blood build tandem.network.main -o "$root/build/tandem-network"
    blood build tandem.cgi.main -o "$root/build/authority.cgi"
)
(
    cd lab
    blood build relay.main -o "$root/build/tandem-relay"
    blood build lab.main -o "$root/build/tandem-lab"
)
if [ "$(uname -s)" = Linux ]; then
    sodium_a=$(cc -print-file-name=libsodium.a 2>/dev/null || clang -print-file-name=libsodium.a 2>/dev/null || true)
    if [ -n "$sodium_a" ] && [ "$sodium_a" != libsodium.a ] && [ -f "$sodium_a" ]; then
        mkdir -p embedded/native
        rm -f embedded/native/libsodium.so*
        install -m 644 "$sodium_a" embedded/native/libsodium.a
    fi
    sh network/build-linux.sh build
fi
if [ "$(uname -s)" = Darwin ]; then
    blood build updater.main -o build/updater
    (
        cd desktop
        blood build tandem_ui.main -o "$root/build/tandem-ui"
    )
    sh scripts/macos.sh
fi
