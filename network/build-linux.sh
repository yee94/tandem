#!/bin/sh
set -eu
out=${1:?output directory}
src=$(dirname "$0")
${CC:-cc} -O2 -Wall -Wextra -Werror -shared -fPIC -Wl,-z,relro,-z,now,-soname,libnss_tandem.so.2 "$src/nss.c" -o "$out/libnss_tandem.so.2"
install -m 755 "$src/setup-linux.sh" "$out/network-setup.sh"
