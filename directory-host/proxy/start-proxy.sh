#!/bin/sh
set -eu

if [ "$(id -u)" -eq 0 ]; then
    echo "directory-proxy: refusing to run as root (uid=0)" >&2
    exit 1
fi

for required in /certs/tls.crt /certs/tls.key /etc/tandem/nginx.conf.template; do
    if [ ! -r "$required" ]; then
        echo "directory-proxy: missing or unreadable required file: $required" >&2
        exit 1
    fi
done

export TANDEM_UPSTREAM_HOST="${TANDEM_UPSTREAM_HOST:-directory}"
export TANDEM_UPSTREAM_PORT="${TANDEM_UPSTREAM_PORT:-8780}"
export TANDEM_TRUSTED_PROXY_CIDR="${TANDEM_TRUSTED_PROXY_CIDR:-127.0.0.1/32}"
export TANDEM_REAL_IP_HEADER="${TANDEM_REAL_IP_HEADER:-X-Forwarded-For}"
export TANDEM_API_RATE_LIMIT="${TANDEM_API_RATE_LIMIT:-20r/s}"
export TANDEM_API_BURST="${TANDEM_API_BURST:-40}"
export TANDEM_WS_RATE_LIMIT="${TANDEM_WS_RATE_LIMIT:-10r/s}"
export TANDEM_WS_BURST="${TANDEM_WS_BURST:-20}"
export TANDEM_CONN_PER_IP="${TANDEM_CONN_PER_IP:-32}"
export TANDEM_MAX_BODY_SIZE="${TANDEM_MAX_BODY_SIZE:-1m}"

mkdir -p /tmp/nginx-client-body /tmp/nginx-proxy /tmp/nginx-fastcgi /tmp/nginx-uwsgi /tmp/nginx-scgi

envsubst '
  ${TANDEM_UPSTREAM_HOST}
  ${TANDEM_UPSTREAM_PORT}
  ${TANDEM_TRUSTED_PROXY_CIDR}
  ${TANDEM_REAL_IP_HEADER}
  ${TANDEM_API_RATE_LIMIT}
  ${TANDEM_API_BURST}
  ${TANDEM_WS_RATE_LIMIT}
  ${TANDEM_WS_BURST}
  ${TANDEM_CONN_PER_IP}
  ${TANDEM_MAX_BODY_SIZE}
' < /etc/tandem/nginx.conf.template > /tmp/nginx.conf

nginx -t -c /tmp/nginx.conf
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
