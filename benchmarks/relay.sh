#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
test -x build/tandem-relay || { echo 'Run sh scripts/build.sh first' >&2; exit 1; }
bench=build/relay-bench
case $(uname -s) in
    Darwin) set -- -I/opt/homebrew/include lab/bench/native/libsodium.a ;;
    Linux) set -- -lsodium ;;
    *) exit 2 ;;
esac
cc -O3 -Wall -Wextra -Werror -pthread benchmarks/relay.c "$@" -o "$bench"
for mode in serial pipeline; do
    for size in 1 65479 65480 65481 65536 262144 299960; do
        "$bench" "$mode" test "$size" >/dev/null
    done
done
for rate in 20 peak peak peak; do
    "$bench" serial "$rate" 65536
    "$bench" serial "$rate"
    "$bench" pipeline "$rate"
done
