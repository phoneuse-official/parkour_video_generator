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
if [ -d "$ROOT/.runtime/node-bin" ]; then
  PATH="$ROOT/.runtime/node-bin:$PATH"
fi
PYTHON="$ROOT/.runtime/python/bin/python"
[ -x "$PYTHON" ] || PYTHON=/opt/pf-venv/bin/python
FAIL=0
PASS_N=0
WARN_N=0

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

# ── 1. systemd units ─────────────────────────────────────────────────────
# Required core units. NOTE: never `systemctl restart` a list containing a unit
# that doesn't exist — systemd fails the WHOLE transaction and silently skips the
# real restart (incident 2026-07-07: a worker code change never went live because
# the restart list named a non-existent -extra-1 unit).
for unit in parkourforge-web parkourforge-video-worker parkourforge-projectx \
            parkourforge-production-worker parkourforge-render-scheduler.timer \
            parkourforge-sqlite-backup.timer parkourforge-cleanup.timer; do
  if systemctl is-active --quiet "$unit"; then ok "unit $unit active"
  else bad "unit $unit NOT active"; fi
done
# Extra video-worker instances are OPTIONAL (scale-out). Only require the ones
# that actually exist to be active; absence is fine, not a failure.
for xunit in $(systemctl list-unit-files 'parkourforge-video-worker-extra-*.service' \
                --no-legend 2>/dev/null | awk '{print $1}'); do
  if systemctl is-active --quiet "$xunit"; then ok "extra worker $xunit active"
  else warn "extra worker $xunit present but not active"; fi
done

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
             SPEED_MEME_SELECTED_DIR OPERATOR_AUTH_SECRET OPERATOR_EMAIL \
             OPERATOR_PASSWORD_HASH ARTIFACT_DOWNLOAD_SECRET; do
    v=$(env_val "$key")
    [ -n "$v" ] && ok "env $key set" || bad "env $key MISSING in $ENV_FILE"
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
  [ -n "$release_sha" ] && [ "$release_sha" != "unknown" ] \
    && ok "release manifest identifies $release_sha" \
    || bad "release manifest has no valid sha"
else
  bad "release manifest missing: $RELEASE_MANIFEST"
fi
[ -f "$ROOT/apps/web/lib/growthProductionQa.ts" ] \
  && ok "Growth QA source present" \
  || bad "Growth QA source missing (Vercel/VPS source drift)"

# Runtime services must use the same generated root as the deploy env. If
# GENERATED_DIR is missing from systemd, Node falls back to
# /root/Movies/InterviewPeterTool and production queues split across databases.
GEN_DIR=$(env_val GENERATED_DIR); GEN_DIR=${GEN_DIR:-/data/parkourforge/generated}
for unit in parkourforge-web parkourforge-production-worker; do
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
for unit in parkourforge-web parkourforge-production-worker parkourforge-video-worker parkourforge-projectx; do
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
script_count() {
  "$PYTHON" -c 'import json,sys; p=json.load(open(sys.argv[1])); print(len(p if isinstance(p,list) else p.get("scripts",[])))' "$1" 2>/dev/null
}
dapital_count=$(script_count "$live_dapital_scripts")
cluely_count=$(script_count "$live_cluely_scripts")
[ "$dapital_count" -ge 50 ] && ok "dapital workbook has $dapital_count scripts" \
  || bad "dapital workbook has only ${dapital_count:-0} scripts"
[ "$cluely_count" -ge 50 ] && ok "cluely workbook has $cluely_count scripts" \
  || bad "cluely workbook has only ${cluely_count:-0} scripts"
check_pool "$(env_val DAPITAL_BROLL_LIBRARY_ROOT)/clips" "broll library clips" 10
check_pool "$GEN_DIR/broll"        "materialized generated-broll pool" 50
check_pool "$GEN_DIR/backgrounds"  "backgrounds pool" 5
check_pool "$(env_val SPEED_MEME_SELECTED_DIR)" "speed-meme pool" 5
for d in "$(env_val DAPITAL_RENDER_DIR)" "$(env_val CLUELY_RENDER_DIR)"; do
  [ -d "$d" ] && [ -w "$d" ] && ok "render dir writable: $d" || bad "render dir not writable: $d"
done
[ "$(readlink -f "$GEN_DIR/backgrounds" 2>/dev/null)" = "/data/parkourforge/assets/backgrounds" ] \
  && ok "background pool is external to release trees" \
  || bad "background pool still depends on a release tree"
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

# ── 10. public HTTPS seams (through nginx, as Vercel/browsers see them) ──
PUB=$(env_val NEXT_PUBLIC_VIDEO_WORKER_PUBLIC_BASE)
PUB=${PUB:-$(env_val PUBLIC_GENERATED_ORIGIN)}
TOK=$(env_val WORKER_PROXY_TOKEN)
if [ -n "$PUB" ]; then
  code() { curl -ks -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
  c=$(code "$PUB/healthz")
  [ "$c" = "200" ] && ok "GET $PUB/healthz -> 200" || bad "GET $PUB/healthz -> $c"
  # token gate: denied without, JSON with
  c=$(code "$PUB/api/clients/dapital/renders")
  [ "$c" = "403" ] && ok "renders API without token -> 403 (gate armed)" \
                   || bad "renders API without token -> $c (expected 403)"
  if [ -n "$TOK" ]; then
    body=$(curl -ks --max-time 15 -H "X-ParkourForge-Worker-Proxy-Token: $TOK" "$PUB/api/clients/dapital/renders")
    case "$body" in
      '{'*'"ok"'*) ok "renders API with token -> JSON" ;;
      '<'*) bad "renders API with token -> HTML (nginx location missing for /api/clients)" ;;
      *) bad "renders API with token -> unexpected body: $(printf '%.80s' "$body")" ;;
    esac
    c=$(code -H "X-ParkourForge-Worker-Proxy-Token: $TOK" "$PUB/api/worker/health")
    [ "$c" = "200" ] && ok "remix worker health via proxy -> 200" || bad "remix worker health via proxy -> $c"
  fi
  # Finished videos are public only through signed /api/library/file routes.
  c=$(code "$PUB/api/worker/jobs/smoke-nonexistent/download")
  [ "$c" = "403" ] && ok "unsigned worker download -> 403" \
                   || bad "unsigned worker download -> $c (expected 403)"
  # Direct worker editor/static surfaces stay closed; the UI uses same-origin
  # authenticated rewrites instead.
  c=$(code "$PUB/fix?job=smoke")
  [ "$c" = "404" ] && ok "direct fix editor -> 404" || bad "direct fix editor -> $c (expected 404)"
  c=$(code "$PUB/generated/renders/")
  [ "$c" = "404" ] && ok "unsigned generated renders -> 404" || bad "unsigned generated renders -> $c (expected 404)"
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
