#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="${TANDEM_C_OUT:-$ROOT/build/bindings/c}"
mkdir -p "$OUT_DIR"

OS="$(uname -s)"
case "$OS" in
  Darwin) RPATH_FLAG="-Wl,-rpath,$ROOT/build" ;;
  Linux)  RPATH_FLAG="-Wl,-rpath,$ROOT/build" ;;
  *) echo "unsupported OS: $OS" >&2; exit 1 ;;
esac

CC="${CC:-clang}"
CFLAGS=(-std=c11 -Wall -Wextra -Werror -O2 -I"$ROOT/embedded" -pthread)

"$CC" "${CFLAGS[@]}" "$ROOT/bindings/c/tandem_test.c" -L"$ROOT/build" -ltandem_sdk "$RPATH_FLAG" -o "$OUT_DIR/tandem_test"
"$CC" "${CFLAGS[@]}" "$ROOT/bindings/c/coexist_test.c" -L"$ROOT/build" -ltandem_sdk "$RPATH_FLAG" -o "$OUT_DIR/coexist_test"

"$OUT_DIR/tandem_test"
"$OUT_DIR/coexist_test" "${FOLIO_LIB_PATH:-}"
