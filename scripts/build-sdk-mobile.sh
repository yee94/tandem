#!/usr/bin/env bash
set -euo pipefail

# Build standalone embedded Tandem SDK binaries for iOS (Simulator + Device + XCFramework)
# and Android (arm64-v8a libtandem_sdk.so + libtandem_jni.so).
# Strictly VPN/TUN-isolated (no td_tun_*, PacketTunnel, VpnService, BIND_VPN_SERVICE).

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
export PATH="$HOME/.blood/bin:$PATH"

MODE="${1:-all}" # all | ios | ios-sim | ios-device | android
OUT_ROOT="${TANDEM_SDK_MOBILE_OUT:-$ROOT_DIR/build/sdk}"
RT_PREFIX="${TANDEM_RT_PREFIX:-tandem_rt}"
ANDROID_API="${TANDEM_ANDROID_API:-28}"
IOS_MIN_VERSION="${TANDEM_IOS_MIN_VERSION:-17.4}"

die() {
  echo "build-sdk-mobile: $*" >&2
  exit 1
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

find_blood() {
  if [ -n "${BLOOD_BIN:-}" ] && [ -x "${BLOOD_BIN}" ]; then printf '%s\n' "${BLOOD_BIN}"; return 0; fi
  if [ -x "${HOME}/.blood/bin/blood" ]; then printf '%s\n' "${HOME}/.blood/bin/blood"; return 0; fi
  if command -v blood >/dev/null 2>&1; then command -v blood; return 0; fi
  return 1
}

BLOOD="$(find_blood)" || die "blood compiler not found"
[ -f "$ROOT_DIR/embedded/tandem.h" ] || die "missing embedded/tandem.h"

TMP_WORK="$(mktemp -d "${TMPDIR:-/tmp}/tandem-sdk-mobile.XXXXXX")"
trap 'rm -rf "$TMP_WORK"' EXIT

verify_header_exports() {
  local emitted_header="$1"
  for sym in \
    tandem_abi_major tandem_abi_minor tandem_capabilities \
    tandem_crypto_op tandem_frame_seal tandem_frame_open tandem_record_encode tandem_record_feed \
    tandem_directory_open tandem_directory_op tandem_directory_close \
    tandem_network_open tandem_network_op tandem_network_close \
    tandem_stream_open tandem_stream_op tandem_stream_enqueue_lane tandem_stream_dequeue_lane tandem_stream_close \
    tandem_media_open tandem_media_shard_counts tandem_media_encode_shard tandem_media_push_shard \
    tandem_media_take_frame tandem_media_feedback tandem_media_prepare_input tandem_media_receive_input tandem_media_close
  do
    grep -q "${sym}(" "$emitted_header" || die "expected symbol '${sym}' missing from Blood emitted header"
    grep -q "${sym}(" "$ROOT_DIR/embedded/tandem.h" || die "expected symbol '${sym}' missing from embedded/tandem.h"
  done
}

verify_zero_vpn_macho() {
  local bin="$1"
  if nm "$bin" 2>/dev/null | grep -iE 'td_tun_|PacketTunnel|VpnService|NEPacketTunnel|BIND_VPN_SERVICE' >/dev/null 2>&1; then
    die "forbidden VPN/TUN symbol detected in $bin"
  fi
  if strings "$bin" 2>/dev/null | grep -iE 'td_tun_new|NEPacketTunnelProvider|TandemVpnService|BIND_VPN_SERVICE' >/dev/null 2>&1; then
    die "forbidden VPN/TUN string detected in $bin"
  fi
}

verify_zero_vpn_elf() {
  local llvm_bin="$1"
  local bin="$2"
  if "$llvm_bin/llvm-nm" -D "$bin" 2>/dev/null | grep -iE 'td_tun_|PacketTunnel|VpnService|NEPacketTunnel|BIND_VPN_SERVICE' >/dev/null 2>&1; then
    die "forbidden VPN/TUN symbol detected in $bin"
  fi
  if strings "$bin" 2>/dev/null | grep -iE 'td_tun_new|NEPacketTunnelProvider|TandemVpnService|BIND_VPN_SERVICE' >/dev/null 2>&1; then
    die "forbidden VPN/TUN string detected in $bin"
  fi
}

write_manifest() {
  local dest="$1"
  local platform="$2"
  local arch="$3"
  local primary_file="$4"
  local primary_sha="$5"
  cat > "$dest" <<EOF
{
  "contract": "tandem.network/1",
  "version": "0.9.6",
  "platform": "${platform}",
  "arch": "${arch}",
  "abiMajor": 1,
  "abiMinor": 1,
  "rtPrefix": "${RT_PREFIX}",
  "capabilitiesMask": "0x1ff",
  "capabilities": ["account", "services", "stream", "observe", "media", "offlineDirect", "adaptiveRouting", "relaySet", "relayChain"],
  "vpnIsolated": true,
  "artifact": "${primary_file}",
  "sha256": "${primary_sha}"
}
EOF
}

write_dir_sums() {
  local dir="$1"
  shift
  (
    cd "$dir"
    : > SHA256SUMS.txt
    for f in "$@"; do
      printf '%s  %s\n' "$(sha256_file "$f")" "$f" >> SHA256SUMS.txt
    done
  )
}

build_ios_slice() {
  local sdk_name="$1"    # iphonesimulator | iphoneos
  local blood_target="$2" # ios-sim-arm64 | ios-arm64
  local clang_target="$3" # arm64-apple-ios17.4-simulator | arm64-apple-ios17.4
  local out_dir="$OUT_ROOT/$blood_target"

  [ "$(uname -s)" = "Darwin" ] || die "iOS SDK builds require macOS host"
  command -v xcrun >/dev/null 2>&1 || die "xcrun not found"

  echo "==> Building Tandem SDK for ${blood_target} (${sdk_name})"
  local sodium_prefix
  sodium_prefix="$(sh "$ROOT_DIR/scripts/mobile-sodium.sh" "$sdk_name" | tail -n 1)"
  [ -f "$sodium_prefix/lib/libsodium.a" ] || die "missing static libsodium.a for $sdk_name"

  mkdir -p "$out_dir"
  local core_a="$TMP_WORK/${blood_target}-core.a"
  local emitted_h="$TMP_WORK/${blood_target}.h"

  (
    cd "$ROOT_DIR"
    "$BLOOD" build tandem_sdk --release --emit staticlib --rt-prefix "$RT_PREFIX" \
      --target "$blood_target" --emit-header "$emitted_h" -o "$core_a"
  )
  verify_header_exports "$emitted_h"

  # 1. Self-contained static library (tandem_sdk + libsodium)
  libtool -static -o "$out_dir/libtandem_sdk.a" "$core_a" "$sodium_prefix/lib/libsodium.a" 2>/dev/null || \
    libtool -static -o "$out_dir/libtandem_sdk.a" "$core_a" "$sodium_prefix/lib/libsodium.a"

  # 2. Self-contained dynamic library for direct dlopen / simulator linking
  local apple_sdk
  apple_sdk="$(xcrun --sdk "$sdk_name" --show-sdk-path)"
  xcrun --sdk "$sdk_name" clang -dynamiclib \
    -target "$clang_target" \
    -isysroot "$apple_sdk" \
    -Wl,-force_load,"$core_a" \
    "$sodium_prefix/lib/libsodium.a" \
    -install_name @rpath/libtandem_sdk.dylib \
    -o "$out_dir/libtandem_sdk.dylib"

  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$out_dir/tandem.h"

  # Verify Mach-O deps, exports, and strict VPN/TUN isolation
  if otool -L "$out_dir/libtandem_sdk.dylib" | grep -i libsodium >/dev/null 2>&1; then
    die "$out_dir/libtandem_sdk.dylib dynamically links libsodium"
  fi
  local exported_syms
  exported_syms="$(nm -gU "$out_dir/libtandem_sdk.dylib")"
  for sym in _tandem_abi_major _tandem_capabilities _tandem_rt_thread_enter _tandem_network_open _sodium_init; do
    printf '%s\n' "$exported_syms" | grep -q " ${sym}\$" || die "$out_dir/libtandem_sdk.dylib missing $sym"
  done
  verify_zero_vpn_macho "$out_dir/libtandem_sdk.dylib"
  verify_zero_vpn_macho "$out_dir/libtandem_sdk.a"

  local dylib_sha
  dylib_sha="$(sha256_file "$out_dir/libtandem_sdk.dylib")"
  write_manifest "$out_dir/tandem-sdk-manifest.json" "$blood_target" "arm64" "libtandem_sdk.dylib" "$dylib_sha"
  write_dir_sums "$out_dir" "libtandem_sdk.dylib" "libtandem_sdk.a" "tandem.h" "tandem-sdk-manifest.json"

  echo "ok: ${blood_target} -> $out_dir/libtandem_sdk.dylib (sha256=${dylib_sha})"
}

build_ios_xcframework() {
  [ "$(uname -s)" = "Darwin" ] || die "XCFramework requires macOS host"
  command -v xcodebuild >/dev/null 2>&1 || die "xcodebuild not found"
  local sim_a="$OUT_ROOT/ios-sim-arm64/libtandem_sdk.a"
  local dev_a="$OUT_ROOT/ios-arm64/libtandem_sdk.a"
  [ -f "$sim_a" ] || die "missing $sim_a"
  [ -f "$dev_a" ] || die "missing $dev_a"

  local headers_dir="$TMP_WORK/xcframework-headers"
  mkdir -p "$headers_dir"
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$headers_dir/tandem.h"
  cat > "$headers_dir/module.modulemap" <<'EOF'
module CTandem {
    header "tandem.h"
    export *
}
EOF

  local xcfw_dir="$OUT_ROOT/apple"
  local xcfw="$xcfw_dir/libtandem_sdk.xcframework"
  mkdir -p "$xcfw_dir"
  rm -rf "$xcfw"

  xcodebuild -create-xcframework \
    -library "$dev_a" -headers "$headers_dir" \
    -library "$sim_a" -headers "$headers_dir" \
    -output "$xcfw"

  [ -f "$xcfw/Info.plist" ] || die "failed to create $xcfw"
  echo "ok: XCFramework -> $xcfw"
}

detect_android_ndk() {
  if [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "${ANDROID_NDK_HOME}/toolchains/llvm/prebuilt" ]; then
    printf '%s\n' "$ANDROID_NDK_HOME"
    return 0
  fi
  local sdk="${ANDROID_HOME:-}"
  if [ -z "$sdk" ] || [ ! -d "$sdk" ]; then
    for d in /opt/homebrew/share/android-commandlinetools "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" /usr/local/lib/android/sdk; do
      if [ -d "$d" ]; then sdk="$d"; break; fi
    done
  fi
  if [ -n "$sdk" ] && [ -d "$sdk/ndk" ]; then
    local cand
    cand="$(ls -d "$sdk"/ndk/* 2>/dev/null | sort -V | tail -n 1 || true)"
    if [ -n "$cand" ] && [ -d "$cand/toolchains/llvm/prebuilt" ]; then
      printf '%s\n' "$cand"
      return 0
    fi
  fi
  for d in /opt/homebrew/share/android-ndk "$HOME/.vein/android-ndk"; do
    if [ -d "$d/toolchains/llvm/prebuilt" ]; then
      printf '%s\n' "$d"
      return 0
    fi
  done
  return 1
}

build_android_arm64() {
  echo "==> Building Tandem SDK for android-arm64 (arm64-v8a, API ${ANDROID_API})"
  local ndk
  ndk="$(detect_android_ndk)" || die "Android NDK not found (set ANDROID_NDK_HOME or install via sdkmanager)"
  export ANDROID_NDK_HOME="$ndk"

  local llvm_bin
  llvm_bin="$(find "$ndk/toolchains/llvm/prebuilt" -maxdepth 2 -name bin -type d | head -n 1)"
  [ -n "$llvm_bin" ] && [ -x "$llvm_bin/clang" ] || die "missing clang in Android NDK ($ndk)"

  local sodium_prefix
  sodium_prefix="$(sh "$ROOT_DIR/scripts/mobile-sodium.sh" android | tail -n 1)"
  [ -f "$sodium_prefix/lib/libsodium.a" ] || die "missing static libsodium.a for android"

  local out_dir="$OUT_ROOT/android-arm64"
  mkdir -p "$out_dir"

  local cc_wrapper="$TMP_WORK/android-sdk-cc.sh"
  cat > "$cc_wrapper" <<EOF
#!/bin/sh
exec "$llvm_bin/clang" "\$@" "$sodium_prefix/lib/libsodium.a"
EOF
  chmod +x "$cc_wrapper"

  local emitted_h="$TMP_WORK/android-arm64.h"
  (
    cd "$ROOT_DIR"
    BLOOD_CC="$cc_wrapper" "$BLOOD" build tandem_sdk --release --emit cdylib --rt-prefix "$RT_PREFIX" \
      --target android-arm64 --emit-header "$emitted_h" -o "$out_dir/libtandem_sdk.so"
  )
  verify_header_exports "$emitted_h"

  # Build companion JNI bridge (libtandem_jni.so) linked against libtandem_sdk.so
  local android_clang="$llvm_bin/aarch64-linux-android${ANDROID_API}-clang"
  [ -x "$android_clang" ] || die "missing $android_clang"
  "$android_clang" -shared -O2 -fPIC \
    -I"$ROOT_DIR/embedded" \
    "$ROOT_DIR/bindings/android/jni/tandem_jni.c" \
    -L"$out_dir" -ltandem_sdk \
    -Wl,-soname,libtandem_jni.so \
    -Wl,--build-id=sha1 \
    -o "$out_dir/libtandem_jni.so"
  "$llvm_bin/llvm-strip" --strip-unneeded "$out_dir/libtandem_jni.so"

  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$out_dir/tandem.h"

  # Verify ELF architecture, NEEDED/SONAME, exports, and strict VPN/TUN isolation
  local elf_dyn elf_hdr_sdk elf_hdr_jni elf_syms_sdk elf_syms_jni
  elf_dyn="$("$llvm_bin/llvm-readelf" -d "$out_dir/libtandem_sdk.so")"
  if printf '%s\n' "$elf_dyn" | grep -qi libsodium; then
    die "$out_dir/libtandem_sdk.so dynamically links libsodium"
  fi
  elf_hdr_sdk="$("$llvm_bin/llvm-readelf" -h "$out_dir/libtandem_sdk.so")"
  elf_hdr_jni="$("$llvm_bin/llvm-readelf" -h "$out_dir/libtandem_jni.so")"
  printf '%s\n' "$elf_hdr_sdk" | grep -qi 'AArch64' || die "libtandem_sdk.so is not AArch64"
  printf '%s\n' "$elf_hdr_jni" | grep -qi 'AArch64' || die "libtandem_jni.so is not AArch64"
  elf_syms_sdk="$("$llvm_bin/llvm-nm" -D --defined-only "$out_dir/libtandem_sdk.so")"
  elf_syms_jni="$("$llvm_bin/llvm-nm" -D --defined-only "$out_dir/libtandem_jni.so")"
  for sym in tandem_abi_major tandem_capabilities tandem_rt_thread_enter tandem_network_open; do
    printf '%s\n' "$elf_syms_sdk" | grep -q " ${sym}\$" || die "libtandem_sdk.so missing $sym"
  done
  for sym in Java_dev_yee94_tandem_TandemNative_abiMajor Java_dev_yee94_tandem_TandemNative_networkOpen; do
    printf '%s\n' "$elf_syms_jni" | grep -q " ${sym}\$" || die "libtandem_jni.so missing $sym"
  done
  verify_zero_vpn_elf "$llvm_bin" "$out_dir/libtandem_sdk.so"
  verify_zero_vpn_elf "$llvm_bin" "$out_dir/libtandem_jni.so"

  local so_sha
  so_sha="$(sha256_file "$out_dir/libtandem_sdk.so")"
  write_manifest "$out_dir/tandem-sdk-manifest.json" "android-arm64" "arm64-v8a" "libtandem_sdk.so" "$so_sha"
  write_dir_sums "$out_dir" "libtandem_sdk.so" "libtandem_jni.so" "tandem.h" "tandem-sdk-manifest.json"

  echo "ok: android-arm64 -> $out_dir/libtandem_sdk.so (sha256=${so_sha})"
}

case "$MODE" in
  ios-sim)
    build_ios_slice iphonesimulator ios-sim-arm64 "arm64-apple-ios${IOS_MIN_VERSION}-simulator"
    ;;
  ios-device)
    build_ios_slice iphoneos ios-arm64 "arm64-apple-ios${IOS_MIN_VERSION}"
    ;;
  ios)
    build_ios_slice iphonesimulator ios-sim-arm64 "arm64-apple-ios${IOS_MIN_VERSION}-simulator"
    build_ios_slice iphoneos ios-arm64 "arm64-apple-ios${IOS_MIN_VERSION}"
    build_ios_xcframework
    ;;
  android)
    build_android_arm64
    ;;
  all)
    if [ "$(uname -s)" = "Darwin" ]; then
      build_ios_slice iphonesimulator ios-sim-arm64 "arm64-apple-ios${IOS_MIN_VERSION}-simulator"
      build_ios_slice iphoneos ios-arm64 "arm64-apple-ios${IOS_MIN_VERSION}"
      build_ios_xcframework
    fi
    build_android_arm64
    ;;
  *)
    die "usage: scripts/build-sdk-mobile.sh [all|ios|ios-sim|ios-device|android]"
    ;;
esac
