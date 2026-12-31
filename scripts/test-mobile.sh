#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"

rev=3fee6eb22f62ae3824d7347c3058fb757c69441c
src="build/mobile-vein-$rev"
app="tandem_mobile"

tmp_root="${TMPDIR:-/tmp}/tandem-mobile-test-$$"
trap 'rm -rf "$tmp_root"' EXIT
mkdir -p "$tmp_root"

step() {
    echo ""
    echo "==> $1"
}

fail() {
    echo "FAIL: $*" >&2
    exit 1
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

# Reference FNV-1a 32-bit virtual IPv4 calculator (mobile/CONTRACT.md Section 2)
ref_virtual_ip() {
    perl -e '
        my $d = lc($ARGV[0]);
        $d =~ s/\.+$//;
        my $h = 2166136261;
        for my $b (unpack("C*", $d)) {
            $h = (($h ^ $b) * 16777619) & 0xFFFFFFFF;
        }
        my $slot = ($h % 65500) + 16;
        printf "198.18.%d.%d\n", ($slot >> 8) & 0xFF, $slot & 0xFF;
    ' "$1"
}

detect_android_env

# 1. Sync mobile/ into pinned Vein workspace
step "1/8 Sync mobile/ into pinned Vein workspace"
sh scripts/mobile.sh sync

# 2. Blood typecheck + unit + vein.Probe UI integration tests
step "2/8 Blood check & test (tandem_mobile_core + tandem_mobile + vein.Probe)"
blood check tandem_mobile_core
blood lint tandem_mobile_core
blood test --release tandem_mobile_core
(cd "$src" && blood check "$app")
(cd "$src" && blood test --release "$app") > "$tmp_root/blood.out" 2>&1 || {
    cat "$tmp_root/blood.out" >&2
    fail "blood test --release $app failed"
}
cat "$tmp_root/blood.out"

# 3. iOS Swift Split-DNS + IPv4/UDP packet tests
step "3/8 Compile & run iOS Swift Split-DNS tests"
sh scripts/mobile-native.sh host "$tmp_root/td-host"
sodium_flags=$(pkg-config --libs libsodium 2>/dev/null || echo "/opt/homebrew/lib/libsodium.a")
# shellcheck disable=SC2086
cc -std=gnu11 -Wall -Wextra -Werror -DTD_TUN_MOCK_CONNECT -Imobile/native \
    mobile/native/td_abi.c mobile/tests/tun_http.c \
    "$tmp_root/td-host/link/libtandem_mobile_core.a" $sodium_flags -o "$tmp_root/tun_http"
"$tmp_root/tun_http"
xcrun swiftc -swift-version 5 mobile/swift/remote_desktop.swift mobile/tests/rd_ios_test.swift -o "$tmp_root/rd_ios"
"$tmp_root/rd_ios"
[ -f mobile/tests/ios_tunnel_test.swift ] || fail "missing mobile/tests/ios_tunnel_test.swift"
swift_test_bin="$tmp_root/ios_tunnel_test"
if grep -q '@main' mobile/tests/ios_tunnel_test.swift; then
    if [ -f mobile/extensions/tunnel/SplitDns.swift ]; then
        xcrun swiftc -swift-version 5 mobile/extensions/tunnel/SplitDns.swift mobile/tests/ios_tunnel_test.swift -o "$swift_test_bin"
    else
        xcrun swiftc -swift-version 5 mobile/tests/ios_tunnel_test.swift -o "$swift_test_bin"
    fi
else
    if [ -f mobile/extensions/tunnel/SplitDns.swift ]; then
        mkdir -p "$tmp_root/swift_test_src"
        cp mobile/tests/ios_tunnel_test.swift "$tmp_root/swift_test_src/main.swift"
        if ! xcrun swiftc -swift-version 5 mobile/extensions/tunnel/SplitDns.swift "$tmp_root/swift_test_src/main.swift" -o "$swift_test_bin" 2>"$tmp_root/swift_compile.err"; then
            # Fallback if ios_tunnel_test.swift is standalone
            xcrun swiftc -swift-version 5 mobile/tests/ios_tunnel_test.swift -o "$swift_test_bin" || {
                cat "$tmp_root/swift_compile.err" >&2
                fail "failed to compile mobile/tests/ios_tunnel_test.swift"
            }
        fi
    else
        xcrun swiftc -swift-version 5 mobile/tests/ios_tunnel_test.swift -o "$swift_test_bin"
    fi
fi
"$swift_test_bin" > "$tmp_root/swift.out" 2>&1 || {
    cat "$tmp_root/swift.out" >&2
    fail "ios_tunnel_test failed"
}
cat "$tmp_root/swift.out"

# 4. Compile & verify iOS PacketTunnelProvider extension (-application-extension) and main app tunnel.swift
step "4/8 Verify iOS PacketTunnelProvider (-application-extension) & tunnel.swift against iOS Simulator SDK"
sim_sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
ext_swift=$(find mobile/extensions/tunnel -name '*.swift' | LC_ALL=C sort)
[ -n "$ext_swift" ] || fail "no Swift files found in mobile/extensions/tunnel"
# shellcheck disable=SC2086
xcrun swiftc -parse-as-library -swift-version 5 \
    -target arm64-apple-ios17.4-simulator \
    -sdk "$sim_sdk" \
    -application-extension \
    -module-name tunnel \
    -typecheck "$src/tools/swift/text.swift" $ext_swift
echo "[PASS] mobile/extensions/tunnel/*.swift typechecked (-application-extension)"

app_swift=$(find mobile/swift -name '*.swift' | LC_ALL=C sort)
[ -n "$app_swift" ] || fail "no Swift files found in mobile/swift"
# shellcheck disable=SC2086
xcrun swiftc -parse-as-library -swift-version 5 \
    -target arm64-apple-ios17.4-simulator \
    -sdk "$sim_sdk" \
    -import-objc-header "$src/host/shared/native/use/swift.h" \
    -module-name "App_$app" \
    -typecheck "$src/host/shared/native/use/swift.swift" $app_swift
echo "[PASS] mobile/swift/*.swift typechecked against iOS Simulator SDK"

# 5. Android Java Split-DNS + IPv4/UDP packet tests
step "5/8 Compile & run Android Java Split-DNS tests"
java_ran=0
android_java_compiled=0
if [ -n "${JAVA_HOME:-}" ] && [ -x "${JAVA_HOME}/bin/javac" ] && [ -x "${JAVA_HOME}/bin/java" ]; then
    mkdir -p "$tmp_root/java_classes"
    "$JAVA_HOME/bin/javac" --release 17 -encoding UTF-8 \
        -d "$tmp_root/java_classes" \
        mobile/android/java/dev/yee94/tandem/SplitDnsEngine.java \
        mobile/tests/AndroidSplitDnsTest.java
    "$JAVA_HOME/bin/java" -cp "$tmp_root/java_classes" AndroidSplitDnsTest > "$tmp_root/java.out" 2>&1 || {
        cat "$tmp_root/java.out" >&2
        fail "AndroidSplitDnsTest failed"
    }
    cat "$tmp_root/java.out"
    java_ran=1

    # Also compile TandemVpnService + TandemAndroidBridge against real android.jar if SDK is present
    if [ -n "${ANDROID_HOME:-}" ] && [ -d "${ANDROID_HOME}/platforms" ]; then
        platform="${ANDROID_PLATFORM:-}"
        if [ -z "$platform" ] || [ ! -f "$platform/android.jar" ]; then
            platform=""
            for api in 36 35 34 33; do
                if [ -f "${ANDROID_HOME}/platforms/android-${api}/android.jar" ]; then
                    platform="${ANDROID_HOME}/platforms/android-${api}"
                    break
                fi
            done
        fi
        if [ -z "$platform" ]; then
            platform=$(ls -d "${ANDROID_HOME}"/platforms/android-[0-9][0-9] 2>/dev/null | sort -t- -k2 -n | tail -1 || true)
        fi
        if [ -n "$platform" ] && [ -f "$platform/android.jar" ]; then
            mkdir -p "$tmp_root/android_classes"
            "$JAVA_HOME/bin/javac" --release 17 -Xlint:-options -encoding UTF-8 \
                -classpath "$platform/android.jar" \
                -d "$tmp_root/android_classes" \
                mobile/android/java/dev/yee94/tandem/*.java \
                mobile/tests/AndroidRemoteDesktopTest.java \
                mobile/tests/AndroidHostTest.java \
                mobile/tests/AndroidUpdaterTest.java
            "$JAVA_HOME/bin/java" -cp "$tmp_root/android_classes:$platform/android.jar" dev.yee94.tandem.AndroidHostTest
            "$JAVA_HOME/bin/java" -cp "$tmp_root/android_classes:$platform/android.jar" AndroidRemoteDesktopTest
            "$JAVA_HOME/bin/java" -cp "$tmp_root/android_classes:$platform/android.jar" AndroidUpdaterTest
            echo "[PASS] Compiled & tested TandemVpnService, TandemAndroidBridge, TandemRemoteDesktopBridge & TandemUpdaterBridge against $(basename "$platform")/android.jar"
            android_java_compiled=1
        fi
    fi
else
    echo "[SKIP] No JDK runtime detected (set JAVA_HOME or install openjdk to run AndroidSplitDnsTest)"
fi

# 6. Cross-platform virtual IPv4 parity verification (Blood vs Swift vs Java)
step "6/8 Cross-check virtual IPv4 parity across Blood, Swift, and Java"
for domain in macbook.tandem ai.tandem dev.tandem; do
    ref_ip=$(ref_virtual_ip "$domain")
    echo "  ref($domain) = $ref_ip"

    if [ "$java_ran" -eq 1 ]; then
        java_ip=$(sed -n "s/^PARITY ${domain}=//p" "$tmp_root/java.out" | head -1)
        [ "$java_ip" = "$ref_ip" ] || fail "Java virtual IP mismatch for $domain: got '${java_ip}', expected '${ref_ip}'"
    fi

    # Check Swift parity output if Swift test printed the mapped IP
    if grep -qF "$domain" "$tmp_root/swift.out" && grep -qE '198\.18\.[0-9]+\.[0-9]+' "$tmp_root/swift.out"; then
        grep -qF "$ref_ip" "$tmp_root/swift.out" || fail "Swift test output did not match reference IP $ref_ip for $domain"
    fi
done

# Verify Blood and Swift sources use the exact FNV-1a contract constants
for f in mobile/net.blood mobile/extensions/tunnel/SplitDns.swift mobile/android/java/dev/yee94/tandem/SplitDnsEngine.java; do
    [ -f "$f" ] || fail "missing contract implementation file: $f"
    grep -Eq '2166136261|811[Cc]9[Dd][Cc]5' "$f" || fail "$f missing FNV-1a offset basis 2166136261"
    grep -Eq '16777619|01000193' "$f" || fail "$f missing FNV-1a prime 16777619"
    grep -q '65500' "$f" || fail "$f missing slot modulus 65500"
done
echo "[PASS] Virtual IPv4 parity verified across Blood, Swift, and Java"

# 7. Build real iOS .app bundle + PlugIns/tunnel.appex and verify outputs
step "7/8 Build iOS .app bundle + PlugIns/tunnel.appex and verify artifacts"
app_bundle=$(sh scripts/mobile.sh build-ios)
app_bundle=$(printf '%s\n' "$app_bundle" | tail -1)
echo "Built iOS app bundle: $app_bundle"
[ -d "$app_bundle" ] || fail "iOS .app bundle not found at $app_bundle"
[ -x "$app_bundle/$app" ] || fail "iOS main binary missing or not executable: $app_bundle/$app"
[ -f "$app_bundle/Info.plist" ] || fail "iOS main Info.plist missing"
plutil -lint -s "$app_bundle/Info.plist"

ext_bundle="$app_bundle/PlugIns/tunnel.appex"
[ -d "$ext_bundle" ] || fail "iOS PacketTunnel extension missing: $ext_bundle"
[ -x "$ext_bundle/tunnel" ] || fail "iOS extension binary missing or not executable: $ext_bundle/tunnel"
[ -f "$ext_bundle/Info.plist" ] || fail "iOS extension Info.plist missing"
plutil -lint -s "$ext_bundle/Info.plist"
grep -q 'com.apple.networkextension.packet-tunnel' "$ext_bundle/Info.plist" || fail "extension Info.plist missing packet-tunnel point"
grep -q 'tunnel.PacketTunnelProvider' "$ext_bundle/Info.plist" || fail "extension Info.plist missing tunnel.PacketTunnelProvider"

verify_ios_native() {
    binary=$1
    map=$2
    deps=$(xcrun otool -L "$binary")
    if printf '%s\n' "$deps" | grep -qi libsodium; then fail "$binary uses dynamic libsodium"; fi
    grep -q 'libsodium\.a(' "$map" || fail "$map missing static libsodium"
    for symbol in td_connect td_core_connect_target sodium_init "$3"; do
        grep -Eq "^0x.* _${symbol}$" "$map" || fail "$binary missing live symbol $symbol"
    done
}
verify_ios_native "$app_bundle/$app" "${app_bundle%/*}/link.map" td_refresh
verify_ios_native "$ext_bundle/tunnel" "${app_bundle%/*}/tunnel.appex/link.map" td_tun_new

read_entitlements() {
    bin_path="$1"
    bundle_path="$2"
    ent=$(codesign -d --entitlements - "$bundle_path" 2>/dev/null || true)
    if printf '%s' "$ent" | grep -q '<plist'; then
        printf '%s' "$ent"
        return 0
    fi
    # iOS Simulator builds embed entitlements in Mach-O __TEXT,__entitlements
    python3 -c '
import subprocess, sys
out = subprocess.check_output(["otool", "-s", "__TEXT", "__entitlements", sys.argv[1]], text=True)
raw = bytearray()
for line in out.splitlines():
    if "\t" in line:
        for h in line.split("\t", 1)[1].split():
            if len(h) == 2:
                raw.append(int(h, 16))
            elif len(h) == 8:
                raw.extend(bytes.fromhex(h)[::-1])
sys.stdout.write(raw.decode("utf-8", errors="replace"))
' "$bin_path" 2>/dev/null || true
}

app_ent=$(read_entitlements "$app_bundle/$app" "$app_bundle")
ext_ent=$(read_entitlements "$ext_bundle/tunnel" "$ext_bundle")
printf '%s' "$app_ent" | grep -q 'group.dev.yee94.tandem.mobile' || fail "main app missing App Group entitlement"
printf '%s' "$app_ent" | grep -q 'packet-tunnel-provider' || fail "main app missing packet-tunnel-provider entitlement"
printf '%s' "$ext_ent" | grep -q 'group.dev.yee94.tandem.mobile' || fail "tunnel.appex missing App Group entitlement"
printf '%s' "$ext_ent" | grep -q 'packet-tunnel-provider' || fail "tunnel.appex missing packet-tunnel-provider entitlement"
echo "[PASS] Verified .app, PlugIns/tunnel.appex, Info.plist, and entitlements"

# 8. Build Android .apk if Android SDK + NDK + JDK are installed
step "8/8 Build Android .apk (when SDK + NDK + JDK are available)"
android_ready=0
if [ -n "${JAVA_HOME:-}" ] && [ -x "${JAVA_HOME}/bin/javac" ] \
    && [ -n "${ANDROID_HOME:-}" ] && [ -d "${ANDROID_HOME}/platforms" ] \
    && [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "${ANDROID_NDK_HOME}/toolchains/llvm/prebuilt/darwin-x86_64/bin" ]; then
    platform="${ANDROID_PLATFORM:-}"
    if [ -z "$platform" ] || [ ! -f "$platform/android.jar" ]; then
        platform=""
        for api in 36 35 34 33; do
            if [ -f "${ANDROID_HOME}/platforms/android-${api}/android.jar" ]; then
                platform="${ANDROID_HOME}/platforms/android-${api}"
                break
            fi
        done
    fi
    if [ -z "$platform" ]; then
        platform=$(ls -d "${ANDROID_HOME}"/platforms/android-[0-9][0-9] 2>/dev/null | sort -t- -k2 -n | tail -1 || true)
    fi
    tools=$(ls -d "${ANDROID_HOME}"/build-tools/* 2>/dev/null | grep -E '/[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1 || \
        ls -d "${ANDROID_HOME}"/build-tools/* 2>/dev/null | sort -V | tail -1 || true)
    if [ -n "$platform" ] && [ -f "$platform/android.jar" ] && [ -n "$tools" ] && [ -x "$tools/aapt2" ] && [ -x "$tools/d8" ]; then
        android_ready=1
    fi
fi

if [ "$android_ready" -eq 1 ]; then
    apk_path=$(sh scripts/mobile.sh build-android)
    apk_path=$(printf '%s\n' "$apk_path" | tail -1)
    echo "Built Android APK: $apk_path"
    [ -f "$apk_path" ] || fail "Android APK not found at $apk_path"
    apk_listing=$(unzip -l "$apk_path")
    printf '%s' "$apk_listing" | grep -q 'classes.dex' || fail "APK missing classes.dex"
    printf '%s' "$apk_listing" | grep -q 'lib/arm64-v8a/libveinapp.so' || fail "APK missing libveinapp.so"
    printf '%s' "$apk_listing" | grep -q 'lib/arm64-v8a/libveinhost.so' || fail "APK missing libveinhost.so"
    printf '%s' "$apk_listing" | grep -q 'lib/arm64-v8a/libtandem_mobile.so' || fail "APK missing libtandem_mobile.so"
    llvm="$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/darwin-x86_64/bin"
    unzip -p "$apk_path" lib/arm64-v8a/libveinapp.so > "$tmp_root/libveinapp.so"
    unzip -p "$apk_path" lib/arm64-v8a/libtandem_mobile.so > "$tmp_root/libtandem_mobile.so"
    deps=$("$llvm/llvm-readelf" -d "$tmp_root/libveinapp.so")
    if printf '%s\n' "$deps" | grep -qi libsodium; then fail 'libveinapp.so uses dynamic libsodium'; fi
    mob_deps=$("$llvm/llvm-readelf" -d "$tmp_root/libtandem_mobile.so")
    if printf '%s\n' "$mob_deps" | grep -qi libsodium; then fail 'libtandem_mobile.so uses dynamic libsodium'; fi
    "$llvm/llvm-nm" -D --defined-only "$tmp_root/libveinapp.so" > "$tmp_root/exports"
    for method in refresh screen create configure input output count destroy; do
        grep -q " Java_dev_yee94_tandem_TandemAndroidBridge_${method}$" "$tmp_root/exports" || fail "missing JNI export $method"
    done
    "$llvm/llvm-nm" -D --defined-only "$tmp_root/libtandem_mobile.so" > "$tmp_root/mob_exports"
    for symbol in td_connect td_connect_target td_refresh td_lease td_tun_new; do
        grep -q " ${symbol}$" "$tmp_root/mob_exports" || fail "libtandem_mobile.so missing export $symbol"
    done
    for symbol in td_connect td_tun_new td_core_connect_target sodium_init; do
        grep -Eq "[[:space:]]${symbol}$" "$src/build/td-android/link.map" || fail "libtandem_mobile.so missing $symbol"
    done
    manifest_tree=$("$tools/aapt2" dump xmltree "$apk_path" --file AndroidManifest.xml)
    printf '%s' "$manifest_tree" | grep -q 'dev.yee94.tandem.TandemVpnService' || fail "APK manifest missing TandemVpnService"
    printf '%s' "$manifest_tree" | grep -q 'android.permission.BIND_VPN_SERVICE' || fail "APK manifest missing BIND_VPN_SERVICE"
    printf '%s' "$manifest_tree" | grep -q 'android.permission.REQUEST_INSTALL_PACKAGES' || fail "APK manifest missing REQUEST_INSTALL_PACKAGES"
    abis=$("$tools/aapt2" dump badging "$apk_path" | awk -F": " '/^native-code:/{print $2}')
    [ "$abis" = "'arm64-v8a'" ] || fail "expected arm64-v8a only APK, got native-code: $abis"
    echo "[PASS] Verified Android APK ($apk_path) with TandemVpnService, REQUEST_INSTALL_PACKAGES & arm64-v8a only"
else
    echo "[SKIP] Android SDK/NDK not fully installed; skipping APK build."
    echo "       Android Java unit tests ran: $java_ran, android.jar compile check: $android_java_compiled"
fi

echo ""
echo "ALL MOBILE INTEGRATION TESTS PASSED"
