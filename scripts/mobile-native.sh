#!/bin/sh
# Build the inputs shared by Vein's app and extension link steps.
set -eu
cd "$(dirname "$0")/.."
sodium=$(sh scripts/mobile-sodium.sh "$1")
dest=$2
mkdir -p "$dest"
tmp=$(mktemp -d "$dest/work.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
target=''
case "$1" in
    android)
        cc="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android28-clang"
        install -m 755 scripts/mobile-android-cc.sh "$tmp/clang-jni"
        set -- mobile/native/*.c mobile/android/native/*.c ;;
    iphone*)
        cc=$(xcrun --sdk "$1" -f clang)
        sdk=$(xcrun --sdk "$1" --show-sdk-path)
        target=arm64-apple-ios17.4
        if [ "$1" = iphonesimulator ]; then target=$target-simulator; fi
        set -- mobile/native/*.c ;;
esac
for file do
    name=${file#mobile/}
    obj=$(printf '%s' "${name%.c}" | tr / _).o
    "$cc" ${target:+-target "$target" -isysroot "$sdk" -fapplication-extension} \
        -O2 -fPIC -Imobile/native -I"$sodium/include" -c "$file" -o "$tmp/$obj"
done
cp "$sodium/lib/libsodium.a" "$tmp/"
if ! diff -qr "$tmp" "$dest/link" >/dev/null 2>&1; then
    rm -rf "$dest/link"
    mv "$tmp" "$dest/link"
fi
