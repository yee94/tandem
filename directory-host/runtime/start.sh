#!/bin/sh
set -eu

if [ "$(id -u)" -eq 0 ]; then
    echo "directory-host: refusing to run as root (uid=0)" >&2
    exit 1
fi

data_dir="${TANDEM_DATA_DIR:-/data}"
public_dir="${TANDEM_PUBLIC_DIR:-/public}"

if [ ! -d "$data_dir" ] || [ ! -w "$data_dir" ]; then
    echo "directory-host: persistent data directory not writable: $data_dir" >&2
    exit 1
fi
if [ ! -d "$public_dir" ] || [ ! -w "$public_dir" ]; then
    echo "directory-host: public profile directory not writable: $public_dir" >&2
    exit 1
fi

# Restrict state directory permissions to owner-only (0700)
chmod 0700 "$data_dir" 2>/dev/null || true

lock_file="$data_dir/.directory.lock"

# Kernel-level non-blocking exclusive lock prevents concurrent instances sharing /data
exec flock -n -E 75 "$lock_file" bun /app/entrypoint.ts
