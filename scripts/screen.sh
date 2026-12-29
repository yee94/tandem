#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
clang -O2 -fobjc-arc -fmodules -Wno-c23-extensions -c cli/native/screen.m -o build/screen.o
libtool -static -o cli/native/libscreen.a build/screen.o
