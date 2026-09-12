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
env_file_value() {
  local key=$1
  local value=""
  if [ -n "$ENV_FILE" ]; then
    value=$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-)
    value=${value#\"}; value=${value%\"}
    value=${value#\'}; value=${value%\'}
  fi
  printf '%s' "$value"
}
TOKEN=${WORKER_PROXY_TOKEN:-}
if [ -z "$TOKEN" ] && [ -n "$ENV_FILE" ]; then
  # EnvironmentFile syntax is not shell syntax: password hashes may contain
  # literal `$` characters. Read only the token instead of sourcing secrets.
  TOKEN=$(grep -E '^WORKER_PROXY_TOKEN=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-)
  TOKEN=${TOKEN#\"}; TOKEN=${TOKEN%\"}
  TOKEN=${TOKEN#\'}; TOKEN=${TOKEN%\'}
fi
AUTH_DISABLED=${OPERATOR_AUTH_DISABLED:-}
if [ -z "$AUTH_DISABLED" ] && [ -n "$ENV_FILE" ]; then
  AUTH_DISABLED=$(grep -E '^OPERATOR_AUTH_DISABLED=' "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-)
  AUTH_DISABLED=${AUTH_DISABLED#\"}; AUTH_DISABLED=${AUTH_DISABLED%\"}
  AUTH_DISABLED=${AUTH_DISABLED#\'}; AUTH_DISABLED=${AUTH_DISABLED%\'}
fi
UPLOAD_ALLOWED_ORIGINS=${HARD_AD_UPLOAD_ALLOWED_ORIGINS:-}
if [ -z "$UPLOAD_ALLOWED_ORIGINS" ]; then
  UPLOAD_ALLOWED_ORIGINS=$(env_file_value HARD_AD_UPLOAD_ALLOWED_ORIGINS)
fi
UPLOAD_ORIGIN=${UPLOAD_ALLOWED_ORIGINS%%,*}
UPLOAD_ORIGIN=$(printf '%s' "$UPLOAD_ORIGIN" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')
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

if [ -n "$UPLOAD_ORIGIN" ]; then
  upload_preflight_code=$(request_code OPTIONS "$ORIGIN/api/direct-upload/hard-ad" \
    -H "Origin: $UPLOAD_ORIGIN" \
    -H 'Access-Control-Request-Method: PUT' \
    -H 'Access-Control-Request-Headers: authorization,content-type')
  expect_code "hard-ad direct upload preflight" 204 "$upload_preflight_code"
  if grep -Fqi "Access-Control-Allow-Origin: $UPLOAD_ORIGIN" "$TMP_HEADERS"; then
    ok "hard-ad direct upload reflects only configured origin"
  else
    bad "hard-ad direct upload omitted configured CORS origin"
  fi

  expect_code "hard-ad direct upload rejects unconfigured origin" 403 \
    "$(request_code OPTIONS "$ORIGIN/api/direct-upload/hard-ad" \
      -H 'Origin: https://attacker.invalid' \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type')"
  if grep -qi '^Access-Control-Allow-Origin:' "$TMP_HEADERS"; then
    bad "hard-ad direct upload exposed CORS headers to unconfigured origin"
  else
    ok "hard-ad direct upload withholds CORS from unconfigured origin"
  fi

  expect_code "hard-ad direct PUT requires a signed bearer ticket" 401 \
    "$(request_code PUT "$ORIGIN/api/direct-upload/hard-ad" \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Content-Type: video/mp4' \
      -H 'X-ParkourForge-Worker-Proxy-Token: forged-browser-token' \
      --data-binary 'x')"
  expect_code "hard-ad direct endpoint rejects non-PUT methods" 405 \
    "$(request_code GET "$ORIGIN/api/direct-upload/hard-ad" -H "Origin: $UPLOAD_ORIGIN")"
  expect_code "source direct upload preflight" 204 \
    "$(request_code OPTIONS "$ORIGIN/api/direct-upload/source" \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type')"
  expect_code "source direct PUT requires a signed bearer ticket" 401 \
    "$(request_code PUT "$ORIGIN/api/direct-upload/source" \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Content-Type: video/mp4' \
      --data-binary 'x')"
  expect_code "source direct endpoint rejects non-PUT methods" 405 \
    "$(request_code GET "$ORIGIN/api/direct-upload/source" -H "Origin: $UPLOAD_ORIGIN")"
else
  bad "HARD_AD_UPLOAD_ALLOWED_ORIGINS unavailable; direct-upload CORS was not verified"
fi

library_code=$(request_code GET "$ORIGIN/api/library/file/artifact/security-probe?expires=0&sig=invalid")
if grep -qi '^X-ParkourForge-Route: web' "$TMP_HEADERS" && [ "$library_code" != "404" ]; then
  ok "signed Library namespace reaches Next.js (invalid signature -> $library_code)"
else
  bad "signed Library namespace was blocked or did not reach Next.js (HTTP $library_code)"
fi

no_token_code=$(request_code GET "$ORIGIN/api/worker/health")
if [ "$AUTH_DISABLED" = "1" ]; then
  expect_code "worker health without login (explicit open access)" 200 "$no_token_code"
else
  case "$no_token_code" in
    401|403|503) ok "worker proxy rejects unauthenticated request -> $no_token_code" ;;
    *) bad "worker proxy without token -> $no_token_code (expected 401/403/503)" ;;
  esac
fi

# These file-bearing Worker URLs stay internal even while operator login is
# explicitly disabled. --path-as-is ensures curl does not hide normalization
# differences that may exist between nginx, Next.js, and the Python Worker.
expect_code "unsigned worker download" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/download")"
expect_code "encoded unsigned worker download" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/%64ownload" --path-as-is)"
expect_code "double-encoded unsigned worker download" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/%2564ownload" --path-as-is)"
expect_code "encoded unsigned worker download bundle" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/%64ownload-bundle?jobIds=security-probe" --path-as-is)"
expect_code "double-encoded unsigned worker download bundle" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/%2564ownload-bundle?jobIds=security-probe" --path-as-is)"
malformed_worker_code=$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/%ZZdownload" --path-as-is)
case "$malformed_worker_code" in
  400|403) ok "malformed encoded worker path fails closed -> $malformed_worker_code" ;;
  *) bad "malformed encoded worker path -> $malformed_worker_code (expected 400/403)" ;;
esac
expect_code "unsigned worker work artifact" 403 \
  "$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/artifacts/plan.json" --path-as-is)"

if [ -n "$TOKEN" ]; then
  expect_code "worker health with internal token" 200 "$(request_code GET "$ORIGIN/api/worker/health" -H "X-ParkourForge-Worker-Proxy-Token: $TOKEN")"
  expect_code "worker artifact route with internal token reaches Worker" 404 \
    "$(request_code GET "$ORIGIN/api/worker/jobs/security-probe/artifacts/plan.json" -H "X-ParkourForge-Worker-Proxy-Token: $TOKEN")"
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
