#!/usr/bin/env bash
set -euo pipefail

# Package release-ready Tandem Embedded SDK archives with SHA-256 checksums.
# Usage: scripts/package-sdk.sh [desktop|macos-x64|ios|android|all] [--out-dir <dir>]

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
export PATH="$HOME/.blood/bin:$PATH"
# Do not export Finder metadata or AppleDouble side files into the SDK.
export COPYFILE_DISABLE=1

TARGET_KIND="desktop"
OUT_DIR="$ROOT_DIR/build/dist"

while [ "$#" -gt 0 ]; do
  case "$1" in
    desktop|macos-x64|ios|android|all) TARGET_KIND="$1"; shift ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    *) echo "package-sdk: unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$OUT_DIR" in
  /*) ;;
  *) OUT_DIR="$ROOT_DIR/$OUT_DIR" ;;
esac
mkdir -p "$OUT_DIR"

die() {
  echo "package-sdk: $*" >&2
  exit 1
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

write_archive_sha() {
  local archive="$1"
  local dir
  local base
  dir="$(dirname -- "$archive")"
  base="$(basename -- "$archive")"
  (
    cd "$dir"
    printf '%s  %s\n' "$(sha256_file "$base")" "$base" > "${base}.sha256"
  )
}

write_tree_sums() {
  local root="$1"
  (
    cd "$root"
    find . -type f ! -name 'SHA256SUMS.txt' | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r f; do
      printf '%s  %s\n' "$(sha256_file "$f")" "$f"
    done > SHA256SUMS.txt
  )
}

TMP_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/tandem-sdk-stage.XXXXXX")"
trap 'rm -rf "$TMP_STAGE"' EXIT

stage_desktop_tree() {
  local label="$1"
  local lib_name="$2"
  local lib_src="$3"
  local manifest_src="$4"

  local pkg_name="Tandem-SDK-${label}"
  local stage="$TMP_STAGE/$pkg_name"
  rm -rf "$stage"
  mkdir -p "$stage/build" "$stage/embedded" "$stage/sdk" "$stage/bindings/c" "$stage/bindings/swift" "$stage/bindings/rust"

  install -m 755 "$lib_src" "$stage/build/$lib_name"
  # Only the directory server launches this binary. SDK clients load the library alone.
  local target_args=()
  install -m 644 "$ROOT_DIR/embedded/native/libsodium.a" "$ROOT_DIR/cli/native/libsodium.a"
  if [[ "$label" == macos-* ]]; then
    if [[ "$label" == macos-x86_64 && $(uname -m) == arm64 ]]; then
      target_args=(--target macos-x64)
      clang -arch x86_64 -O2 -mmacosx-version-min=15.0 -fobjc-arc -fmodules -Wno-c23-extensions -c "$ROOT_DIR/cli/native/screen.m" -o "$ROOT_DIR/build/screen-x64.o"
      libtool -static -o "$ROOT_DIR/cli/native/libscreen.a" "$ROOT_DIR/build/screen-x64.o"
    else
      sh "$ROOT_DIR/scripts/screen.sh"
    fi
  fi
  (cd "$ROOT_DIR/cli" && blood build tandem.main --release ${target_args[@]+"${target_args[@]}"} -o "$stage/build/tandem-link")
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$stage/build/tandem.h"
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$stage/embedded/tandem.h"
  install -m 644 "$manifest_src" "$stage/build/tandem-sdk-manifest.json"
  install -m 644 "$ROOT_DIR/THIRD_PARTY_NOTICES.txt" "$stage/THIRD_PARTY_NOTICES.txt"

  # Bun SDK entrypoints + directory/relay server + full test suite (network + security)
  for f in native.ts network.ts server.ts link-server.ts relay-host.ts adaptive.ts transit.ts relay-channel.ts adaptive-routing.test.ts browser.ts network.test.ts security.test.ts; do
    install -m 644 "$ROOT_DIR/sdk/$f" "$stage/sdk/$f"
  done

  # Clean C / Swift / Rust binding sources (no build/target caches)
  cp -R "$ROOT_DIR/bindings/c/"* "$stage/bindings/c/"
  cp -R "$ROOT_DIR/bindings/swift/Package.swift" "$ROOT_DIR/bindings/swift/Sources" "$ROOT_DIR/bindings/swift/Tests" "$stage/bindings/swift/"
  cp -R "$ROOT_DIR/bindings/rust/Cargo.toml" "$ROOT_DIR/bindings/rust/Cargo.lock" "$ROOT_DIR/bindings/rust/build.rs" \
    "$ROOT_DIR/bindings/rust/src" "$ROOT_DIR/bindings/rust/examples" "$stage/bindings/rust/"

  write_tree_sums "$stage"

  local archive="$OUT_DIR/${pkg_name}.tar.gz"
  tar -czf "$archive" -C "$TMP_STAGE" "$pkg_name"
  write_archive_sha "$archive"
  echo "ok: packaged $archive (sha256=$(cut -d' ' -f1 "${archive}.sha256"))"
}

package_desktop() {
  local os arch label lib_name
  os="$(uname -s)"
  arch="$(uname -m)"
  case "${os}-${arch}" in
    Darwin-arm64)  label="macos-arm64";  lib_name="libtandem_sdk.dylib" ;;
    Darwin-x86_64) label="macos-x86_64"; lib_name="libtandem_sdk.dylib" ;;
    Linux-x86_64)  label="linux-x86_64"; lib_name="libtandem_sdk.so" ;;
    Linux-aarch64|Linux-arm64) label="linux-arm64"; lib_name="libtandem_sdk.so" ;;
    *) die "unsupported desktop host ${os}-${arch}" ;;
  esac

  echo "==> Packaging Tandem Desktop SDK (${label})"
  bash "$ROOT_DIR/sdk/build.sh" --release -o "$ROOT_DIR/build/$lib_name"
  stage_desktop_tree "$label" "$lib_name" "$ROOT_DIR/build/$lib_name" "$ROOT_DIR/build/tandem-sdk-manifest.json"
}

package_macos_x64() {
  [ "$(uname -s)" = "Darwin" ] || die "macos-x64 SDK packaging requires macOS host"
  echo "==> Packaging Tandem Desktop SDK (macos-x86_64 cross-build)"
  local out_dir="$ROOT_DIR/build/sdk/macos-x86_64"
  mkdir -p "$out_dir"
  local lib_out="$out_dir/libtandem_sdk.dylib"
  local manifest_out="$out_dir/tandem-sdk-manifest.json"
  bash "$ROOT_DIR/sdk/build.sh" --release --target macos-x64 -o "$lib_out" --manifest-out "$manifest_out"
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$out_dir/tandem.h"
  stage_desktop_tree "macos-x86_64" "libtandem_sdk.dylib" "$lib_out" "$manifest_out"
}

package_ios() {
  [ "$(uname -s)" = "Darwin" ] || die "iOS SDK packaging requires macOS host"
  echo "==> Packaging Tandem iOS SDK (ios-arm64 + ios-sim-arm64 + XCFramework)"
  bash "$ROOT_DIR/scripts/build-sdk-mobile.sh" ios

  local pkg_name="Tandem-SDK-ios-arm64"
  local stage="$TMP_STAGE/$pkg_name"
  mkdir -p "$stage/include" "$stage/ios-arm64" "$stage/ios-sim-arm64" "$stage/bindings/swift"

  cp -R "$ROOT_DIR/build/sdk/apple/libtandem_sdk.xcframework" "$stage/libtandem_sdk.xcframework"
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$stage/include/tandem.h"
  install -m 644 "$ROOT_DIR/build/sdk/ios-arm64/libtandem_sdk.a" "$stage/ios-arm64/libtandem_sdk.a"
  install -m 755 "$ROOT_DIR/build/sdk/ios-arm64/libtandem_sdk.dylib" "$stage/ios-arm64/libtandem_sdk.dylib"
  install -m 644 "$ROOT_DIR/build/sdk/ios-arm64/tandem-sdk-manifest.json" "$stage/ios-arm64/tandem-sdk-manifest.json"
  install -m 644 "$ROOT_DIR/build/sdk/ios-sim-arm64/libtandem_sdk.a" "$stage/ios-sim-arm64/libtandem_sdk.a"
  install -m 755 "$ROOT_DIR/build/sdk/ios-sim-arm64/libtandem_sdk.dylib" "$stage/ios-sim-arm64/libtandem_sdk.dylib"
  install -m 644 "$ROOT_DIR/build/sdk/ios-sim-arm64/tandem-sdk-manifest.json" "$stage/ios-sim-arm64/tandem-sdk-manifest.json"
  install -m 644 "$ROOT_DIR/THIRD_PARTY_NOTICES.txt" "$stage/THIRD_PARTY_NOTICES.txt"

  cp -R "$ROOT_DIR/bindings/swift/Package.swift" "$ROOT_DIR/bindings/swift/Sources" "$ROOT_DIR/bindings/swift/Tests" "$stage/bindings/swift/"

  cat > "$stage/tandem-sdk-manifest.json" <<EOF
{
  "contract": "tandem.network/1",
  "version": "0.9.6",
  "platform": "ios",
  "slices": ["ios-arm64", "ios-arm64-simulator"],
  "abiMajor": 1,
  "abiMinor": 1,
  "rtPrefix": "tandem_rt",
  "capabilitiesMask": "0x1ff",
  "capabilities": ["account", "services", "stream", "observe", "media", "offlineDirect", "adaptiveRouting", "relaySet", "relayChain"],
  "vpnIsolated": true,
  "xcframework": "libtandem_sdk.xcframework",
  "simulatorDylib": "ios-sim-arm64/libtandem_sdk.dylib",
  "simulatorDylibSha256": "$(sha256_file "$stage/ios-sim-arm64/libtandem_sdk.dylib")",
  "deviceDylib": "ios-arm64/libtandem_sdk.dylib",
  "deviceDylibSha256": "$(sha256_file "$stage/ios-arm64/libtandem_sdk.dylib")"
}
EOF

  write_tree_sums "$stage"

  local archive="$OUT_DIR/${pkg_name}.tar.gz"
  tar -czf "$archive" -C "$TMP_STAGE" "$pkg_name"
  write_archive_sha "$archive"
  echo "ok: packaged $archive (sha256=$(cut -d' ' -f1 "${archive}.sha256"))"
}

package_android() {
  echo "==> Packaging Tandem Android SDK (arm64-v8a)"
  bash "$ROOT_DIR/scripts/build-sdk-mobile.sh" android

  local pkg_name="Tandem-SDK-android-arm64"
  local stage="$TMP_STAGE/$pkg_name"
  mkdir -p "$stage/jniLibs/arm64-v8a" "$stage/include" "$stage/bindings/android"

  install -m 755 "$ROOT_DIR/build/sdk/android-arm64/libtandem_sdk.so" "$stage/jniLibs/arm64-v8a/libtandem_sdk.so"
  install -m 755 "$ROOT_DIR/build/sdk/android-arm64/libtandem_jni.so" "$stage/jniLibs/arm64-v8a/libtandem_jni.so"
  install -m 644 "$ROOT_DIR/embedded/tandem.h" "$stage/include/tandem.h"
  install -m 644 "$ROOT_DIR/build/sdk/android-arm64/tandem-sdk-manifest.json" "$stage/tandem-sdk-manifest.json"
  install -m 644 "$ROOT_DIR/THIRD_PARTY_NOTICES.txt" "$stage/THIRD_PARTY_NOTICES.txt"

  cp -R "$ROOT_DIR/bindings/android/"* "$stage/bindings/android/"

  write_tree_sums "$stage"

  local archive="$OUT_DIR/${pkg_name}.tar.gz"
  tar -czf "$archive" -C "$TMP_STAGE" "$pkg_name"
  write_archive_sha "$archive"
  echo "ok: packaged $archive (sha256=$(cut -d' ' -f1 "${archive}.sha256"))"
}

case "$TARGET_KIND" in
  desktop) package_desktop ;;
  macos-x64) package_macos_x64 ;;
  ios) package_ios ;;
  android) package_android ;;
  all)
    package_desktop
    if [ "$(uname -s)" = "Darwin" ]; then
      if [ "$(uname -m)" = "arm64" ]; then
        package_macos_x64
      fi
      package_ios
    fi
    package_android
    ;;
esac
