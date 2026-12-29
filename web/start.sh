#!/bin/sh
set -eu
umask 077
if [ ! -s /data/identity ] || [ ! -f /data/accounts ]; then
    echo 'Start Relay first and mount its existing data volume at /data.' >&2
    exit 1
fi
tandem server list >/dev/null
head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n' > /tmp/tandem-key
test "$(wc -c < /tmp/tandem-key)" -eq 32
echo 'Tandem Web will stop in 30 minutes. Get the access code with docker compose exec tandem-web cat /tmp/tandem-key'
exec timeout --foreground --kill-after=5s 30m /usr/sbin/apache2 -f /opt/tandem/httpd.conf -DFOREGROUND
