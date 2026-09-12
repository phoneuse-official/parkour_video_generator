#!/usr/bin/env bash
# ParkourForge VPS smoke test — run ON the VPS after every deploy/reboot:
#   bash /opt/parkourforge-current/scripts/vps-smoke.sh
# Catches the "migration half-done" failure class machine-side: dead units,
# firewall regressions, Mac-path leftovers, missing pools/fonts/binaries,
# stale Next builds, and broken proxy/nginx seams. Exit 0 = all green.
set -u

if [ -n "${PARKOURFORGE_ROOT:-}" ]; then
  ROOT="$PARKOURFORGE_ROOT"
elif [ -L /opt/parkourforge-current ]; then
  ROOT=/opt/parkourforge-current
else
  ROOT=/opt/parkourforge
fi
ENV_FILE="${PARKOURFORGE_ENV:-/opt/parkourforge/.env.local}"
SMOKE_PHASE="${PARKOURFORGE_SMOKE_PHASE:-full}"
DEPLOY_SMOKE="${PARKOURFORGE_DEPLOY_SMOKE:-0}"
PRODUCTION_ORIGIN="${PARKOURFORGE_PRODUCTION_ORIGIN:-https://parkour-video-generator.vercel.app}"
case "$SMOKE_PHASE" in activation|full) ;; *) echo "Invalid PARKOURFORGE_SMOKE_PHASE=$SMOKE_PHASE" >&2; exit 2 ;; esac
if [ -d "$ROOT/.runtime/node-bin" ]; then
  PATH="$ROOT/.runtime/node-bin:$PATH"
fi
PYTHON="$ROOT/.runtime/python/bin/python"
[ -x "$PYTHON" ] || PYTHON=/opt/pf-venv/bin/python
FAIL=0
PASS_N=0
WARN_N=0
upload_allowed_origins=""
upload_ticket_secret=""

ok()   { PASS_N=$((PASS_N + 1)); printf 'PASS  %s\n' "$1"; }
bad()  { FAIL=1; printf 'FAIL  %s\n' "$1"; }
warn() { WARN_N=$((WARN_N + 1)); printf 'WARN  %s\n' "$1"; }

env_val() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2-; }
process_env_val() {
  unit="$1"; key="$2"
  pid=$(systemctl show "$unit" -p MainPID --value 2>/dev/null)
  [ -n "$pid" ] && [ "$pid" != "0" ] && [ -r "/proc/$pid/environ" ] || return 0
  tr '\0' '\n' < "/proc/$pid/environ" \
    | awk -F= -v k="$key" '$1==k {print substr($0, length(k)+2)}' \
    | tail -1
}
session_json_is_open_access() {
  printf '%s' "$1" | "$PYTHON" -c '
import json
import sys

payload = json.load(sys.stdin)
operator = payload.get("operator")
valid = (
    payload.get("ok") is True
    and payload.get("configured") is True
    and payload.get("authenticationRequired") is False
    and isinstance(operator, dict)
    and operator.get("email") == "open-access@parkourforge.local"
    and operator.get("name") == "Open Access"
    and operator.get("expiresAt") is None
)
raise SystemExit(0 if valid else 1)
' >/dev/null 2>&1
}

# ── 1. systemd units ─────────────────────────────────────────────────────
# Required core units. NOTE: never `systemctl restart` a list containing a unit
# that doesn't exist — systemd fails the WHOLE transaction and silently skips the
# real restart (incident 2026-07-07: a worker code change never went live because
# the restart list named a non-existent -extra-1 unit).
for unit in parkourforge-web parkourforge-video-worker parkourforge-projectx; do
  if systemctl is-active --quiet "$unit"; then ok "unit $unit active"
  else bad "unit $unit NOT active"; fi
done
writer_units="parkourforge-production-worker parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer"
if [ "$SMOKE_PHASE" = "activation" ]; then
  for unit in $writer_units; do
    if systemctl is-active --quiet "$unit"; then bad "activation phase writer $unit unexpectedly active"
    else ok "activation phase writer $unit inactive"; fi
  done
  web_runtime_units="parkourforge-web"
else
  for unit in $writer_units; do
    if systemctl is-active --quiet "$unit"; then ok "unit $unit active"
    else bad "unit $unit NOT active"; fi
  done
  web_runtime_units="parkourforge-web parkourforge-production-worker"
fi
if [ "$DEPLOY_SMOKE" = "1" ]; then
  deploy_lock=/opt/parkourforge-deploy-lock
  if [ "$SMOKE_PHASE" = "activation" ]; then
    [ -f "$deploy_lock/write-gate" ] && ok "deploy write gate armed during activation smoke" \
      || bad "deploy write gate missing during activation smoke"
    [ -f "$deploy_lock/transaction-active" ] && ok "deploy transaction active during activation smoke" \
      || bad "deploy transaction marker missing during activation smoke"
  else
    [ ! -e "$deploy_lock/write-gate" ] \
      && [ ! -e "$deploy_lock/transaction-active" ] \
      && [ -f "$deploy_lock/activation-committed" ] \
      && ok "write gate committed before full smoke" \
      || bad "invalid deploy markers for full smoke"
  fi
  [ ! -e "$deploy_lock/recovery-required" ] && ok "no recovery marker during smoke" \
    || bad "recovery marker present during smoke"
fi
# Extra video-worker instances are OPTIONAL (scale-out). Only require the ones
# that actually exist to be active; absence is fine, not a failure.
for xunit in $(systemctl list-unit-files 'parkourforge-video-worker-extra-*.service' \
                --no-legend 2>/dev/null | awk '{print $1}'); do
  if systemctl is-active --quiet "$xunit"; then ok "extra worker $xunit active"
  else warn "extra worker $xunit present but not active"; fi
done

# Exclusive queue worker (flag-gated resident Node claimer). Deliberately NOT
# part of the parkourforge-video-worker-extra-* namespace: those checks assume
# python video-worker clones. This claimer is a writer, so during activation
# smoke it must be stopped like the other writers; during full smoke its
# expected state follows CODEX_EXCLUSIVE_WORKERS in the deploy env.
exclusive_unit=parkourforge-exclusive-worker
exclusive_workers=$(env_val CODEX_EXCLUSIVE_WORKERS)
if systemctl cat "$exclusive_unit.service" >/dev/null 2>&1; then
  if [ "$SMOKE_PHASE" = "activation" ]; then
    if systemctl is-active --quiet "$exclusive_unit"; then
      bad "activation phase writer $exclusive_unit unexpectedly active"
    else
      ok "activation phase writer $exclusive_unit inactive"
    fi
  elif [ -n "$exclusive_workers" ] && [ "$exclusive_workers" != "0" ]; then
    if systemctl is-active --quiet "$exclusive_unit"; then
      ok "unit $exclusive_unit active (CODEX_EXCLUSIVE_WORKERS=$exclusive_workers)"
      excl_gen_expected=$(env_val GENERATED_DIR)
      excl_gen_expected=${excl_gen_expected:-/data/parkourforge/generated}
      excl_gen_live=$(process_env_val "$exclusive_unit" GENERATED_DIR)
      [ "$excl_gen_live" = "$excl_gen_expected" ] \
        && ok "unit $exclusive_unit GENERATED_DIR=$excl_gen_expected" \
        || bad "unit $exclusive_unit GENERATED_DIR='$excl_gen_live' (expected $excl_gen_expected)"
      excl_path=$(process_env_val "$exclusive_unit" PATH)
      case "$excl_path" in
        "$ROOT/.runtime/python/bin:$ROOT/.runtime/node-bin:"*) ok "unit $exclusive_unit PATH pins release Python and Node" ;;
        *) bad "unit $exclusive_unit PATH is not release-pinned: $excl_path" ;;
      esac
    else
      bad "unit $exclusive_unit NOT active while CODEX_EXCLUSIVE_WORKERS=$exclusive_workers"
    fi
  else
    if systemctl is-active --quiet "$exclusive_unit"; then
      warn "unit $exclusive_unit active while CODEX_EXCLUSIVE_WORKERS is unset/0"
    else
      ok "unit $exclusive_unit installed and idle (CODEX_EXCLUSIVE_WORKERS off)"
    fi
  fi
elif [ -n "$exclusive_workers" ] && [ "$exclusive_workers" != "0" ]; then
  # Flag on but no unit file: queued exclusive jobs would strand unclaimed
  # while smoke reports green (partial rollback / manual unit removal).
  bad "exclusive queue worker unit NOT installed while CODEX_EXCLUSIVE_WORKERS=$exclusive_workers"
else
  ok "exclusive queue worker unit not installed (legacy batch path only)"
fi

if [ -x /opt/parkourforge-deploy-lock/vps-deploy-finalizer.sh ]; then
  ok "persistent deployment finalizer installed"
else
  bad "persistent deployment finalizer missing"
fi
finalizer_definition=$(systemctl cat pfdeploy-finalizer@verification.service 2>/dev/null || true)
if printf '%s\n' "$finalizer_definition" \
  | grep -Fq 'EnvironmentFile=/opt/parkourforge-deploy-lock/active/finalizer-%i.env' \
  && printf '%s\n' "$finalizer_definition" | grep -Fq 'Restart=on-failure'; then
  ok "independent deployment finalizer template loaded"
else
  bad "independent deployment finalizer template missing or stale"
fi

# web must survive render memory pressure — OOMPolicy=stop made systemd-oomd
# kill it whenever a remotion render spiked memory, failing every batch with
# ECONNREFUSED (incident 2026-07-07). It must be 'continue'.
web_oom=$(systemctl show parkourforge-web -p OOMPolicy --value 2>/dev/null)
[ "$web_oom" = "continue" ] && ok "web OOMPolicy=continue (oomd won't kill it)" \
  || bad "web OOMPolicy=$web_oom — set 'continue' or renders' memory pressure kills web"

# orphaned render processes from killed batches pile up CPU (tsx children +
# ffmpeg survive a pnpm kill). No render batch running => none should linger.
# A TRUE orphan is a render proc reparented to init (ppid=1) because its batch
# died — NOT a live render. The production-worker legitimately drives many chrome
# procs via the web while draining its queue; those have a live parent (next-server)
# and must not be flagged. So count only ppid==1 remotion/chrome procs.
orphans=0
for pid in $(pgrep -f '[r]emotion|[c]hrome-headless' 2>/dev/null); do
  [ "$(cut -d' ' -f4 /proc/"$pid"/stat 2>/dev/null)" = "1" ] && orphans=$((orphans + 1))
done
[ "$orphans" -le 2 ] && ok "no orphaned render procs (ppid=1: $orphans)" \
  || warn "$orphans render procs reparented to init (kill-tree the dead batch)"

# ── 2. listeners ─────────────────────────────────────────────────────────
# 3000=web, 8789=video-worker, 8790=projectx, 443=nginx TLS. 8791 belongs to the
# OPTIONAL video-worker-extra-1 (see §1) — only required if that unit exists.
for port in 3000 8789 8790 443; do
  if ss -ltn 2>/dev/null | grep -q ":$port "; then ok "port $port listening"
  else bad "port $port NOT listening"; fi
done
if systemctl list-unit-files 'parkourforge-video-worker-extra-*.service' --no-legend 2>/dev/null | grep -q .; then
  ss -ltn 2>/dev/null | grep -q ":8791 " && ok "port 8791 (extra worker) listening" \
    || warn "extra worker unit exists but port 8791 not listening"
fi

# ── 3. binaries + python deps ────────────────────────────────────────────
for bin in ffmpeg ffprobe ruby node pnpm yt-dlp nginx; do
  command -v "$bin" >/dev/null 2>&1 && ok "binary $bin" || bad "binary $bin MISSING"
done
"$PYTHON" -c 'import openpyxl,fastapi,uvicorn,cv2' 2>/dev/null \
  && ok "pinned Python dependencies importable" || bad "pinned Python dependencies MISSING"
expected_node=$(tr -d '[:space:]' < "$ROOT/.node-version" 2>/dev/null)
expected_python=$(tr -d '[:space:]' < "$ROOT/.python-version" 2>/dev/null)
expected_pnpm=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["packageManager"].split("@",1)[1])' "$ROOT/package.json" 2>/dev/null)
[ "$(node --version 2>/dev/null)" = "v$expected_node" ] \
  && ok "Node runtime pinned at $expected_node" || bad "Node runtime is $(node --version 2>/dev/null), expected v$expected_node"
[ "$(pnpm --version 2>/dev/null)" = "$expected_pnpm" ] \
  && ok "pnpm runtime pinned at $expected_pnpm" || bad "pnpm runtime is $(pnpm --version 2>/dev/null), expected $expected_pnpm"
[ "$("$PYTHON" -c 'import platform; print(platform.python_version())' 2>/dev/null)" = "$expected_python" ] \
  && ok "Python runtime pinned at $expected_python" || bad "Python runtime does not match $expected_python"

# ── 4. caption fonts (broken-captions incident 2026-07-06) ───────────────
font_match=$(fc-match Impact 2>/dev/null | cut -d: -f1)
case "$font_match" in
  *[Ii]mpact*|*[Aa]rial*) ok "Impact font resolves to $font_match" ;;
  *) bad "Impact resolves to '$font_match' — install ttf-mscorefonts-installer or captions render broken" ;;
esac

# ── 5. env file keys ─────────────────────────────────────────────────────
if [ ! -f "$ENV_FILE" ]; then
  bad "env file $ENV_FILE missing"
else
  for key in GENERATED_DIR WORKER_PROXY_TOKEN PUBLIC_GENERATED_ORIGIN \
             NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE DAPITAL_BROLL_LIBRARY_ROOT \
             DAPITAL_RENDER_DIR CLUELY_RENDER_DIR DAPITAL_SCRIPT_XLSX \
             CLUELY_SCRIPT_XLSX DAPITAL_COVER_IMAGE CLUELY_COVER_IMAGE \
             SPEED_MEME_SELECTED_DIR OPERATOR_AUTH_DISABLED \
             OPERATOR_AUTH_SECRET OPERATOR_EMAIL \
             OPERATOR_PASSWORD_HASH ARTIFACT_DOWNLOAD_SECRET \
             OPENAI_DAILY_IMAGE_LIMIT OPENAI_DAILY_RESPONSES_LIMIT \
             HARD_AD_UPLOAD_TICKET_SECRET HARD_AD_UPLOAD_ALLOWED_ORIGINS; do
    v=$(env_val "$key")
    [ -n "$v" ] && ok "env $key set" || bad "env $key MISSING in $ENV_FILE"
  done
  upload_ticket_secret=$(env_val HARD_AD_UPLOAD_TICKET_SECRET)
  [ "${#upload_ticket_secret}" -ge 32 ] \
    && ok "hard-ad upload ticket secret meets minimum length" \
    || bad "HARD_AD_UPLOAD_TICKET_SECRET must be at least 32 characters"
  upload_allowed_origins=$(env_val HARD_AD_UPLOAD_ALLOWED_ORIGINS)
  normalized_upload_origins=$(printf '%s' "$upload_allowed_origins" | tr -d '[:space:]')
  case ",$normalized_upload_origins," in
    *",$PRODUCTION_ORIGIN,"*)
      ok "hard-ad upload CORS includes the canonical production origin"
      ;;
    *)
      bad "HARD_AD_UPLOAD_ALLOWED_ORIGINS must include $PRODUCTION_ORIGIN"
      ;;
  esac
  public_worker_base=$(env_val NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE)
  case "$public_worker_base" in
    https://localhost*|https://127.0.0.1*|https://\[::1\]*)
      bad "NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE points to loopback: $public_worker_base"
      ;;
    https://*)
      ok "NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE is a public HTTPS origin"
      ;;
    *)
      bad "NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE must be the public HTTPS VPS origin"
      ;;
  esac
  for unit in parkourforge-web parkourforge-video-worker; do
    live_upload_secret=$(process_env_val "$unit" HARD_AD_UPLOAD_TICKET_SECRET)
    live_upload_origins=$(process_env_val "$unit" HARD_AD_UPLOAD_ALLOWED_ORIGINS)
    [ "$live_upload_secret" = "$upload_ticket_secret" ] && [ "${#live_upload_secret}" -ge 32 ] \
      && ok "unit $unit shares the hard-ad upload ticket secret" \
      || bad "unit $unit hard-ad upload ticket secret is missing or differs"
    [ "$live_upload_origins" = "$upload_allowed_origins" ] && [ -n "$live_upload_origins" ] \
      && ok "unit $unit shares the hard-ad upload CORS origins" \
      || bad "unit $unit hard-ad upload CORS origins are missing or differ"
  done
  openai_image_limit=$(env_val OPENAI_DAILY_IMAGE_LIMIT)
  openai_responses_limit=$(env_val OPENAI_DAILY_RESPONSES_LIMIT)
  operator_auth_disabled=$(env_val OPERATOR_AUTH_DISABLED)
  [ "$operator_auth_disabled" = "1" ] \
    && ok "deploy env explicitly sets OPERATOR_AUTH_DISABLED=1" \
    || bad "deploy env OPERATOR_AUTH_DISABLED must be exactly 1"
  for budget in "images:$openai_image_limit" "responses:$openai_responses_limit"; do
    budget_name=${budget%%:*}
    budget_value=${budget#*:}
    case "$budget_value" in
      ""|*[!0-9]*)
        bad "OpenAI daily $budget_name budget must be a non-negative integer (0 means unlimited, not disabled)"
        ;;
      0)
        ok "OpenAI daily $budget_name budget is unlimited (0 means unlimited, not disabled)"
        ;;
      *)
        ok "OpenAI daily $budget_name budget is finite ($budget_value/day)"
        ;;
    esac
  done
  for unit in $web_runtime_units; do
    live_operator_auth_disabled=$(process_env_val "$unit" OPERATOR_AUTH_DISABLED)
    live_image_limit=$(process_env_val "$unit" OPENAI_DAILY_IMAGE_LIMIT)
    live_responses_limit=$(process_env_val "$unit" OPENAI_DAILY_RESPONSES_LIMIT)
    [ "$live_operator_auth_disabled" = "1" ] \
      && ok "unit $unit loaded OPERATOR_AUTH_DISABLED=1" \
      || bad "unit $unit OPERATOR_AUTH_DISABLED='$live_operator_auth_disabled' (expected 1)"
    [ "$live_image_limit" = "$openai_image_limit" ] && [ -n "$live_image_limit" ] \
      && ok "unit $unit loaded OPENAI_DAILY_IMAGE_LIMIT=$live_image_limit" \
      || bad "unit $unit OPENAI_DAILY_IMAGE_LIMIT='$live_image_limit' differs from deploy env"
    [ "$live_responses_limit" = "$openai_responses_limit" ] && [ -n "$live_responses_limit" ] \
      && ok "unit $unit loaded OPENAI_DAILY_RESPONSES_LIMIT=$live_responses_limit" \
      || bad "unit $unit OPENAI_DAILY_RESPONSES_LIMIT='$live_responses_limit' differs from deploy env"
  done
  # web must execute locally, never self-proxy (checklist rule)
  if [ -n "$(env_val PRODUCTION_WORKER_BASE_URL)" ]; then
    bad "PRODUCTION_WORKER_BASE_URL set in $ENV_FILE — web service would self-proxy"
  else
    ok "PRODUCTION_WORKER_BASE_URL unset for web service"
  fi
fi

# ── 5b. release identity and critical source parity ───────────────────────
RELEASE_MANIFEST="$ROOT/.release-manifest.json"
if [ -f "$RELEASE_MANIFEST" ]; then
  release_sha=$("$PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha", ""))' "$RELEASE_MANIFEST" 2>/dev/null)
  if [[ "$release_sha" =~ ^[0-9a-f]{40}$ ]]; then
    ok "release manifest identifies 40-hex sha $release_sha"
    resolved_release=$(readlink -f "$ROOT" 2>/dev/null)
    [ "$resolved_release" = "/opt/parkourforge-releases/$release_sha" ] \
      && ok "current symlink resolves to manifest release" \
      || bad "current root '$resolved_release' does not match manifest release /opt/parkourforge-releases/$release_sha"
  else
    bad "release manifest has no valid 40-hex sha"
  fi
  rollback_record=$("$PYTHON" -c 'import json,sys; r=json.load(open(sys.argv[1])).get("rollback",{}); print("\t".join(str(r.get(k,"")) for k in ("preActivationSnapshot","remixMarkerState","previousTarget")))' "$RELEASE_MANIFEST" 2>/dev/null)
  IFS="$(printf '\t')" read -r rollback_snapshot rollback_marker_state rollback_previous <<EOF
$rollback_record
EOF
  if [ -d "${rollback_snapshot:-}" ]; then
    ok "pre-activation rollback snapshot retained"
    snapshot_verify=$("$PYTHON" - "$ROOT" "$rollback_snapshot" <<'PY' 2>&1
import pathlib
import sys

sys.path.insert(0, sys.argv[1])
from scripts.restore_sqlite_snapshot import verify_snapshot

manifest, databases = verify_snapshot(pathlib.Path(sys.argv[2]))
expected = {"render-artifacts", "production", "publishing", "video-worker"}
if manifest.get("complete") is not True or set(databases) != expected:
    raise SystemExit(f"incomplete authority set: {sorted(databases)}")
print("verified")
PY
)
    [ "$snapshot_verify" = "verified" ] \
      && ok "rollback snapshot manifest, hashes and SQLite integrity verified" \
      || bad "rollback snapshot verification failed: $snapshot_verify"
  else
    bad "pre-activation rollback snapshot missing: ${rollback_snapshot:-unset}"
  fi
  case "${rollback_marker_state:-}" in
    present|absent) ok "rollback records Remix marker state ($rollback_marker_state)" ;;
    *) bad "rollback has invalid Remix marker state: ${rollback_marker_state:-unset}" ;;
  esac
  [ -e "${rollback_previous:-}" ] || [ -L "${rollback_previous:-}" ] \
    && ok "rollback previous target exists" \
    || bad "rollback previous target missing: ${rollback_previous:-unset}"
else
  bad "release manifest missing: $RELEASE_MANIFEST"
fi
[ -f "$ROOT/apps/web/lib/growthProductionQa.ts" ] \
  && ok "Growth QA source present" \
  || bad "Growth QA source missing (Vercel/VPS source drift)"

# Migration is performed only in deploy's writers-stopped transaction. Smoke
# uses the read-only mode and proves version, integrity, FK and required schema
# objects without lazily changing a database after activation.
schema_status=0
schema_report=$(cd "$ROOT/apps/web" && \
  GENERATED_DIR=/data/parkourforge/generated \
  RENDER_ARTIFACT_DB_PATH=/data/parkourforge/generated/history/render-artifacts.sqlite \
  PRODUCTION_DB_PATH=/data/parkourforge/generated/history/production.sqlite \
  PUBLISHING_DB_PATH=/data/parkourforge/generated/history/publishing.sqlite \
  VIDEO_WORKER_RUNTIME_DIR=/data/parkourforge/runtime/video-worker \
  VIDEO_WORKER_DB_PATH=/data/parkourforge/runtime/video-worker/codex_video.sqlite \
  PARKOURFORGE_SCHEMA_VIDEO_WORKER_ROOT="$ROOT/services/video-worker" \
  "$ROOT/.runtime/node-bin/node" --conditions=react-server --import tsx \
    scripts/migrate-authoritative-databases.ts --check 2>/dev/null) || schema_status=$?
schema_verified=$(printf '%s' "$schema_report" | "$PYTHON" -c '
import json, sys
try:
    report = json.load(sys.stdin)
    rows = report.get("databases", [])
    expected = {"render-artifacts", "production", "publishing", "video-worker"}
    assert report.get("ok") is True
    assert {row.get("name") for row in rows} == expected
    for row in rows:
        assert row.get("ok") is True
        assert row.get("integrity") == ["ok"]
        assert row.get("foreignKeyViolations") == 0
        assert row.get("missingSchemaObjects") == []
    render = next(row for row in rows if row.get("name") == "render-artifacts")
    assert render.get("userVersion") == 2
    assert render.get("expectedUserVersion") == 2
except Exception:
    raise SystemExit(1)
print("verified")
' 2>/dev/null)
[ "$schema_status" -eq 0 ] && [ "$schema_verified" = "verified" ] \
  && ok "four authoritative SQLite schemas/integrity/FK verified read-only" \
  || bad "authoritative SQLite schema health failed (exit=$schema_status)"

# Runtime services must use the same generated root as the deploy env. If
# GENERATED_DIR is missing from systemd, Node falls back to
# /root/Movies/InterviewPeterTool and production queues split across databases.
GEN_DIR=$(env_val GENERATED_DIR); GEN_DIR=${GEN_DIR:-/data/parkourforge/generated}
for unit in $web_runtime_units; do
  live_gen_dir=$(process_env_val "$unit" GENERATED_DIR)
  [ "$live_gen_dir" = "$GEN_DIR" ] && ok "unit $unit GENERATED_DIR=$GEN_DIR" \
    || bad "unit $unit GENERATED_DIR='$live_gen_dir' (expected $GEN_DIR)"
done
for unit in parkourforge-video-worker parkourforge-projectx; do
  live_video_root=$(process_env_val "$unit" CODEX_VIDEO_ROOT_DIR)
  live_projectx_root=$(process_env_val "$unit" PROJECTX_ROOT_DIR)
  live_worker_runtime=$(process_env_val "$unit" VIDEO_WORKER_RUNTIME_DIR)
  live_root=$(process_env_val "$unit" VIDEO_WORKER_ROOT_DIR)
  [ "$live_video_root" = "$ROOT/services/video-worker" ] \
    && ok "unit $unit CODEX_VIDEO_ROOT_DIR uses current release" \
    || bad "unit $unit CODEX_VIDEO_ROOT_DIR='$live_video_root'"
  [ "$live_projectx_root" = "$ROOT/services/projectX" ] \
    && ok "unit $unit PROJECTX_ROOT_DIR uses current release" \
    || bad "unit $unit PROJECTX_ROOT_DIR='$live_projectx_root'"
  [ "$live_worker_runtime" = "/data/parkourforge/runtime/video-worker" ] \
    && ok "unit $unit worker runtime externalized" \
    || bad "unit $unit VIDEO_WORKER_RUNTIME_DIR='$live_worker_runtime'"
  [ "$live_root" = "$ROOT/services/video-worker" ] \
    && ok "unit $unit VIDEO_WORKER_ROOT_DIR uses current release" \
    || bad "unit $unit VIDEO_WORKER_ROOT_DIR='$live_root'"
done
worker_video_root=$(process_env_val parkourforge-video-worker CODEX_VIDEO_ROOT_DIR)
worker_projectx_root=$(process_env_val parkourforge-video-worker PROJECTX_ROOT_DIR)
worker_runtime_root=$(process_env_val parkourforge-video-worker VIDEO_WORKER_RUNTIME_DIR)
worker_service_root=$(process_env_val parkourforge-video-worker VIDEO_WORKER_ROOT_DIR)
child_runtime_roots=$(
  CODEX_VIDEO_ROOT_DIR="$worker_video_root" \
  PROJECTX_ROOT_DIR="$worker_projectx_root" \
  VIDEO_WORKER_RUNTIME_DIR="$worker_runtime_root" \
  VIDEO_WORKER_ROOT_DIR="$worker_service_root" \
  PYTHONPATH="$worker_service_root" \
  "$PYTHON" -c '
from app.pipeline import child_process_env
env = child_process_env()
print("|".join(env.get(key, "") for key in (
    "CODEX_VIDEO_ROOT_DIR",
    "PROJECTX_ROOT_DIR",
    "VIDEO_WORKER_RUNTIME_DIR",
    "VIDEO_WORKER_ROOT_DIR",
)))
' 2>/dev/null
)
expected_child_runtime_roots="$ROOT/services/video-worker|$ROOT/services/projectX|/data/parkourforge/runtime/video-worker|$ROOT/services/video-worker"
[ "$child_runtime_roots" = "$expected_child_runtime_roots" ] \
  && ok "video worker child processes retain current release/runtime roots" \
  || bad "video worker child runtime roots are stale: $child_runtime_roots"
for preview_setting in \
  INSTAGRAM_PREVIEW_MAX_BYTES=262144000 \
  INSTAGRAM_PREVIEW_DAILY_FILL_BYTES=5368709120 \
  INSTAGRAM_PREVIEW_MIN_FREE_BYTES=10737418240 \
  INSTAGRAM_PREVIEW_DOWNLOAD_TIMEOUT_SEC=300 \
  INSTAGRAM_PREVIEW_DOWNLOAD_CONCURRENCY=2; do
  preview_key=${preview_setting%%=*}
  preview_expected=${preview_setting#*=}
  preview_actual=$(process_env_val parkourforge-video-worker "$preview_key")
  [ "$preview_actual" = "$preview_expected" ] \
    && ok "video worker $preview_key=$preview_expected" \
    || bad "video worker $preview_key='$preview_actual' (expected $preview_expected)"
done
for unit in $web_runtime_units parkourforge-video-worker parkourforge-projectx; do
  live_path=$(process_env_val "$unit" PATH)
  case "$live_path" in
    "$ROOT/.runtime/python/bin:$ROOT/.runtime/node-bin:"*) ok "unit $unit PATH pins release Python and Node" ;;
    *) bad "unit $unit PATH is not release-pinned: $live_path" ;;
  esac
  resolved_python=$(PATH="$live_path" command -v python3 2>/dev/null)
  [ "$(readlink -f "$resolved_python" 2>/dev/null)" = "$(readlink -f "$ROOT/.runtime/python/bin/python" 2>/dev/null)" ] \
    && ok "unit $unit child python3 resolves to pinned runtime" \
    || bad "unit $unit child python3 resolves to '$resolved_python'"
done
projectx_asr_python=$(process_env_val parkourforge-projectx CODEX_ASR_PYTHON)
projectx_asr_script=$(process_env_val parkourforge-projectx CODEX_ASR_SCRIPT)
[ "$(readlink -f "$projectx_asr_python" 2>/dev/null)" = "$(readlink -f "$ROOT/.runtime/python/bin/python" 2>/dev/null)" ] \
  && ok "ProjectX ASR uses pinned Python" || bad "ProjectX ASR Python='$projectx_asr_python'"
[ "$projectx_asr_script" = "$ROOT/services/video-worker/run_extract_subtitles_asr.py" ] \
  && ok "ProjectX ASR script uses current release" || bad "ProjectX ASR script='$projectx_asr_script'"

# ── 6. referenced paths exist / pools non-empty ──────────────────────────
check_file() { [ -f "$1" ] && ok "$2 exists" || bad "$2 MISSING: $1"; }
check_pool() { # dir, label, min-count (recursive; -L: pools may be symlinks)
  n=$(find -L "$1" -type f 2>/dev/null | wc -l | tr -d ' ')
  if [ "$n" -ge "$3" ]; then ok "$2 has $n files"
  else bad "$2 has only $n files (< $3) at $1"; fi
}
# GENERATED_DIR already points at the generated/ tree itself
live_dapital_scripts=$(process_env_val parkourforge-web DAPITAL_SCRIPT_XLSX)
live_cluely_scripts=$(process_env_val parkourforge-web CLUELY_SCRIPT_XLSX)
live_dapital_cover=$(process_env_val parkourforge-web DAPITAL_COVER_IMAGE)
live_cluely_cover=$(process_env_val parkourforge-web CLUELY_COVER_IMAGE)
check_file "$live_dapital_scripts"  "dapital workbook"
check_file "$live_cluely_scripts"   "cluely workbook"
check_file "$live_dapital_cover"  "dapital cover image"
check_file "$live_cluely_cover"   "cluely cover image"
check_production_inventory() {
  local company_id="$1" workbook="$2"
  local checker="$ROOT/apps/web/scripts/check-exclusive-production-inventory.ts"
  local node="$ROOT/.runtime/node-bin/node"
  local counts total producible excluded
  if counts=$(
    cd "$ROOT/apps/web" 2>/dev/null &&
    "$node" --env-file="$ENV_FILE" --conditions=react-server --import tsx "$checker" \
      "--company=$company_id" "--workbook=$workbook" --format=tsv 2>/dev/null
  ); then
    IFS="$(printf '\t')" read -r total producible excluded <<EOF
$counts
EOF
    if ! [[ "$total" =~ ^[0-9]+$ && "$producible" =~ ^[0-9]+$ && "$excluded" =~ ^[0-9]+$ ]]; then
      bad "$company_id production inventory returned malformed counts: $counts"
    elif [ $((producible + excluded)) -ne "$total" ]; then
      bad "$company_id production inventory accounting mismatch: $counts"
    elif [ "$producible" -gt 0 ]; then
      ok "$company_id workbook has $producible producible contracts ($excluded historical/invalid retained)"
    else
      supply_only_companies=$(process_env_val parkourforge-web EXCLUSIVE_SUPPLY_ONLY_COMPANIES)
      case ",$supply_only_companies," in
        *",$company_id,"*)
          ok "$company_id workbook is explicitly supply-only; all $excluded historical rows are retained and supply runs before reservation"
          ;;
        *)
          bad "$company_id workbook has 0 producible contracts without an explicit supply-only declaration"
          ;;
      esac
    fi
  else
    bad "$company_id production inventory validation failed"
  fi
}
check_production_inventory dapital "$live_dapital_scripts"
check_production_inventory cluely "$live_cluely_scripts"
check_pool "$(env_val DAPITAL_BROLL_LIBRARY_ROOT)/clips" "broll library clips" 10
check_pool "$GEN_DIR/broll"        "materialized generated-broll pool" 50
check_pool "$GEN_DIR/backgrounds"  "backgrounds pool" 5
check_pool "$(env_val SPEED_MEME_SELECTED_DIR)" "speed-meme pool" 5
for d in "$(env_val DAPITAL_RENDER_DIR)" "$(env_val CLUELY_RENDER_DIR)"; do
  [ -d "$d" ] && [ -w "$d" ] && ok "render dir writable: $d" || bad "render dir not writable: $d"
done
background_pool_real=$(readlink -f "$GEN_DIR/backgrounds" 2>/dev/null || true)
case "$background_pool_real" in
  /data/parkourforge/assets/backgrounds|/mnt/HC_Volume_106427494/parkourforge-migrated/assets-backgrounds)
    ok "background pool is external to release trees"
    ;;
  *)
    bad "background pool still depends on a release tree"
    ;;
esac
[ "$(readlink -f "$ROOT/apps/web/.local" 2>/dev/null)" = "/opt/parkourforge-runtime/web-local" ] \
  && ok "web runtime state externalized" || bad "web runtime state is not externalized"
[ -f /opt/parkourforge-runtime/web-local/.migration-complete ] \
  && ok "web runtime migration marker present" || bad "web runtime migration marker missing"
[ "$(readlink -f "$ROOT/services/projectX/runtime" 2>/dev/null)" = "/opt/parkourforge-runtime/projectx" ] \
  && ok "ProjectX runtime externalized" || bad "ProjectX runtime is not externalized"
[ -f /opt/parkourforge-runtime/projectx/.migration-complete ] \
  && ok "ProjectX runtime migration marker present" || bad "ProjectX runtime migration marker missing"
[ "$(readlink -f "$ROOT/services/video-worker/.runtime" 2>/dev/null)" = "/data/parkourforge/runtime/video-worker" ] \
  && ok "video-worker runtime externalized" || bad "video-worker runtime is not externalized"

# ── 7. no Mac-path symlinks (phantom /Volumes incident 2026-07-06) ───────
mac_links=$(find -H "$ROOT" -type l \( -lname '/Volumes/*' -o -lname '/Users/*' \) 2>/dev/null)
if [ -z "$mac_links" ]; then ok "no Mac-target symlinks under $ROOT"
else bad "Mac-target symlinks found (writes create phantom /Volumes trees):"; printf '%s\n' "$mac_links"; fi
[ -d /Volumes ] && bad "/Volumes exists on this Linux box — a Mac-path write escaped" \
                || ok "no phantom /Volumes tree"

# ── 8. firewall (ufw-reboot blackhole incident 2026-07-06) ───────────────
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw status | grep -qE '^443(/tcp)?\s+ALLOW' \
    && ok "ufw allows 443/tcp" || bad "ufw active but 443/tcp NOT allowed — HTTPS blackholed"
else
  warn "ufw inactive or absent (no firewall check)"
fi

# ── 9. nginx config hygiene ──────────────────────────────────────────────
nginx -t >/dev/null 2>&1 && ok "nginx -t passes" || bad "nginx -t FAILS"
baks=$(ls /etc/nginx/sites-enabled/*.bak 2>/dev/null)
[ -z "$baks" ] && ok "no .bak files in sites-enabled" \
              || bad "backup files inside sites-enabled (nginx loads ALL files): $baks"

local_session_json=$(curl -fsS --max-time 10 \
  http://127.0.0.1:3000/api/auth/session 2>/dev/null || true)
if session_json_is_open_access "$local_session_json"; then
  ok "local session API confirms authenticationRequired=false with Open Access identity"
else
  bad "local session API must return authenticationRequired=false with Open Access identity"
fi
public_session_json=$(curl -fsS --max-time 10 \
  "$PRODUCTION_ORIGIN/api/auth/session" 2>/dev/null || true)
if session_json_is_open_access "$public_session_json"; then
  ok "canonical public session API confirms authenticationRequired=false with Open Access identity"
else
  bad "canonical public session API must return authenticationRequired=false with Open Access identity"
fi

# ── 10. public HTTPS seams (through nginx, as Vercel/browsers see them) ──
PUB=$(env_val NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE)
PUB=${PUB:-$(env_val PUBLIC_GENERATED_ORIGIN)}
TOK=$(env_val WORKER_PROXY_TOKEN)
if [ -n "$PUB" ]; then
  PUB_HOST=$(printf '%s' "$PUB" | "$PYTHON" -c 'import sys,urllib.parse; u=urllib.parse.urlparse(sys.stdin.read()); print(u.hostname or "")')
  PUB_PORT=$(printf '%s' "$PUB" | "$PYTHON" -c 'import sys,urllib.parse; u=urllib.parse.urlparse(sys.stdin.read()); print(u.port or (443 if u.scheme == "https" else 80))')
  curl_route() {
    if [ "$DEPLOY_SMOKE" = "1" ]; then
      curl -ks --resolve "$PUB_HOST:$PUB_PORT:127.0.0.1" "$@"
    else
      curl -ks "$@"
    fi
  }
  code() { curl_route -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
  c=$(code "$PUB/healthz")
  [ "$c" = "200" ] && ok "GET $PUB/healthz -> 200" || bad "GET $PUB/healthz -> $c"
  UPLOAD_ORIGIN=${upload_allowed_origins%%,*}
  UPLOAD_ORIGIN=$(printf '%s' "$UPLOAD_ORIGIN" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//')
  if [ -n "$UPLOAD_ORIGIN" ]; then
    c=$(code -X OPTIONS \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type' \
      "$PUB/api/direct-upload/hard-ad")
    [ "$c" = "204" ] && ok "hard-ad direct upload CORS preflight -> 204" \
                     || bad "hard-ad direct upload CORS preflight -> $c (expected 204)"
    upload_cors_headers=$(curl_route -D - -o /dev/null --max-time 10 -X OPTIONS \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type' \
      "$PUB/api/direct-upload/hard-ad")
    printf '%s\n' "$upload_cors_headers" | grep -Fqi "Access-Control-Allow-Origin: $UPLOAD_ORIGIN" \
      && ok "hard-ad direct upload reflects configured origin" \
      || bad "hard-ad direct upload omitted configured CORS origin"

    c=$(code -X OPTIONS \
      -H 'Origin: https://attacker.invalid' \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type' \
      "$PUB/api/direct-upload/hard-ad")
    [ "$c" = "403" ] && ok "hard-ad direct upload rejects unconfigured origin -> 403" \
                     || bad "hard-ad direct upload unconfigured origin -> $c (expected 403)"
    c=$(code -X PUT \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Content-Type: video/mp4' \
      -H 'X-ParkourForge-Worker-Proxy-Token: forged-browser-token' \
      --data-binary 'x' \
      "$PUB/api/direct-upload/hard-ad")
    [ "$c" = "401" ] && ok "hard-ad direct PUT requires signed bearer ticket -> 401" \
                     || bad "hard-ad direct PUT without ticket -> $c (expected 401)"
    c=$(code -H "Origin: $UPLOAD_ORIGIN" "$PUB/api/direct-upload/hard-ad")
    [ "$c" = "405" ] && ok "hard-ad direct endpoint is PUT-only -> 405" \
                     || bad "hard-ad direct endpoint GET -> $c (expected 405)"
    c=$(code -X OPTIONS \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Access-Control-Request-Method: PUT' \
      -H 'Access-Control-Request-Headers: authorization,content-type' \
      "$PUB/api/direct-upload/source")
    [ "$c" = "204" ] && ok "source direct upload CORS preflight -> 204" \
                     || bad "source direct upload CORS preflight -> $c (expected 204)"
    c=$(code -X PUT \
      -H "Origin: $UPLOAD_ORIGIN" \
      -H 'Content-Type: video/mp4' \
      --data-binary 'x' \
      "$PUB/api/direct-upload/source")
    [ "$c" = "401" ] && ok "source direct PUT requires signed bearer ticket -> 401" \
                     || bad "source direct PUT without ticket -> $c (expected 401)"
    c=$(code -H "Origin: $UPLOAD_ORIGIN" "$PUB/api/direct-upload/source")
    [ "$c" = "405" ] && ok "source direct endpoint is PUT-only -> 405" \
                     || bad "source direct endpoint GET -> $c (expected 405)"
  else
    bad "hard-ad direct-upload CORS origin unavailable"
  fi
  if [ "$DEPLOY_SMOKE" = "1" ]; then
    public_c=$(curl -ks -o /dev/null -w '%{http_code}' --max-time 10 "$PUB/api/clients/dapital/renders")
    [ "$public_c" = "503" ] && ok "network client blocked by cross-version deploy gate" \
                            || bad "network API -> $public_c during deploy smoke (expected 503)"
  fi
  # Loopback activation probes bypass only the file gate, then exercise the
  # same TLS vhost, Nginx locations, app auth, and worker proxy policy that will
  # become public at commit.
  c=$(code "$PUB/api/clients/dapital/renders")
  [ "$c" = "200" ] && ok "renders API without login -> 200 (explicit open access)" \
                   || bad "renders API without login -> $c (expected 200)"
  direct_worker_c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
    http://127.0.0.1:8789/api/jobs)
  [ "$direct_worker_c" = "403" ] && ok "direct Worker jobs without token -> 403" \
                                  || bad "direct Worker jobs without token -> $direct_worker_c (expected 403)"
  if [ -n "$TOK" ]; then
    c=$(code -H "X-ParkourForge-Worker-Proxy-Token: $TOK" "$PUB/api/worker/health")
    body=$(curl_route --max-time 15 -H "X-ParkourForge-Worker-Proxy-Token: $TOK" "$PUB/api/clients/dapital/renders")
    case "$body" in
      '{'*'"ok"'*) ok "renders API with token -> JSON" ;;
      '<'*) bad "renders API with token -> HTML (nginx location missing for /api/clients)" ;;
      *) bad "renders API with token -> unexpected body: $(printf '%.80s' "$body")" ;;
    esac
    [ "$c" = "200" ] && ok "remix worker health via proxy -> 200" || bad "remix worker health via proxy -> $c"
  fi
  # Finished videos are public only through signed /api/library/file routes.
  c=$(code "$PUB/api/worker/jobs/smoke-nonexistent/download")
  [ "$c" = "403" ] && ok "unsigned worker download -> 403" \
                   || bad "unsigned worker download -> $c (expected 403)"
  c=$(code --path-as-is "$PUB/api/worker/jobs/smoke-nonexistent/%64ownload")
  [ "$c" = "403" ] && ok "encoded unsigned worker download -> 403" \
                   || bad "encoded unsigned worker download -> $c (expected 403)"
  c=$(code --path-as-is "$PUB/api/worker/jobs/smoke-nonexistent/%2564ownload")
  [ "$c" = "403" ] && ok "double-encoded unsigned worker download -> 403" \
                   || bad "double-encoded unsigned worker download -> $c (expected 403)"
  c=$(code --path-as-is "$PUB/api/worker/jobs/%64ownload-bundle?jobIds=smoke-nonexistent")
  [ "$c" = "403" ] && ok "encoded unsigned worker download bundle -> 403" \
                   || bad "encoded unsigned worker download bundle -> $c (expected 403)"
  c=$(code --path-as-is "$PUB/api/worker/jobs/%2564ownload-bundle?jobIds=smoke-nonexistent")
  [ "$c" = "403" ] && ok "double-encoded unsigned worker download bundle -> 403" \
                   || bad "double-encoded unsigned worker download bundle -> $c (expected 403)"
  c=$(code --path-as-is "$PUB/api/worker/jobs/smoke-nonexistent/%ZZdownload")
  case "$c" in
    400|403) ok "malformed encoded worker path fails closed -> $c" ;;
    *) bad "malformed encoded worker path -> $c (expected 400/403)" ;;
  esac
  c=$(code --path-as-is "$PUB/api/worker/jobs/smoke-nonexistent/artifacts/plan.json")
  [ "$c" = "403" ] && ok "unsigned worker work artifact -> 403" \
                   || bad "unsigned worker work artifact -> $c (expected 403)"
  if [ -n "$TOK" ]; then
    c=$(code -H "X-ParkourForge-Worker-Proxy-Token: $TOK" \
      "$PUB/api/worker/jobs/smoke-nonexistent/artifacts/plan.json")
    [ "$c" = "404" ] && ok "worker artifact with internal token reaches Worker -> 404" \
                     || bad "worker artifact with internal token -> $c (expected Worker 404)"
  fi
  # Direct worker editor/static surfaces stay closed; the UI uses same-origin
  # authenticated rewrites instead.
  c=$(code "$PUB/fix?job=smoke")
  [ "$c" = "404" ] && ok "direct fix editor -> 404" || bad "direct fix editor -> $c (expected 404)"
  c=$(code "$PUB/generated/renders/")
  [ "$c" = "404" ] && ok "unsigned generated renders -> 404" || bad "unsigned generated renders -> $c (expected 404)"
  c=$(code "$PUB/generated/history/remix-artifacts/security-probe.mp4")
  [ "$c" = "404" ] && ok "private generated history -> 404" || bad "private generated history -> $c (expected 404)"
  c=$(code -H 'Host: localhost' "$PUB/api/clients/dapital/renders")
  [ "$c" = "000" ] && ok "forged loopback Host dropped" || bad "forged loopback Host -> $c (expected empty 444)"
else
  warn "no public origin env — skipping HTTPS seam checks"
fi

# ── 11. Next build freshness (#1 'my change didn't take' trap) ───────────
BUILD_ID="$ROOT/apps/web/.next/BUILD_ID"
if [ -f "$BUILD_ID" ]; then
  stale=$(find "$ROOT/apps/web/app" "$ROOT/apps/web/lib" "$ROOT/apps/web/components" \
    -type f \( -name '*.ts' -o -name '*.tsx' \) -newer "$BUILD_ID" 2>/dev/null | head -3)
  if [ -z "$stale" ]; then ok "Next build newer than all app/lib/components sources"
  else bad "sources newer than Next build (rebuild required):"; printf '%s\n' "$stale"; fi
else
  bad "no Next build at $BUILD_ID"
fi

version_json=$(curl -fsS --max-time 10 -H "X-ParkourForge-Worker-Proxy-Token: $(env_val WORKER_PROXY_TOKEN)" http://127.0.0.1:3000/api/health/version?local=1 2>/dev/null)
case "$version_json" in
  *'"sha"'*)
    route_sha=$(printf '%s' "$version_json" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin).get("current",{}).get("sha",""))' 2>/dev/null)
    [ -n "${release_sha:-}" ] && [ "$route_sha" = "$release_sha" ] \
      && ok "version API matches release manifest ($route_sha)" \
      || bad "version API sha '$route_sha' does not match manifest '${release_sha:-missing}'"
    route_image_limit=$(printf '%s' "$version_json" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin).get("openAIUsageBudget",{}).get("images",{}).get("limit",""))' 2>/dev/null)
    route_responses_limit=$(printf '%s' "$version_json" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin).get("openAIUsageBudget",{}).get("responses",{}).get("limit",""))' 2>/dev/null)
    [ "$route_image_limit" = "$(env_val OPENAI_DAILY_IMAGE_LIMIT)" ] \
      && [ "$route_responses_limit" = "$(env_val OPENAI_DAILY_RESPONSES_LIMIT)" ] \
      && ok "version API reports the finite OpenAI budgets loaded by the web process" \
      || bad "version API OpenAI budgets differ from deploy env (images=$route_image_limit responses=$route_responses_limit)"
    ;;
  *) bad "version API did not return release identity" ;;
esac

# ── 12. disk headroom ────────────────────────────────────────────────────
pct=$(df --output=pcent /data 2>/dev/null | tail -1 | tr -dc '0-9')
if [ -n "$pct" ]; then
  if [ "$pct" -lt 90 ]; then ok "/data at ${pct}% used"
  else bad "/data at ${pct}% used — renders will start failing"; fi
else warn "could not read /data usage"; fi

echo "──────────────────────────────────────────"
if [ "$FAIL" = 0 ]; then
  echo "SMOKE PASS ($PASS_N checks, $WARN_N warnings)"
else
  echo "SMOKE FAIL — fix the FAIL lines above before trusting this box"
fi
exit "$FAIL"
