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
if [ "$(uname -s)" = Darwin ]; then
    bin=build/Tandem.app/Contents/MacOS
    test ! -e "$bin/tandem-lab"
    test ! -e "$bin/tandem-relay"
    help=$("$bin/tandem" help)
    if echo "$help" | grep -Eq 'demo|bench-account'; then exit 1; fi
    for command in demo bench-account; do
        if "$bin/tandem" "$command" 2>&1 | grep -q '未知命令'; then continue; fi
        exit 1
    done
fi
