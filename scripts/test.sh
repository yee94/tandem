#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"
sh scripts/build.sh
set -- cli i18n routes web transport
if [ "$(uname -s)" = Darwin ]; then set -- "$@" desktop updater; fi
blood check "$@"
blood lint "$@"
blood test --release "$@"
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
    bin=build/Tandem.app/Contents/MacOS
    updater=build/Tandem.app/Contents/Helpers/Updater.app/Contents/MacOS/updater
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
