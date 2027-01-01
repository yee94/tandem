#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
sh scripts/build.sh
set -- cli embedded i18n routes web transport tandem_mobile_core
if [ "$(uname -s)" = Darwin ]; then set -- "$@" desktop updater; fi
blood check "$@"
blood lint "$@"
blood test --release "$@"
bash sdk/build.sh
export TANDEM_SDK_LIB_PATH="$PWD/build/libtandem_sdk.so"
if [ "$(uname -s)" = Darwin ]; then export TANDEM_SDK_LIB_PATH="$PWD/build/libtandem_sdk.dylib"; fi
export TANDEM_LINK_BIN="$PWD/build/tandem"
bun test --reporter=junit --reporter-outfile=build/tr-tests.xml ./sdk/adaptive-routing.test.ts ./sdk/network.test.ts ./sdk/lan-multipath.test.ts ./sdk/security.test.ts
python3 scripts/check-routing-tests.py build/tr-tests.xml
bun benchmarks/temporal.ts >build/tr-seeds.jsonl
bun benchmarks/operators.ts pool
bun benchmarks/operators.ts chain
python3 relay/access.py
(
    cd lab
    blood check
    blood lint
    blood test --release
)
build/tandem demo
if [ "$(uname -s)" = Darwin ]; then
    sh scripts/test-controls.sh
    sh scripts/test-window-switch.sh
    clang -fobjc-arc -framework Foundation -framework SystemConfiguration -framework CFNetwork scripts/proxy-test.m -o build/proxy-test
    build/proxy-test
    contents=build/Tandem.app/Contents
    minimum=$(plutil -extract LSMinimumSystemVersion raw "$contents/Info.plist")
    test "$minimum" = 15.0
    bin=$contents/MacOS
    updater=$contents/Helpers/Updater.app/Contents/MacOS/updater
    for executable in "$bin/tandem" "$bin/tandem-ui" "$bin/tandem-network" "$updater" \
        "$contents/Frameworks/TandemControls.framework/TandemControls"; do
        if [ "$(xcrun vtool -show-build "$executable" | awk '$1 == "minos" {print $2}')" != "$minimum" ]; then
            echo "$executable: expected macOS deployment target $minimum" >&2
            exit 1
        fi
    done
    test -x "$updater"
    if "$updater" verify; then echo 'Updater accepted an ad hoc signature' >&2; exit 1; fi
    test ! -e "$bin/tandem-lab"
    test ! -e "$bin/tandem-relay"
    help=$("$bin/tandem" help)
    if echo "$help" | grep -Eq 'demo|bench-account'; then exit 1; fi
    for command in demo bench-account; do
        if out=$(TANDEM_LANG=en "$bin/tandem" "$command" 2>&1); then exit 1; fi
        echo "$out" | grep -q 'Unknown command'
        if out=$(TANDEM_LANG=zh "$bin/tandem" "$command" 2>&1); then exit 1; fi
        echo "$out" | grep -q '未知命令'
    done
fi
