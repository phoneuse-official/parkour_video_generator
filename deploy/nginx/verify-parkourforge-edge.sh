#!/usr/bin/env bash
set -euo pipefail

ORIGIN=""
SERVER_NAME=""
ENV_FILE=""
SIGNED_LIBRARY_URL=${SIGNED_LIBRARY_URL:-}
PASS=0
FAIL=0

usage() {
  echo "Usage: $0 --origin https://HOST [--server-name HOST] [--env-file /path/to/.env] [--signed-library-url URL]" >&2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --origin) ORIGIN=${2:-}; shift 2 ;;
    --server-name) SERVER_NAME=${2:-}; shift 2 ;;
    --env-file) ENV_FILE=${2:-}; shift 2 ;;
    --signed-library-url) SIGNED_LIBRARY_URL=${2:-}; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

[ -n "$ORIGIN" ] || { usage; exit 2; }
ORIGIN=${ORIGIN%/}
if [ -z "$SERVER_NAME" ]; then
  SERVER_NAME=$(printf '%s' "$ORIGIN" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')
fi
if [ -n "$ENV_FILE" ]; then
  [ -f "$ENV_FILE" ] || { echo "Missing env file: $ENV_FILE" >&2; exit 2; }
fi
TOKEN=${WORKER_PROXY_TOKEN:-}
if [ -z "$TOKEN" ] && [ -n "$ENV_FILE" ]; then
  # EnvironmentFile syntax is not shell syntax: password hashes may contain
  # literal `$` characters. Read only the token instead of sourcing secrets.
  TOKEN=$(grep -E '^WORKER_PROXY_TOKEN=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-)
  TOKEN=${TOKEN#\"}; TOKEN=${TOKEN%\"}
  TOKEN=${TOKEN#\'}; TOKEN=${TOKEN%\'}
fi
TMP_HEADERS=$(mktemp)
trap 'rm -f "$TMP_HEADERS"' EXIT

ok() { PASS=$((PASS + 1)); echo "PASS $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL $*" >&2; }

request_code() {
  local method=$1
  local url=$2
  shift 2
  : > "$TMP_HEADERS"
  curl -ksS --max-time 20 -X "$method" -D "$TMP_HEADERS" -o /dev/null -w '%{http_code}' "$@" "$url" 2>/dev/null || true
}

expect_code() {
  local label=$1
  local expected=$2
  local actual=$3
  if [ "$actual" = "$expected" ]; then ok "$label -> $actual"; else bad "$label -> $actual (expected $expected)"; fi
}

expect_code "healthz" 200 "$(request_code GET "$ORIGIN/healthz")"
request_code GET "$ORIGIN/login" >/dev/null
for header in content-security-policy x-frame-options x-content-type-options referrer-policy; do
  if grep -qi "^${header}:" "$TMP_HEADERS"; then ok "security header $header present"; else bad "security header $header missing"; fi
done

unknown_code=$(request_code GET "$ORIGIN/healthz" -H 'Host: attacker.invalid')
case "$unknown_code" in
  000) ok "unknown Host is dropped (444/empty reply)" ;;
  *) bad "unknown Host returned HTTP $unknown_code instead of being dropped" ;;
esac

expect_code "direct POST /api/jobs" 404 "$(request_code POST "$ORIGIN/api/jobs" -H 'Content-Type: application/json' --data '{}')"
expect_code "direct /fix" 404 "$(request_code GET "$ORIGIN/fix?job=security-probe")"
expect_code "unsigned /generated/renders" 404 "$(request_code GET "$ORIGIN/generated/renders/security-probe.mp4" -H 'Range: bytes=0-0')"
expect_code "private /generated/history" 404 "$(request_code GET "$ORIGIN/generated/history/remix-artifacts/security-probe.mp4" -H 'Range: bytes=0-0')"

library_code=$(request_code GET "$ORIGIN/api/library/file/artifact/security-probe?expires=0&sig=invalid")
if grep -qi '^X-ParkourForge-Route: web' "$TMP_HEADERS" && [ "$library_code" != "404" ]; then
  ok "signed Library namespace reaches Next.js (invalid signature -> $library_code)"
else
  bad "signed Library namespace was blocked or did not reach Next.js (HTTP $library_code)"
fi

no_token_code=$(request_code GET "$ORIGIN/api/worker/health")
case "$no_token_code" in
  401|403|503) ok "worker proxy rejects unauthenticated request -> $no_token_code" ;;
  *) bad "worker proxy without token -> $no_token_code (expected 401/403/503)" ;;
esac

if [ -n "$TOKEN" ]; then
  expect_code "worker health with internal token" 200 "$(request_code GET "$ORIGIN/api/worker/health" -H "X-ParkourForge-Worker-Proxy-Token: $TOKEN")"
  expect_code "direct /api/jobs remains closed with token" 404 "$(request_code POST "$ORIGIN/api/jobs" -H "X-ParkourForge-Worker-Proxy-Token: $TOKEN" -H 'Content-Type: application/json' --data '{}')"
else
  echo "WARN WORKER_PROXY_TOKEN unavailable; skipped authenticated internal-hop probe." >&2
fi

if [ -n "$SIGNED_LIBRARY_URL" ]; then
  signed_code=$(request_code GET "$SIGNED_LIBRARY_URL" -H 'Range: bytes=0-0')
  case "$signed_code" in
    200|206) ok "real signed Library download -> $signed_code" ;;
    *) bad "real signed Library download -> $signed_code (expected 200/206)" ;;
  esac
else
  echo "WARN no --signed-library-url supplied; namespace routing was checked, but not a real signature." >&2
fi

echo "$PASS passed, $FAIL failed for $SERVER_NAME"
[ "$FAIL" -eq 0 ]
