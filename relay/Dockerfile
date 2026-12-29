FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates clang curl libsodium-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY workspace.blood .
RUN set -eu; \
    version=$(awk -F'"' '/toolchain:/ {print $2}' workspace.blood); \
    test "$version" = 0.0.26; \
    case "$(dpkg --print-architecture)" in \
        amd64) arch=x86_64; sha=48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6 ;; \
        arm64) arch=arm64; sha=5dfb7513c951b806aa32caf6c2bfedefd07e509571634624f5f27062ad219870 ;; \
        *) exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-linux-$arch.tar.gz" -o /tmp/blood.tar.gz; \
    echo "$sha  /tmp/blood.tar.gz" | sha256sum -c -; \
    mkdir /opt/blood; tar -xzf /tmp/blood.tar.gz -C /opt/blood; rm /tmp/blood.tar.gz
RUN sed -i 's/^    members:.*/    members: ["cli", "routes"]/' workspace.blood
COPY cli/ cli/
COPY routes/ routes/
RUN mkdir /out && /opt/blood/blood build tandem.app.main -o /out/tandem \
    && /opt/blood/blood build tandem.cgi.main -o /out/authority.cgi

FROM debian:trixie-slim
LABEL org.opencontainers.image.source="https://github.com/yee94/tandem" \
      org.opencontainers.image.description="Tandem account and pairing invitation relay"
RUN apt-get update && apt-get install -y --no-install-recommends apache2-bin curl libsodium23 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o www-data -g www-data -m 0700 /data
COPY --from=build /out/tandem /usr/local/bin/tandem
COPY --from=build /out/authority.cgi /opt/tandem/authority.cgi
COPY relay/httpd.conf /opt/tandem/httpd.conf
COPY THIRD_PARTY_NOTICES.txt /opt/tandem/
ENV TANDEM_SERVER_DIR=/data
VOLUME ["/data"]
USER www-data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD test "$(curl -qs --max-time 3 -o /dev/null -w '%{http_code}' -d probe http://127.0.0.1:8080/account)" = 403 || exit 1
CMD ["/bin/sh", "-ec", "umask 077; tandem server init >/dev/null; exec /usr/sbin/apache2 -f /opt/tandem/httpd.conf -DFOREGROUND"]
