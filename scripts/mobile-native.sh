#!/bin/sh
# Build the Blood mobile core (mobile/core) and thin POSIX/JNI glue shared by
# Vein's iOS app, iOS PacketTunnel extension, and Android APK link steps.
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
dest=$2
mkdir -p "$dest"
tmp=$(mktemp -d "$dest/work.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT

case "$1" in
    android)
        sodium=$(sh scripts/mobile-sodium.sh android)
        cc="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android28-clang"
        "$cc" -O2 -fPIC -Imobile/native -c mobile/native/td_abi.c -o "$tmp/td_abi.o"
        "$cc" -O2 -fPIC -Imobile/native -c mobile/android/native/android.c -o "$tmp/android_native_android.o"
        cat > "$tmp/clang-core" <<EOF
#!/bin/sh
set -eu
for arg do
    case "\$arg" in
        --version-script=*)
            perl -0777 -pi -e 's/global:/global: td_lease; td_connect; td_connect_target; td_refresh; td_tun_new; td_tun_config; td_tun_input; td_tun_read; td_tun_count; td_paths; td_tun_free;/' "\${arg#*=}"
            set -- "\$@" -Wl,-soname,libtandem_mobile.so "$tmp/td_abi.o" "$sodium/lib/libsodium.a" -Wl,-Map,"$dest/link.map"
            break ;;
    esac
done
exec "$cc" "\$@"
EOF
        chmod 755 "$tmp/clang-core"
        BLOOD_CC="$tmp/clang-core" blood build tandem_mobile_core \
            --emit cdylib --target android-arm64 --rt-prefix td_mob_rt --release --opt z \
            -o "$tmp/libtandem_mobile.so"
        rm -f "$tmp/td_abi.o" "$tmp/clang-core"
        install -m 755 scripts/mobile-android-cc.sh "$tmp/clang-jni"
        ;;
    iphone*)
        sodium=$(sh scripts/mobile-sodium.sh "$1")
        cc=$(xcrun --sdk "$1" -f clang)
        sdk=$(xcrun --sdk "$1" --show-sdk-path)
        target=arm64-apple-ios17.4
        blood_target=ios-arm64
        if [ "$1" = iphonesimulator ]; then
            target=$target-simulator
            blood_target=ios-sim-arm64
        fi
        blood build tandem_mobile_core \
            --emit staticlib --target "$blood_target" --rt-prefix td_mob_rt --release --opt z \
            -o "$tmp/libtandem_mobile_core.a"
        "$cc" -target "$target" -isysroot "$sdk" -fapplication-extension \
            -O2 -fPIC -Imobile/native -c mobile/native/td_abi.c -o "$tmp/native_td_abi.o"
        cp "$sodium/lib/libsodium.a" "$tmp/"
        ;;
    host)
        blood build tandem_mobile_core \
            --emit staticlib --rt-prefix td_mob_rt --release \
            -o "$tmp/libtandem_mobile_core.a"
        ;;
    *)
        echo "mobile-native: unknown target $1" >&2
        exit 2
        ;;
esac

if ! diff -qr "$tmp" "$dest/link" >/dev/null 2>&1; then
    rm -rf "$dest/link"
    mv "$tmp" "$dest/link"
fi
