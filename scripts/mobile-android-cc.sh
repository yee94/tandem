#!/bin/sh
# Blood generates an anonymous export map with a local wildcard. Extend only
# the app link, keeping the host ABI and all other symbols private.
set -eu
for arg do
    case "$arg" in
        --version-script=*)
            native=$(dirname "$0")
            perl -0777 -pi -e 's/global:/global: Java_dev_yee94_tandem_*; JNI_OnLoad;/ or die "unknown Blood export map"' "${arg#*=}"
            set -- "$@" "$native/android_native_android.o" -L"$native" -ltandem_mobile -Wl,-Map,"$native/../app-link.map"
            break ;;
    esac
done
exec "$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin/clang" "$@"
