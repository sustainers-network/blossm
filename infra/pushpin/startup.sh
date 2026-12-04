#!/bin/bash
# Runs at every boot of the Pushpin VM, as its startup script. It starts
# Pushpin and, in front of it, Caddy for TLS. See docs/UPDATES.md.
set -euo pipefail

# The 1.42.0 build of 2026-11-13. The earlier build under the same version
# has no certificate authorities, so it can't reach any origin over TLS.
PUSHPIN=fanout/pushpin@sha256:64050cddf0e3e982e02fc64d1faecc1a19f9bcd76a4339500cb71aa5cb4dac5b
CADDY=caddy@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d # 2.10.2-alpine

meta() {
  curl -sf -H "Metadata-Flavor: Google" \
    "http://metadata.google.internal/computeMetadata/v1/instance/$1"
}
# The public name clients connect to, and the updates fact gateway behind it.
HOST=$(meta attributes/updates-host)
GATEWAY=$(meta attributes/updates-gateway-host)
ADDRESS=$(meta network-interfaces/0/ip)

# Every request goes to the gateway. Cloud Run picks the service by the Host
# header, so the route sets it: without it the gateway is never reached.
mkdir -p /var/lib/pushpin
echo "* $GATEWAY:443,ssl,host=$GATEWAY" > /var/lib/pushpin/routes

docker network create updates 2> /dev/null || true
docker rm -f pushpin caddy 2> /dev/null || true

# The publish port has no authentication. It is bound to the private address
# only, and the network's firewall admits one subnet to it. Pushpin's client
# port is not published at all: only Caddy reaches it.
docker run -d --name pushpin --restart=always --network=updates \
  -p "$ADDRESS:5561:5561" \
  -v /var/lib/pushpin/routes:/etc/pushpin/routes:ro \
  "$PUSHPIN"

# Caddy gets and renews the certificate for the name itself, and keeps it in
# the volume across restarts.
docker run -d --name caddy --restart=always --network=updates \
  -p 80:80 -p 443:443 \
  -v caddy-data:/data \
  "$CADDY" caddy reverse-proxy --from "$HOST" --to pushpin:7999
