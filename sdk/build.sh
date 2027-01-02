#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

EMIT="cdylib"
TARGET=""
OUT=""
PROFILE="release"
RT_PREFIX="tandem_rt"
CHECK_HEADER=1
MANIFEST_OUT=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --emit) EMIT="$2"; shift 2 ;;
    --target) TARGET="$2"; shift 2 ;;
    -o|--out) OUT="$2"; shift 2 ;;
    --manifest-out) MANIFEST_OUT="$2"; shift 2 ;;
    --dev) PROFILE="dev"; shift ;;
    --release) PROFILE="release"; shift ;;
    --rt-prefix) RT_PREFIX="$2"; shift 2 ;;
    --no-check-header) CHECK_HEADER=0; shift ;;
    *) echo "error: unknown argument: $1" >&2; exit 2 ;;
  esac
done

find_blood() {
  if [ -n "${BLOOD_BIN:-}" ] && [ -x "${BLOOD_BIN}" ]; then printf '%s\n' "${BLOOD_BIN}"; return 0; fi
  if [ -x "${HOME}/.blood/bin/blood" ]; then printf '%s\n' "${HOME}/.blood/bin/blood"; return 0; fi
  if [ -x "/opt/blood/blood" ]; then printf '%s\n' "/opt/blood/blood"; return 0; fi
  if command -v blood >/dev/null 2>&1; then command -v blood; return 0; fi
  return 1
}

find_linux_static_sodium() {
  if [ -n "${TANDEM_LINUX_SODIUM_A:-}" ] && [ -f "${TANDEM_LINUX_SODIUM_A}" ]; then
    printf '%s\n' "${TANDEM_LINUX_SODIUM_A}"
    return 0
  fi
  for compiler in clang cc gcc; do
    if command -v "$compiler" >/dev/null 2>&1; then
      local found
      found="$("$compiler" -print-file-name=libsodium.a 2>/dev/null || true)"
      if [ -n "$found" ] && [ "$found" != "libsodium.a" ] && [ -f "$found" ]; then
        printf '%s\n' "$found"
        return 0
      fi
    fi
  done
  for p in \
    "/usr/lib/$(uname -m)-linux-gnu/libsodium.a" \
    "/lib/$(uname -m)-linux-gnu/libsodium.a" \
    /usr/lib/x86_64-linux-gnu/libsodium.a \
    /usr/lib/aarch64-linux-gnu/libsodium.a \
    /lib/x86_64-linux-gnu/libsodium.a \
    /lib/aarch64-linux-gnu/libsodium.a \
    /usr/lib64/libsodium.a \
    /usr/lib/libsodium.a; do
    if [ -f "$p" ]; then
      printf '%s\n' "$p"
      return 0
    fi
  done
  return 1
}

BLOOD="$(find_blood)" || { echo "error: blood compiler not found" >&2; exit 1; }

if [ "$(uname -s)" = "Darwin" ]; then
  if [ "$TARGET" = "macos-x64" ] || [ "$TARGET" = "x86_64-apple-darwin" ]; then
    SODIUM_X64="$(sh "$ROOT_DIR/scripts/mobile-sodium.sh" macos-x64 | tail -n 1)"
    mkdir -p "$ROOT_DIR/embedded/native"
    if [ -f /opt/homebrew/lib/libsodium.a ]; then
      lipo -create /opt/homebrew/lib/libsodium.a "$SODIUM_X64/lib/libsodium.a" -output "$ROOT_DIR/embedded/native/libsodium.a"
    else
      install -m 644 "$SODIUM_X64/lib/libsodium.a" "$ROOT_DIR/embedded/native/libsodium.a"
    fi
  elif [ -z "$TARGET" ] && [ ! -f "$ROOT_DIR/embedded/native/libsodium.a" ]; then
    if [ -f /opt/homebrew/lib/libsodium.a ]; then
      mkdir -p "$ROOT_DIR/embedded/native"
      install -m 644 /opt/homebrew/lib/libsodium.a "$ROOT_DIR/embedded/native/libsodium.a"
    elif [ -f /usr/local/lib/libsodium.a ]; then
      mkdir -p "$ROOT_DIR/embedded/native"
      install -m 644 /usr/local/lib/libsodium.a "$ROOT_DIR/embedded/native/libsodium.a"
    fi
  fi
elif [ "$(uname -s)" = "Linux" ]; then
  if [ -z "$TARGET" ] || [[ "$TARGET" == *linux* ]]; then
    LINUX_SODIUM_A="$(find_linux_static_sodium)" || {
      echo "error: static libsodium.a not found on Linux (install libsodium-dev or set TANDEM_LINUX_SODIUM_A)" >&2
      exit 1
    }
    mkdir -p "$ROOT_DIR/embedded/native"
    rm -f "$ROOT_DIR/embedded/native"/libsodium.so*
    install -m 644 "$LINUX_SODIUM_A" "$ROOT_DIR/embedded/native/libsodium.a"
  fi
fi

default_out_path() {
  if [ "$EMIT" = "staticlib" ]; then
    printf '%s\n' "$ROOT_DIR/build/libtandem_sdk.a"
    return 0
  fi
  local os_hint="${TARGET:-$(uname -s)}"
  case "$os_hint" in
    Darwin*|*darwin*|*macos*|*ios*) printf '%s\n' "$ROOT_DIR/build/libtandem_sdk.dylib" ;;
    Linux*|*linux*|*android*) printf '%s\n' "$ROOT_DIR/build/libtandem_sdk.so" ;;
    MINGW*|MSYS*|CYGWIN*|*windows*|*win32*) printf '%s\n' "$ROOT_DIR/build/tandem_sdk.dll" ;;
    *) echo "error: unsupported platform '$os_hint'" >&2; exit 1 ;;
  esac
}

if [ -z "$OUT" ]; then
  OUT="$(default_out_path)"
else
  case "$OUT" in
    /*) ;;
    *) OUT="$ROOT_DIR/$OUT" ;;
  esac
fi

mkdir -p "$(dirname -- "$OUT")"

ARGS=(build tandem_sdk --emit "$EMIT" --rt-prefix "$RT_PREFIX" -o "$OUT")
if [ "$PROFILE" = "dev" ]; then ARGS+=(--dev); else ARGS+=(--release); fi
if [ -n "$TARGET" ]; then ARGS+=(--target "$TARGET"); fi

TMP_HEADER=""
if [ "$CHECK_HEADER" -eq 1 ]; then
  HEADER_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tandem_check_header.XXXXXX")"
  TMP_HEADER="$HEADER_DIR/tandem.h"
  trap 'rm -f "$TMP_HEADER"; rmdir "$HEADER_DIR"' EXIT
  ARGS+=(--emit-header "$TMP_HEADER")
fi

cd "$ROOT_DIR"
"$BLOOD" "${ARGS[@]}"

if [ ! -s "$OUT" ]; then
  echo "error: build succeeded but output file is missing: $OUT" >&2
  exit 1
fi

install -m 644 "$ROOT_DIR/embedded/tandem.h" "$ROOT_DIR/build/tandem.h"

# Verify header exports and VPN/TUN isolation
if [ "$CHECK_HEADER" -eq 1 ]; then
  for sym in \
    tandem_abi_major tandem_abi_minor tandem_capabilities \
    tandem_crypto_op tandem_frame_seal tandem_frame_open tandem_record_encode tandem_record_feed \
    tandem_directory_open tandem_directory_op tandem_directory_close \
    tandem_network_open tandem_network_op tandem_network_close \
    tandem_stream_open tandem_stream_op tandem_stream_enqueue_lane tandem_stream_dequeue_lane tandem_stream_close \
    tandem_media_open tandem_media_shard_counts tandem_media_encode_shard tandem_media_push_shard \
    tandem_media_take_frame tandem_media_feedback tandem_media_prepare_input tandem_media_receive_input tandem_media_close
  do
    if ! grep -q "${sym}(" "$TMP_HEADER"; then
      echo "error: expected symbol '${sym}' missing from Blood emitted header" >&2
      exit 1
    fi
    if ! grep -q "${sym}(" "$ROOT_DIR/embedded/tandem.h"; then
      echo "error: expected symbol '${sym}' missing from embedded/tandem.h" >&2
      exit 1
    fi
  done
  echo "ok: verified C ABI header symbols against embedded/tandem.h"
fi

# Verify zero dynamic libsodium linkage and expected architecture on macOS / Linux (self-contained static archive required)
if [ "$(uname -s)" = "Darwin" ] && [ "$EMIT" = "cdylib" ] && command -v otool >/dev/null 2>&1; then
  if [ -z "$TARGET" ] || [ "$TARGET" = "macos-arm64" ] || [ "$TARGET" = "macos-x64" ] || [ "$TARGET" = "x86_64-apple-darwin" ]; then
    otool_out="$(otool -L "$OUT")"
    if printf '%s\n' "$otool_out" | grep -qi libsodium; then
      echo "error: $OUT dynamically links libsodium; static libsodium.a is required" >&2
      exit 1
    fi
    if [ "$TARGET" = "macos-x64" ] || [ "$TARGET" = "x86_64-apple-darwin" ]; then
      lipo_out="$(lipo -info "$OUT")"
      printf '%s\n' "$lipo_out" | grep -q 'x86_64' || { echo "error: expected x86_64 Mach-O in $OUT" >&2; exit 1; }
    fi
  fi
elif [ "$(uname -s)" = "Linux" ] && [ "$EMIT" = "cdylib" ]; then
  if [ -z "$TARGET" ] || [[ "$TARGET" == *linux* ]]; then
    if command -v ldd >/dev/null 2>&1; then
      ldd_out="$(ldd "$OUT" 2>&1 || true)"
      if printf '%s\n' "$ldd_out" | grep -qi libsodium; then
        echo "error: $OUT dynamically links libsodium (ldd output follows); static libsodium.a is required:" >&2
        printf '%s\n' "$ldd_out" >&2
        exit 1
      fi
    fi
    for elf_tool in readelf llvm-readelf; do
      if command -v "$elf_tool" >/dev/null 2>&1; then
        elf_dyn="$("$elf_tool" -d "$OUT" 2>/dev/null || true)"
        if printf '%s\n' "$elf_dyn" | grep -qi libsodium; then
          echo "error: $OUT has DT_NEEDED libsodium; static libsodium.a is required" >&2
          exit 1
        fi
        break
      fi
    done
    echo "ok: verified static libsodium (zero dynamic libsodium dependency) in $OUT"
  fi
fi

# Verify zero VPN/TUN symbol leakage into embedded SDK artifact (TN09)
if command -v nm >/dev/null 2>&1; then
  if nm "$OUT" 2>/dev/null | grep -iE 'td_tun_|PacketTunnel|VpnService|NEPacketTunnel' >/dev/null 2>&1; then
    echo "error: forbidden VPN/TUN symbol detected in embedded SDK artifact $OUT" >&2
    exit 1
  fi
  echo "ok: verified zero VPN/TUN symbols in $OUT"
fi

# Emit capability manifest JSON alongside artifact
if command -v sha256sum >/dev/null 2>&1; then
  SHA="$(sha256sum "$OUT" | awk '{print $1}')"
else
  SHA="$(shasum -a 256 "$OUT" | awk '{print $1}')"
fi
MANIFEST_PATH="${MANIFEST_OUT:-$ROOT_DIR/build/tandem-sdk-manifest.json}"
mkdir -p "$(dirname -- "$MANIFEST_PATH")"
cat > "$MANIFEST_PATH" <<EOF
{
  "contract": "tandem.network/1",
  "version": "0.9.7",
  "abiMajor": 1,
  "abiMinor": 1,
  "rtPrefix": "${RT_PREFIX}",
  "capabilitiesMask": "0x1ff",
  "capabilities": ["account", "services", "stream", "observe", "media", "offlineDirect", "adaptiveRouting", "relaySet", "relayChain"],
  "vpnIsolated": true,
  "artifact": "$(basename "$OUT")",
  "sha256": "${SHA}"
}
EOF

echo "ok: artifact ready at $OUT (sha256=${SHA})"
