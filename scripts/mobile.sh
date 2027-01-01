#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"

rev=3fee6eb22f62ae3824d7347c3058fb757c69441c
src="build/mobile-vein-$rev"
app="tandem_mobile"

die() {
    echo "mobile: $*" >&2
    exit 1
}

usage() {
    cat <<'U'
usage: scripts/mobile.sh <command> [options]

commands:
  sync                       Fetch pinned Vein if needed and sync mobile/ + Android Java sources
  check                      Sync and run `blood check tandem_mobile`
  test                       Sync and run `blood check` + `blood test --release tandem_mobile`
  build-ios [--device|--dev] Sync and build the iOS .app bundle + PlugIns/tunnel.appex
  package-ios                Sync, build, and sign App Store / TestFlight .ipa (requires VEIN_TEAM)
  run-ios [--device|--dev]   Sync, build, and launch on iOS Simulator (or connected iPhone with --device)
  build-android [--dev]      Sync and build the Android arm64 .apk
  package-android            Sync, build, release-sign & verify arm64-only Android .apk
  run-android                Sync, build, and install/launch on a connected Android device/emulator
  doctor                     Check Blood, Vein, Xcode/iOS, JDK, and Android SDK/NDK toolchains
U
    exit "${1:-0}"
}

detect_android_env() {
    if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME}/bin/javac" ]; then
        for d in /opt/homebrew/opt/openjdk /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk@17; do
            if [ -x "$d/bin/javac" ]; then
                JAVA_HOME="$d"
                break
            fi
        done
        if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME}/bin/javac" ]; then
            jh=$(/usr/libexec/java_home 2>/dev/null || true)
            if [ -n "$jh" ] && [ -x "$jh/bin/javac" ]; then
                JAVA_HOME="$jh"
            fi
        fi
    fi
    if [ -n "${JAVA_HOME:-}" ] && [ -x "${JAVA_HOME}/bin/javac" ]; then
        export JAVA_HOME
        export PATH="${JAVA_HOME}/bin:$PATH"
    fi

    if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "${ANDROID_HOME}/platforms" ]; then
        for d in "$HOME/.vein/android-sdk" /opt/homebrew/share/android-commandlinetools "$HOME/Library/Android/sdk"; do
            if [ -d "$d/platforms" ]; then
                ANDROID_HOME="$d"
                break
            fi
        done
    fi
    if [ -n "${ANDROID_HOME:-}" ] && [ -d "${ANDROID_HOME}" ]; then
        export ANDROID_HOME
    fi

    if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "${ANDROID_NDK_HOME}/toolchains" ]; then
        for d in /opt/homebrew/share/android-ndk "$HOME/.vein/android-ndk"; do
            if [ -d "$d/toolchains" ]; then
                ANDROID_NDK_HOME="$d"
                break
            fi
        done
        if { [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "${ANDROID_NDK_HOME}/toolchains" ]; } && [ -n "${ANDROID_HOME:-}" ] && [ -d "${ANDROID_HOME}/ndk" ]; then
            cand=$(ls -d "${ANDROID_HOME}"/ndk/* 2>/dev/null | sort -V | tail -1 || true)
            if [ -n "$cand" ] && [ -d "$cand/toolchains" ]; then
                ANDROID_NDK_HOME="$cand"
            fi
        fi
    fi
    if [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "${ANDROID_NDK_HOME}/toolchains" ]; then
        export ANDROID_NDK_HOME
    fi
}

pick_android_platform() {
    sdk_dir=$1
    if [ -n "${ANDROID_PLATFORM:-}" ] && [ -f "${ANDROID_PLATFORM}/android.jar" ]; then
        echo "$ANDROID_PLATFORM"
        return 0
    fi
    for api in 36 35 34 33; do
        if [ -f "${sdk_dir}/platforms/android-${api}/android.jar" ]; then
            echo "${sdk_dir}/platforms/android-${api}"
            return 0
        fi
    done
    ls -d "${sdk_dir}"/platforms/android-[0-9][0-9] 2>/dev/null | sort -t- -k2 -n | tail -1 || true
}

pick_android_build_tools() {
    sdk_dir=$1
    ls -d "${sdk_dir}"/build-tools/* 2>/dev/null | grep -E '/[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1 || \
        ls -d "${sdk_dir}"/build-tools/* 2>/dev/null | sort -V | tail -1 || true
}

require_android_env() {
    detect_android_env
    missing=0
    if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME}/bin/javac" ]; then
        echo "mobile: missing JDK (javac). Install via 'brew install openjdk@21' or set JAVA_HOME." >&2
        missing=1
    fi
    if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "${ANDROID_HOME}/platforms" ]; then
        echo "mobile: missing Android SDK. Run '$src/tools/android/setup' or set ANDROID_HOME." >&2
        missing=1
    else
        platform=$(pick_android_platform "${ANDROID_HOME}")
        tools=$(pick_android_build_tools "${ANDROID_HOME}")
        if [ -z "$platform" ] || [ ! -f "$platform/android.jar" ]; then
            echo "mobile: Android SDK at ${ANDROID_HOME} has no stable platform (android-35/36) android.jar." >&2
            missing=1
        fi
        if [ -z "$tools" ] || [ ! -x "$tools/aapt2" ] || [ ! -x "$tools/d8" ]; then
            echo "mobile: Android SDK at ${ANDROID_HOME} is missing build-tools (aapt2/d8). Run '$src/tools/android/setup'." >&2
            missing=1
        fi
        if [ -n "$platform" ] && [ -f "$platform/android.jar" ]; then
            export ANDROID_PLATFORM="$platform"
        fi
    fi
    if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "${ANDROID_NDK_HOME}/toolchains/llvm/prebuilt/darwin-x86_64/bin" ]; then
        echo "mobile: missing Android NDK. Run '$src/tools/android/setup' or set ANDROID_NDK_HOME." >&2
        missing=1
    fi
    [ "$missing" -eq 0 ] || exit 1
}

ensure_vein() {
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
            (cd "$src" && "$blood_bin" pkg update >&2)
        fi
    fi
}

do_sync() {
    ensure_vein
    [ -d mobile ] || die "mobile/ directory not found"

    mkdir -p "$src/apps/$app"
    rsync -a --delete \
        --exclude='/CONTRACT.md' \
        --exclude='/android' \
        --exclude='/android/**' \
        --exclude='/core' \
        --exclude='/core/**' \
        --exclude='/tests' \
        --exclude='/tests/**' \
        mobile/ "$src/apps/$app/"

    if [ -d mobile/android/java/dev/yee94/tandem ]; then
        mkdir -p "$src/host/android/java/dev/yee94/tandem"
        rsync -a --delete --include='*.java' --exclude='*' \
            mobile/android/java/dev/yee94/tandem/ \
            "$src/host/android/java/dev/yee94/tandem/"
    fi

    # Inject app-level <service> entries (ANDROID_SERVICES) inside <application> for Android VPN service
    if [ -f "$src/tools/android/vein.sh" ] && ! grep -q 'ANDROID_SERVICES' "$src/tools/android/vein.sh"; then
        perl -0777 -pi -e 's|(  printf \x27  </application>\\n</manifest>\\n\x27)|  [ -z "\${ANDROID_SERVICES:-}" ] \|\| printf "    %s\\n" "\$ANDROID_SERVICES"\n$1|' "$src/tools/android/vein.sh"
    fi

    # Honor ANDROID_PLATFORM and ignore preview/beta SDK platforms (e.g. android-38.0-beta1 removes FingerprintManager)
    if [ -f "$src/tools/android/vein.sh" ] && ! grep -q 'ANDROID_PLATFORM' "$src/tools/android/vein.sh"; then
        perl -pi -e 's#platform=\$\(ls -d "\$sdk"/platforms/android-\* 2>/dev/null \| sort -t- -k2 -n \| tail -1\)#platform=\${ANDROID_PLATFORM:-}; if [ -z "\$platform" ]; then for _api in 36 35 34 33; do [ -f "\$sdk/platforms/android-\$_api/android.jar" ] && platform="\$sdk/platforms/android-\$_api" && break; done; fi; [ -n "\$platform" ] || platform=\$(ls -d "\$sdk"/platforms/android-[0-9][0-9] 2>/dev/null | sort -t- -k2 -n | tail -1)#' "$src/tools/android/vein.sh"
    fi

    if [ -f mobile/android/install.sh ]; then
        sh mobile/android/install.sh "$src" >&2
    fi

    # Vein links the app and extension separately. Keep both link maps for tests
    # since release binaries have their local symbols stripped.
    if ! grep -q 'TANDEM_NATIVE"\/\*\.a' "$src/bin/vein"; then
        perl -pi -e '
            s/fresh "\$exe" /fresh "\$exe" "\$TANDEM_NATIVE" / if /\$\{swift%/ && !/TANDEM_NATIVE/;
            s/\$swift "\$TANDEM_NATIVE"\/\*\.o "\$TANDEM_NATIVE"\/libsodium\.a -lobjc/\$swift "\$TANDEM_NATIVE"\/*.o "\$TANDEM_NATIVE"\/*.a -lobjc/;
            s/\$swift -lobjc/\$swift "\$TANDEM_NATIVE"\/*.o "\$TANDEM_NATIVE"\/*.a -lobjc/;
            s/ -o "\$exe.new"/ -Wl,-map,"\$out\/link.map" -o "\$exe.new"/ if /-fapplication-extension / && !/link\.map/;
        ' "$src/bin/vein"
    fi
    if ! grep -q 'libtandem_mobile.so' "$src/tools/android/vein.sh"; then
        perl -pi -e '
            s/fresh "\$out\/blood" /fresh "\$out\/blood" "\$TANDEM_NATIVE" / if /libveinapp.so/ && !/TANDEM_NATIVE/;
            s#"\$llvm/clang"#"\$ROOT/\$TANDEM_NATIVE/clang-jni"# if /clang_with .* -lveinhost/;
            s|cp "\$kept/libveinhost\.so" "\$lib/libveinhost\.so"|cp "\$kept/libveinhost.so" "\$lib/libveinhost.so"; cp "\$ROOT/\$TANDEM_NATIVE/libtandem_mobile.so" "\$lib/libtandem_mobile.so"|;
            s|lib/arm64-v8a/libveinapp\.so lib/arm64-v8a/libveinhost\.so|lib/arm64-v8a/libveinapp.so lib/arm64-v8a/libveinhost.so lib/arm64-v8a/libtandem_mobile.so|;
        ' "$src/tools/android/vein.sh"
    fi

    # Optional release version/build overrides from CI (MOBILE_VERSION / MOBILE_BUILD)
    if [ -n "${MOBILE_VERSION:-}" ]; then
        conf_ver="$MOBILE_VERSION"
        if [ "${MOBILE_IOS_MARKETING_VERSION:-0}" = "1" ]; then
            conf_ver="${MOBILE_VERSION%%-*}"
        fi
        perl -pi -e "s/^VERSION=.*/VERSION=${conf_ver}/" "$src/apps/$app/vein.conf"
        perl -pi -e "s/^pub const APP_VERSION: str = .*/pub const APP_VERSION: str = \"${MOBILE_VERSION}\"/" "$src/apps/$app/updater.blood"
    fi
    if [ -n "${MOBILE_BUILD:-}" ]; then
        perl -pi -e "s/^BUILD=.*/BUILD=${MOBILE_BUILD}/" "$src/apps/$app/vein.conf"
        perl -pi -e "s/^pub const APP_BUILD: u32 = .*/pub const APP_BUILD: u32 = ${MOBILE_BUILD}/" "$src/apps/$app/updater.blood"
    fi
}

prepare_native() {
    case "$1" in
        --ios) native_sdk=iphonesimulator ;;
        --device) native_sdk=iphoneos ;;
        --android) native_sdk=android ;;
    esac
    export TANDEM_NATIVE="build/td-$native_sdk/link"
    sh scripts/mobile-native.sh "$native_sdk" "$src/build/td-$native_sdk"
}

[ $# -gt 0 ] || usage 2
cmd=$1
shift

case "$cmd" in
    -h | --help | help)
        usage 0
        ;;
    sync)
        do_sync
        echo "Synced mobile/ -> $src/apps/$app and Android Java -> $src/host/android/java/dev/yee94/tandem"
        ;;
    check)
        do_sync
        (cd "$src" && blood check "$app")
        ;;
    test)
        do_sync
        (cd "$src" && blood check "$app" && blood test --release "$app")
        ;;
    build-ios)
        target_flag="--ios"
        extra_flags=""
        for arg in "$@"; do
            case "$arg" in
                --device) target_flag="--device" ;;
                --ios) target_flag="--ios" ;;
                --dev) extra_flags="$extra_flags --dev" ;;
                *) die "unknown option for build-ios: $arg" ;;
            esac
        done
        do_sync
        prepare_native "$target_flag"
        # shellcheck disable=SC2086
        (cd "$src" && bin/vein build "$app" "$target_flag" $extra_flags)
        ;;
    package-ios)
        MOBILE_IOS_MARKETING_VERSION=1 do_sync
        prepare_native --device
        ipa=$(cd "$src" && bin/vein package "$app" --ios)
        ipa=$(printf '%s\n' "$ipa" | tail -1)
        bundle="$src/build/${app}-device/Tandem.app"
        sign_id=$(sed -n '2p' "$src/build/${app}-device/signing" 2>/dev/null || true)
        [ -n "$sign_id" ] || die "missing distribution signing identity after vein package"
        tmp_pkg="${TMPDIR:-/tmp}/tandem-ipa-pkg-$$"
        trap 'rm -rf "$tmp_pkg"' EXIT
        mkdir -p "$tmp_pkg/Payload"
        ditto "$bundle" "$tmp_pkg/Payload/Tandem.app"
        for target in "$tmp_pkg/Payload/Tandem.app/PlugIns/tunnel.appex" "$tmp_pkg/Payload/Tandem.app"; do
            ent="$tmp_pkg/$(basename "$target").entitlements"
            codesign -d --entitlements :- "$target" 2>/dev/null > "$ent"
            /usr/libexec/PlistBuddy -c "Add :beta-reports-active bool true" "$ent" 2>/dev/null || \
                /usr/libexec/PlistBuddy -c "Set :beta-reports-active true" "$ent"
            codesign --force --sign "$sign_id" --timestamp --generate-entitlement-der --entitlements "$ent" "$target" >/dev/null 2>&1
        done
        codesign --verify --deep --strict "$tmp_pkg/Payload/Tandem.app"
        rm -f "$ipa"
        (cd "$tmp_pkg" && zip -qry "$ipa" Payload)
        echo "$ipa"
        ;;
    run-ios)
        target_flag="--ios"
        extra_flags=""
        for arg in "$@"; do
            case "$arg" in
                --device) target_flag="--device" ;;
                --ios) target_flag="--ios" ;;
                --dev) extra_flags="$extra_flags --dev" ;;
                *) die "unknown option for run-ios: $arg" ;;
            esac
        done
        do_sync
        prepare_native "$target_flag"
        # shellcheck disable=SC2086
        (cd "$src" && bin/vein run "$app" "$target_flag" $extra_flags)
        ;;
    build-android)
        extra_flags=""
        for arg in "$@"; do
            case "$arg" in
                --dev) extra_flags="$extra_flags --dev" ;;
                *) die "unknown option for build-android: $arg" ;;
            esac
        done
        ensure_vein
        require_android_env
        do_sync
        prepare_native --android
        # shellcheck disable=SC2086
        (cd "$src" && bin/vein build "$app" --android $extra_flags)
        ;;
    package-android)
        ensure_vein
        require_android_env
        do_sync
        # The release workflow captures stdout as the APK path.
        prepare_native --android >&2
        built_apk=$(cd "$src" && bin/vein build "$app" --android)
        built_apk=$(printf '%s\n' "$built_apk" | tail -1)
        [ -f "$built_apk" ] || die "missing built APK at $built_apk"
        tools=$(pick_android_build_tools "${ANDROID_HOME}")
        ver="${MOBILE_VERSION:-$(awk -F= '/^VERSION=/{print $2}' "$src/apps/$app/vein.conf")}"
        out_apk="$PWD/build/Tandem-${ver}-android-arm64.apk"
        mkdir -p "$PWD/build"
        if [ -n "${ANDROID_KEYSTORE:-}" ]; then
            [ -f "$ANDROID_KEYSTORE" ] || die "ANDROID_KEYSTORE not found: $ANDROID_KEYSTORE"
            : "${ANDROID_KEY_ALIAS:?}" "${ANDROID_KEYSTORE_PASSWORD:?}" "${ANDROID_KEY_PASSWORD:?}"
            tmp_apk="${TMPDIR:-/tmp}/tandem-apk-pkg-$$"
            trap 'rm -rf "$tmp_apk"' EXIT
            mkdir -p "$tmp_apk"
            cp "$built_apk" "$tmp_apk/unsigned.apk"
            zip -qd "$tmp_apk/unsigned.apk" "META-INF/*" 2>/dev/null || true
            "$tools/zipalign" -P 16 -f 4 "$tmp_apk/unsigned.apk" "$tmp_apk/aligned.apk"
            "$tools/apksigner" sign \
                --ks "$ANDROID_KEYSTORE" \
                --ks-key-alias "$ANDROID_KEY_ALIAS" \
                --ks-pass "env:ANDROID_KEYSTORE_PASSWORD" \
                --key-pass "env:ANDROID_KEY_PASSWORD" \
                --out "$out_apk" "$tmp_apk/aligned.apk"
        else
            cp "$built_apk" "$out_apk"
        fi
        "$tools/apksigner" verify --print-certs "$out_apk" >/dev/null
        # Enforce arm64-v8a only (no x86/armeabi bloat)
        abis=$("$tools/aapt2" dump badging "$out_apk" | awk -F": " '/^native-code:/{print $2}')
        [ "$abis" = "'arm64-v8a'" ] || die "expected arm64-v8a only APK, got native-code: $abis"
        shasum -a 256 "$out_apk" | awk '{print $1}' > "${out_apk}.sha256"
        echo "$out_apk"
        ;;
    run-android)
        ensure_vein
        require_android_env
        do_sync
        prepare_native --android
        (cd "$src" && bin/vein run "$app" --android)
        ;;
    doctor)
        detect_android_env
        echo "=== Blood ==="
        if command -v blood >/dev/null 2>&1; then
            blood --version
        else
            echo "missing: blood (expected in \$HOME/.blood/bin)"
        fi
        echo "=== Vein ==="
        if [ -x "$src/bin/vein" ]; then
            echo "pinned Vein ready at $src ($rev)"
        else
            echo "Vein not yet fetched at $src (run 'scripts/mobile.sh sync')"
        fi
        echo "=== iOS ==="
        if [ -x "$src/bin/vein" ] && [ -f "$src/apps/$app/vein.conf" ]; then
            (cd "$src" && bin/vein doctor "$app" || true)
        else
            xcrun --sdk iphonesimulator --show-sdk-path 2>&1 || echo "iOS simulator SDK unavailable"
        fi
        echo "=== Android ==="
        echo "JAVA_HOME=${JAVA_HOME:-<unset>}"
        echo "ANDROID_HOME=${ANDROID_HOME:-<unset>}"
        echo "ANDROID_NDK_HOME=${ANDROID_NDK_HOME:-<unset>}"
        if [ -x "$src/bin/vein" ] && [ -f "$src/apps/$app/vein.conf" ]; then
            (cd "$src" && bin/vein doctor "$app" --android || true)
        fi
        ;;
    *)
        die "unknown command: $cmd (run 'scripts/mobile.sh --help')"
        ;;
esac
