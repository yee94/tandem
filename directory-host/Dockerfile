FROM oven/bun:1.5.0-slim

ARG SDK_ARCHIVE=Tandem-SDK-linux-arm64.tar.gz

# Unpack and verify the exact official Tandem-SDK-linux-* tarball layout
COPY directory-host/${SDK_ARCHIVE} /tmp/tandem-sdk.tar.gz
RUN set -eu; \
    case "$SDK_ARCHIVE" in \
      Tandem-SDK-linux-x86_64.tar.gz) sha=7feda5934863b8c6445e000bcb41308343abd6fec98cdf8bc2336a662c904ec4 ;; \
      Tandem-SDK-linux-arm64.tar.gz) sha=7d803a69024aeaae748bc18a44f958098e9c6520636ff50611166a7af1f02359 ;; \
      *) exit 1 ;; \
    esac; \
    echo "$sha  /tmp/tandem-sdk.tar.gz" | sha256sum -c -; \
    install -d -m 0700 -o 1000 -g 1000 /data; \
    install -d -m 0755 -o 1000 -g 1000 /public; \
    mkdir -p /opt/tandem-sdk /app; \
    tar -xzf /tmp/tandem-sdk.tar.gz -C /tmp; \
    rm -f /tmp/tandem-sdk.tar.gz; \
    top_dir=$(find /tmp -mindepth 1 -maxdepth 1 -type d -name 'Tandem-SDK-linux-*' | head -n 1); \
    test -n "$top_dir"; \
    (cd "$top_dir" && sha256sum -c SHA256SUMS.txt >/dev/null); \
    test -s "$top_dir/build/libtandem_sdk.so"; \
    test -s "$top_dir/sdk/server.ts"; \
    if ldd "$top_dir/build/libtandem_sdk.so" | grep -qiE 'libsodium|not found'; then \
      echo "FATAL: libtandem_sdk.so must statically embed libsodium and have no missing deps" >&2; \
      ldd "$top_dir/build/libtandem_sdk.so" >&2; \
      exit 1; \
    fi; \
    cp -a "$top_dir"/. /opt/tandem-sdk/; \
    rm -rf "$top_dir"; \
    chmod -R a+rX /opt/tandem-sdk

# Use the repository's registration policy with the verified 0.6.0 native runtime.
COPY sdk/server.ts /opt/tandem-sdk/sdk/server.ts
COPY directory-host/runtime/entrypoint.ts /app/entrypoint.ts
COPY directory-host/runtime/start.sh /app/start.sh
RUN chmod 0555 /app/start.sh && chmod 0444 /app/entrypoint.ts

ENV TANDEM_SDK_ROOT=/opt/tandem-sdk \
    TANDEM_SDK_LIB_PATH=/opt/tandem-sdk/build/libtandem_sdk.so \
    TANDEM_DATA_DIR=/data \
    TANDEM_PUBLIC_DIR=/public \
    TANDEM_INTERNAL_HOST=0.0.0.0 \
    TANDEM_INTERNAL_PORT=8780

USER 1000:1000
WORKDIR /app

EXPOSE 8780
ENTRYPOINT ["/app/start.sh"]
