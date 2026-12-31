#!/usr/bin/env bash
set -euo pipefail

# Unpack and verify Tandem Embedded SDK release archives in an isolated temp directory.
# Usage: scripts/verify-sdk-package.sh <archive-or-dist-dir> [--run-tests]

TARGET="${1:-}"
RUN_TESTS=0
shift || true
while [ "$#" -gt 0 ]; do
  case "$1" in
    --run-tests) RUN_TESTS=1; shift ;;
    *) echo "verify-sdk-package: unknown argument: $1" >&2; exit 2 ;;
  esac
done

[ -n "$TARGET" ] || { echo "usage: scripts/verify-sdk-package.sh <archive-or-dist-dir> [--run-tests]" >&2; exit 2; }

die() {
  echo "verify-sdk-package: FAIL: $*" >&2
  exit 1
}

check_sha256_file() {
  local sumfile="$1"
  local base_dir
  base_dir="$(dirname -- "$sumfile")"
  (
    cd "$base_dir"
    if command -v sha256sum >/dev/null 2>&1; then
      tr -d '\r' < "$(basename -- "$sumfile")" | sha256sum -c - >/dev/null
    else
      tr -d '\r' < "$(basename -- "$sumfile")" | shasum -a 256 -c - >/dev/null
    fi
  ) || die "SHA-256 verification failed for $sumfile"
}

verify_manifest_json() {
  local manifest="$1"
  python3 - "$manifest" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], "r", encoding="utf-8"))
assert m.get("contract") == "tandem.network/1", f"unexpected contract: {m.get('contract')}"
assert m.get("abiMajor") == 1, f"unexpected abiMajor: {m.get('abiMajor')}"
assert m.get("abiMinor") == 0, f"unexpected abiMinor: {m.get('abiMinor')}"
assert m.get("rtPrefix") == "tandem_rt", f"unexpected rtPrefix: {m.get('rtPrefix')}"
assert m.get("capabilitiesMask") == "0x3f", f"unexpected capabilitiesMask: {m.get('capabilitiesMask')}"
assert m.get("vpnIsolated") is True, f"vpnIsolated must be true: {m.get('vpnIsolated')}"
PY
}

verify_zero_vpn_tree() {
  local root="$1"
  # 1. Verify no AndroidManifest.xml / Info.plist declares VPN permissions or packet-tunnel extensions
  python3 - "$root" <<'PY'
import os, re, sys
root = sys.argv[1]
xml_comment = re.compile(r"<!--.*?-->", re.DOTALL)
forbidden_manifest = re.compile(r"BIND_VPN_SERVICE|android\.net\.VpnService|packet-tunnel-provider|NEPacketTunnelProvider|TandemVpnService", re.I)
for dirpath, _, filenames in os.walk(root):
    for fn in filenames:
        if fn.endswith((".xml", ".plist")):
            p = os.path.join(dirpath, fn)
            text = xml_comment.sub("", open(p, "r", encoding="utf-8", errors="replace").read())
            m = forbidden_manifest.search(text)
            if m:
                sys.stderr.write(f"forbidden VPN/TUN declaration ({m.group(0)}) in {p}\n")
                sys.exit(1)
PY
  # 2. Scan compiled binaries for VPN/TUN symbols/strings
  while IFS= read -r bin; do
    [ -n "$bin" ] || continue
    if strings "$bin" 2>/dev/null | grep -iE 'td_tun_new|NEPacketTunnelProvider|TandemVpnService|BIND_VPN_SERVICE' >/dev/null 2>&1; then
      die "forbidden VPN/TUN string found in binary $bin"
    fi
  done < <(find "$root" -type f \( -name '*.dylib' -o -name '*.so' -o -name '*.a' -o -name '*.dll' \))
}

verify_one_archive() {
  local archive="$1"
  [ -f "$archive" ] || die "archive not found: $archive"
  local base
  base="$(basename -- "$archive")"
  echo "==> Verifying archive: $base"

  if [ -f "${archive}.sha256" ]; then
    check_sha256_file "${archive}.sha256"
    echo "  ok: outer .sha256 verified"
  fi

  local tmp
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/tandem-sdk-verify.XXXXXX")"
  trap 'rm -rf "$tmp"' RETURN

  case "$archive" in
    *.tar.gz|*.tgz) tar -xzf "$archive" -C "$tmp" ;;
    *.zip) unzip -q "$archive" -d "$tmp" ;;
    *) die "unsupported archive format: $archive" ;;
  esac

  local root
  root="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$root" ] || die "archive $base did not contain a top-level directory"

  [ -f "$root/SHA256SUMS.txt" ] || die "$base missing internal SHA256SUMS.txt"
  check_sha256_file "$root/SHA256SUMS.txt"
  echo "  ok: internal SHA256SUMS.txt verified"

  [ -f "$root/THIRD_PARTY_NOTICES.txt" ] || die "$base missing THIRD_PARTY_NOTICES.txt"

  verify_zero_vpn_tree "$root"
  echo "  ok: zero VPN/TUN isolation verified"

  case "$base" in
    Tandem-SDK-ios-*)
      verify_manifest_json "$root/tandem-sdk-manifest.json"
      [ -f "$root/libtandem_sdk.xcframework/Info.plist" ] || die "$base missing libtandem_sdk.xcframework"
      [ -f "$root/ios-sim-arm64/libtandem_sdk.dylib" ] || die "$base missing ios-sim-arm64/libtandem_sdk.dylib"
      [ -f "$root/ios-arm64/libtandem_sdk.dylib" ] || die "$base missing ios-arm64/libtandem_sdk.dylib"
      [ -f "$root/include/tandem.h" ] || die "$base missing include/tandem.h"
      if [ "$(uname -s)" = "Darwin" ]; then
        if otool -L "$root/ios-sim-arm64/libtandem_sdk.dylib" | grep -qi libsodium; then
          die "$base ios-sim-arm64 dylib dynamically links libsodium"
        fi
        if otool -L "$root/ios-arm64/libtandem_sdk.dylib" | grep -qi libsodium; then
          die "$base ios-arm64 dylib dynamically links libsodium"
        fi
      fi
      echo "  ok: iOS XCFramework + simulator/device dylibs verified"
      ;;
    Tandem-SDK-android-*)
      verify_manifest_json "$root/tandem-sdk-manifest.json"
      [ -f "$root/jniLibs/arm64-v8a/libtandem_sdk.so" ] || die "$base missing jniLibs/arm64-v8a/libtandem_sdk.so"
      [ -f "$root/jniLibs/arm64-v8a/libtandem_jni.so" ] || die "$base missing jniLibs/arm64-v8a/libtandem_jni.so"
      [ -f "$root/include/tandem.h" ] || die "$base missing include/tandem.h"
      [ -f "$root/bindings/android/kotlin/dev/yee94/tandem/Tandem.kt" ] || die "$base missing Kotlin bindings"
      echo "  ok: Android arm64-v8a .so + JNI + Kotlin bindings verified"
      ;;
    Tandem-SDK-macos-*|Tandem-SDK-linux-*|Tandem-SDK-windows-*)
      verify_manifest_json "$root/build/tandem-sdk-manifest.json"
      for f in sdk/network.ts sdk/native.ts sdk/server.ts sdk/browser.ts sdk/network.test.ts embedded/tandem.h build/tandem.h; do
        [ -f "$root/$f" ] || die "$base missing $f"
      done

      # Verify C11 header compiles cleanly when clang/cc is available
      if command -v cc >/dev/null 2>&1; then
        printf '#include "tandem.h"\nint main(void){return TANDEM_ABI_MAJOR == 1 ? 0 : 1;}\n' > "$tmp/hdr_check.c"
        cc -std=c11 -Wall -Wextra -Werror -fsyntax-only -I"$root/embedded" "$tmp/hdr_check.c"
        echo "  ok: C11 header syntax verified"
      fi

      # Determine whether host matches archive for live runtime execution
      local host_os host_arch matches_host=0
      host_os="$(uname -s)"
      host_arch="$(uname -m)"
      case "${base}|${host_os}-${host_arch}" in
        Tandem-SDK-macos-arm64*|Darwin-arm64) matches_host=1 ;;
        Tandem-SDK-macos-x86_64*|Darwin-x86_64) matches_host=1 ;;
        Tandem-SDK-linux-x86_64*|Linux-x86_64) matches_host=1 ;;
        Tandem-SDK-linux-arm64*|Linux-aarch64|Tandem-SDK-linux-arm64*|Linux-arm64) matches_host=1 ;;
      esac

      if [ "$RUN_TESTS" -eq 1 ] && [ "$matches_host" -eq 1 ]; then
        command -v bun >/dev/null 2>&1 || die "--run-tests requested but bun not found"
        (
          cd "$root"
          bun test sdk/network.test.ts
          bun -e '
            import { TandemDirectoryServer } from "./sdk/server.ts";
            import { mkdtempSync, rmSync } from "node:fs";
            import { tmpdir } from "node:os";
            import { join } from "node:path";
            const dir = mkdtempSync(join(tmpdir(), "tandem-unpack-dir-"));
            try {
              const s = await TandemDirectoryServer.start({ port: 0, host: "127.0.0.1", dataDir: dir });
              if (!s.directoryUrl.startsWith("http://127.0.0.1:") || s.issuerId.length !== 64) {
                throw new Error("invalid directory server state");
              }
              await s.close();
              console.log("ok: unpacked directory server smoke passed:", s.directoryUrl);
            } finally {
              rmSync(dir, { recursive: true, force: true });
            }
          '
        )
        echo "  ok: live unpacked Bun SDK + directory server tests passed"
      fi
      ;;
    *)
      die "unrecognized SDK archive name: $base"
      ;;
  esac
}

if [ -d "$TARGET" ]; then
  if [ -f "$TARGET/Tandem-SDK-SHA256SUMS.txt" ]; then
    check_sha256_file "$TARGET/Tandem-SDK-SHA256SUMS.txt"
    echo "ok: verified aggregate Tandem-SDK-SHA256SUMS.txt"
  fi
  found=0
  while IFS= read -r archive; do
    [ -n "$archive" ] || continue
    found=1
    verify_one_archive "$archive"
  done < <(find "$TARGET" -maxdepth 1 -type f \( -name 'Tandem-SDK-*.tar.gz' -o -name 'Tandem-SDK-*.zip' \) | LC_ALL=C sort)
  [ "$found" -eq 1 ] || die "no Tandem-SDK-* archives found in $TARGET"
else
  verify_one_archive "$TARGET"
fi

echo "ALL SDK PACKAGE VERIFICATIONS PASSED"
