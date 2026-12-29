#!/bin/sh
# Linux only. Run the fault injection inside a fresh, disconnected namespace.
set -eu
cd "$(dirname "$0")"
exec unshare --net sh -ec '
    ip link set lo up
    ip addr add 10.42.0.1/24 dev lo
    exec python3 migration.py "$1"
' sh "${1:?absolute directory containing tandem and authority.cgi}"
