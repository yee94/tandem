FROM debian:trixie-slim AS toolchain
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates clang curl libsodium-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY workspace.blood .
RUN set -eu; \
    version=$(awk -F'"' '/toolchain:/ {print $2}' workspace.blood); \
    test "$version" = 0.0.28; \
    case "$(dpkg --print-architecture)" in \
        amd64) arch=x86_64; sha=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;; \
        arm64) arch=arm64; sha=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;; \
        *) exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-linux-$arch.tar.gz" -o /tmp/blood.tar.gz; \
    echo "$sha  /tmp/blood.tar.gz" | sha256sum -c -; \
    mkdir /opt/blood; tar -xzf /tmp/blood.tar.gz -C /opt/blood; rm /tmp/blood.tar.gz
FROM toolchain AS build
RUN sed -i 's/^    members:.*/    members: ["cli", "i18n", "routes", "transport", "lab\/record"]/' workspace.blood
COPY transport/ transport/
COPY lab/record/ lab/record/
COPY i18n/ i18n/
COPY cli/ cli/
COPY routes/ routes/
RUN mkdir /out && /opt/blood/blood build tandem.app.main -o /out/tandem \
    && /opt/blood/blood build tandem.cgi.main -o /out/authority.cgi

FROM toolchain AS web-build
COPY i18n/ i18n/
COPY web/*.blood web/
RUN mkdir /out && sed -i 's/^    members:.*/    members: ["i18n", "web"]/' workspace.blood \
    && /opt/blood/blood test --release web \
    && /opt/blood/blood build tandem_web.main -o /out/admin.cgi

FROM debian:trixie-slim AS runtime
LABEL org.opencontainers.image.source="https://github.com/yee94/tandem"
RUN apt-get update && apt-get install -y --no-install-recommends apache2-bin curl libsodium23 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o www-data -g www-data -m 0700 /data
COPY --from=build /out/tandem /usr/local/bin/tandem
COPY THIRD_PARTY_NOTICES.txt /opt/tandem/
ENV TANDEM_SERVER_DIR=/data
VOLUME ["/data"]
USER www-data
EXPOSE 8080

FROM runtime AS web
LABEL org.opencontainers.image.description="Temporary Tandem Relay administration"
COPY --from=web-build /out/admin.cgi /opt/tandem/admin.cgi
COPY web/httpd.conf web/start.sh /opt/tandem/
COPY web/public/ /opt/tandem/public/
COPY assets/svg/tandem.svg assets/svg/pair.svg assets/svg/key-round.svg assets/svg/user-round-check.svg assets/svg/LICENSE /opt/tandem/public/
HEALTHCHECK --interval=15s --timeout=4s --start-period=4s CMD curl -qfsS --max-time 3 http://127.0.0.1:8080/ >/dev/null || exit 1
CMD ["/bin/sh", "/opt/tandem/start.sh"]

FROM runtime AS relay
LABEL org.opencontainers.image.description="Tandem account and device directory"
COPY --from=build /out/authority.cgi /opt/tandem/authority.cgi
COPY relay/httpd.conf /opt/tandem/httpd.conf
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD test "$(curl -qs --max-time 3 -o /dev/null -w '%{http_code}' -d probe http://127.0.0.1:8080/account)" = 403 || exit 1
CMD ["/bin/sh", "-ec", "umask 077; tandem server init >/dev/null; exec /usr/sbin/apache2 -f /opt/tandem/httpd.conf -DFOREGROUND"]
