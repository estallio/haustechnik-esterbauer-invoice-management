#!/bin/sh
# Checks PUBLIC_ORIGIN and derives the values the Caddyfile needs:
#   SITE_ADDRESS   scheme + host for Caddy (https:// = automatic certificate)
#   SITE_WS        the same origin as WebSocket source for the Content-Security-Policy
set -eu

fail() {
  echo "web: $*" >&2
  exit 1
}

origin="${PUBLIC_ORIGIN:-}"
[ -n "$origin" ] || fail "PUBLIC_ORIGIN is not set (.env), e.g. https://app.example.com – for a local test http://localhost:8080"
echo "$origin" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]+)?$' ||
  fail "PUBLIC_ORIGIN must be scheme and host only, in lower case and without path or trailing slash, e.g. https://app.example.com (got: $origin)"

scheme="${origin%%://*}"
hostport="${origin#*://}"
host="${hostport%%:*}"
port="${hostport#"$host"}"
port="${port#:}"

if [ "$scheme" = http ]; then
  case "$host" in
    localhost | *.localhost | 127.0.0.1) ;;
    *) fail "plain HTTP is only allowed for localhost – use https://$host (got: $origin)" ;;
  esac
  SITE_WS="ws://$hostport"
  published="${PUBLISHED_HTTP_PORT:-80}"
  : "${port:=80}"
else
  SITE_WS="wss://$hostport"
  published="${PUBLISHED_HTTPS_PORT:-443}"
  : "${port:=443}"
fi
# Browsers send the port in the Origin header: a mismatch makes sign-in fail with 403 INVALID_ORIGIN.
[ "$port" = "$published" ] ||
  echo "web: warning: PUBLIC_ORIGIN uses port $port, but this server publishes $scheme on port $published" >&2

# Inside the container Caddy always listens on 80/443; the host port is only mapped.
export SITE_ADDRESS="$scheme://$host" SITE_WS
exec "$@"
