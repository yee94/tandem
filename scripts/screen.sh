#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
clang -O2 -mmacosx-version-min=15.0 -fobjc-arc -fmodules -Wno-c23-extensions -Werror=unguarded-availability -c cli/native/screen.m -o build/screen.o
libtool -static -o cli/native/libscreen.a build/screen.o
