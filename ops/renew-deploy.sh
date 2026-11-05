#!/bin/sh
set -eu
# Installed root-owned 0755; no application environment or model secrets.
test "${RENEWED_LINEAGE:-}" = /etc/fde-acme/live/fde-ip
/usr/bin/openssl x509 -in "$RENEWED_LINEAGE/fullchain.pem" -noout -checkip 8.134.221.142
/usr/bin/openssl x509 -in "$RENEWED_LINEAGE/fullchain.pem" -noout -checkend 172800
/usr/sbin/nginx -t
/bin/systemctl reload nginx
# Only the public certificate is readable by FDE. Never copy privkey.pem.
/usr/bin/install -m 0644 "$RENEWED_LINEAGE/fullchain.pem" /etc/fde/public-certificate.pem
