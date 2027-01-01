#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
: "${OLD_ENTRY:?Set OLD_ENTRY to the previous SDK network.ts}"
: "${OLD_LIB:?Set OLD_LIB to the previous native library}"
: "${TANDEM_LINK_BIN:?Set TANDEM_LINK_BIN to the validated service link binary}"
export ROUNDS="${ROUNDS:-100}"
for order in 'baseline off observe adaptive' 'adaptive observe off baseline' 'observe baseline adaptive off'; do
  for mode in $order; do
    if [ "$mode" = baseline ]; then
      for path in direct native; do
        SDK_ENTRY="$OLD_ENTRY" TANDEM_SDK_LIB_PATH="$OLD_LIB" bun benchmarks/routing.ts baseline "$path"
      done
    else
      for path in direct native device chain; do
        bun benchmarks/routing.ts "$mode" "$path"
      done
    fi
  done
done
for peer in A B; do
  OLD_PEER="$peer" bun benchmarks/routing.ts observe native
done
OLD_DIRECTORY=1 bun benchmarks/routing.ts observe native
