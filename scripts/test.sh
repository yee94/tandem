#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
sh scripts/build.sh
for component in cli lab desktop; do
    if [ "$component" = desktop ] && [ "$(uname -s)" != Darwin ]; then continue; fi
    (
        cd "$component"
        blood check
        blood lint
        blood test --release
    )
done
build/tandem demo
