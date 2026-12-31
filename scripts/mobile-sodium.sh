#!/bin/sh
# Print the prefix for a static, target-specific libsodium build.
set -eu
cd "$(dirname "$0")/.."
version=1.0.23
sha=7a43b97568d3a6b6dbfe1ccef8f13a7a0a04d8ec06499c0353014d5bfe47adf4
archive="$PWD/build/libsodium-$version.tar.gz"
case "$1" in
    iphoneos|iphonesimulator)
        target=arm64-apple-ios17.4
        if [ "$1" = iphonesimulator ]; then target=$target-simulator; fi
        host=aarch64-apple-darwin23
        CC=$(xcrun --sdk "$1" -f clang)
        sdk=$(xcrun --sdk "$1" --show-sdk-path)
        CFLAGS="-target $target -isysroot $sdk -fapplication-extension" ;;
    android)
        llvm=$(find "${ANDROID_NDK_HOME:?}/toolchains/llvm/prebuilt" -maxdepth 2 -name bin -type d | head -n 1)
        [ -n "$llvm" ] || { echo 'missing Android NDK llvm bin directory' >&2; exit 1; }
        host=aarch64-linux-android
        CC="$llvm/${host}28-clang"
        export AR="$llvm/llvm-ar" RANLIB="$llvm/llvm-ranlib" NM="$llvm/llvm-nm" STRIP="$llvm/llvm-strip"
        CFLAGS='' ;;
    *) echo 'expected iphoneos, iphonesimulator or android' >&2; exit 2 ;;
esac
export CC CFLAGS="$CFLAGS -O2 -fPIC"
compiler=$("$CC" --version)
key=$(printf '%s\n' "$sha" "$compiler" "$CFLAGS" "$CC" | shasum -a 256 | cut -c1-16)
cache="$PWD/build/mobile-sodium"
prefix="$cache/$1-$key"
mkdir -p "$cache"
tmp=$(mktemp -d "$cache/work.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
if [ ! -f "$archive" ]; then
    curl -fsSL --retry 3 "https://download.libsodium.org/libsodium/releases/${archive##*/}" -o "$tmp/source"
    mv "$tmp/source" "$archive"
fi
printf '%s  %s\n' "$sha" "$archive" | shasum -a 256 -c - >&2
if [ ! -f "$prefix/lib/libsodium.a" ] || [ ! -f "$prefix/include/sodium.h" ]; then
    tar -xzf "$archive" -C "$tmp"
    echo "Building libsodium $version for $1" >&2
    (
        cd "$tmp/libsodium-$version" &&
        ./configure --host="$host" --prefix="$tmp/install" --disable-shared --enable-static --disable-pie &&
        make -j8 install
    ) >"$tmp/build.log" 2>&1 || { tail -80 "$tmp/build.log" >&2; exit 1; }
    mkdir -p "$prefix/lib"
    cp -R "$tmp/install/include" "$prefix/"
    mv "$tmp/install/lib/libsodium.a" "$prefix/lib/libsodium.a"
fi
echo "$prefix"
