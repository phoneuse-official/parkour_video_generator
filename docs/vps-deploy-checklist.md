# VPS Deploy Checklist (Ubuntu — Hetzner/DO)

Code is Linux-ready (sips→ffprobe, cross-platform fonts, env-overridable
paths). This checklist is everything the actual deployment needs; nothing
here has been executed yet — deployment is the deferred final phase.

## Machine

- Recommended: Hetzner dedicated AX line (AX42: 16-core Ryzen/64GB/2×1TB
  NVMe ≈ €52/mo) over shared-vCPU droplets — video encode is CPU-bound.
- Disk: **1TB minimum** (output ≈ 40GB/day at 210 videos/day/company before
  cleanup). If a 100GB droplet is used anyway, attach a Volume and enforce
  the deliver-then-delete policy from day one.
- Ubuntu 24.04 LTS.

## System packages

```bash
apt install -y ffmpeg fonts-liberation python3.12-venv nodejs npm git
corepack enable && corepack prepare pnpm@latest --activate
# Remotion headless chrome deps:
apt install -y libnss3 libatk-bridge2.0-0 libgtk-3-0 libgbm1 libasound2t64
# brand_playbooks YAML parsing (lib/brandPlaybooks.ts shells out to ruby;
# macOS ships it, Ubuntu does not — renders fail with `spawnSync ruby ENOENT`):
apt install -y ruby
```

- Fonts: `fonts-liberation` satisfies the karaoke font chain; optionally set
  `SUBTITLE_KARAOKE_FONT=/path/to/Impact.ttf` (msttcorefonts) for exact look.
- Python venvs: `.venv` (worker) + `.venv-asr` (faster-whisper) per
  services/video-worker/requirements.

## Storage layout (all env-driven, no code edits)

| env | replaces macOS default |
|---|---|
| `GENERATED_DIR` | ~/Movies/InterviewPeterTool |
| `DAPITAL_BROLL_LIBRARY_ROOT` | /Volumes/Mac SSD/ParkourForge/broll |
| `SPEED_MEME_SELECTED_DIR` | /Volumes/... speed-meme-selected |
| `DAPITAL_RENDER_DIR` / `CLUELY_RENDER_DIR` | /Volumes/... renders |
| `BRAND_PLAYBOOKS_DIR` | (optional runtime playbook additions) |
| video-worker `.runtime` | symlink → big-disk path (was → SSD) |

The b-roll library + manifests must be synced to the VPS (rsync from the
Mac SSD, or the planned Supabase bucket once that migration happens).

## Secrets / env (copy from the Mac's .env.local — it is untracked!)

TTS (Fish refs), OPENAI_*, TWELVELABS_* (incl. GATE_MODE=enforce,
DAILY_ANALYZE_BUDGET=1000, PROVEN_FINAL_QA_LLM=1,
PROVEN_NEGATIVE_PROFILE_LLM=1, OPENAI_DAILY_*_LIMIT=0), HEYTOKEN_*,
PEXELS_API_KEY, IG_SESSIONID (when provided), Supabase keys.

## Services (systemd — the Mac has NO supervision today)

1. `parkourforge-web.service`: `pnpm --filter @parkourforge/web start`
   (or `next dev` equivalent for the render server role), port 3000.
2. `parkourforge-worker.service`: `.venv/bin/python -m uvicorn app.main:app
   --host 127.0.0.1 --port 8789`, WorkingDirectory=services/video-worker,
   Restart=always.
3. Optional timer: disk cleanup (delete local renders already delivered,
   prune worker work_dirs older than N days).

## Batch entry point

```bash
pnpm render:cli-batch --company=<id> --xlsx=<scripts.xlsx> \
  --start=1 --limit=30 --fanout=7 \
  --deliver-dir=/data/delivery/<company> --execute
```

Per item: generate → render → mux → composition.json → enforce gate
(confirmed-fail veto) → deliver; batch-report JSON at the end.

## Vercel split (LIVE — reverse-proxy seam)

Implemented as a synchronous reverse proxy, NOT the older claim/heartbeat
remote-job idea. Vercel hosts the UI; heavy routes proxy to the VPS Next.js:

- Proxied routes: `/api/render`, `/api/render/file`,
  `/api/production/daily100`, `/api/production/workers`,
  `/api/discovery/auto-produce`, and `/api/worker/[...path]` (remix worker).
- Proxy: `apps/web/lib/productionWorkerProxy.ts`; every hop carries
  `X-ParkourForge-Worker-Proxy-Token`.
- Env on VERCEL: `PRODUCTION_WORKER_BASE_URL=https://<vps>` +
  `WORKER_PROXY_TOKEN=<secret>`; Node 22.5+ (node:sqlite),
  Root Directory `apps/web`, build runs
  `pnpm build && node scripts/prepare-vercel-next-output.mjs` (vercel.json).
- Env on the VPS web service: `WORKER_PROXY_TOKEN` set (same secret; without
  it the heavy routes accept unauthenticated non-loopback calls),
  `PRODUCTION_WORKER_BASE_URL` UNSET (it must execute locally, not
  self-proxy). The VPS's Node production workers DO set
  `PRODUCTION_WORKER_BASE_URL=http://127.0.0.1:3000` scoped per-process
  (scripts/dev.mjs already does this).
- The python remix worker keeps its own separate scheme
  (`CODEX_REMOTE_WORKER_TOKEN` / `X-Worker-Token`) — do not mix the two.
- Deploys so far were `vercel` CLI uploads of the working tree; keep git as
  the source of truth (commit + push before every deploy).

## Live VPS facts (2026-07-05)

- Host: Hetzner CCX33 (8 vCPU / 32GB / 240GB), Ashburn VA,
  `root@5.161.227.73`, key `~/.ssh/hetzner_parkour_worker`.
- Repo lives at `/opt/parkourforge` and is **NOT a git checkout** — it is
  rsynced from the Mac working tree (files owned `501:staff`). Git is the
  source of truth on GitHub; the VPS is a synced copy.
- systemd services: `parkourforge-web` (Next `next start` :3000, the render
  backend), `parkourforge-video-worker` (:8789), `parkourforge-video-worker-
  extra-1` (:8791), `parkourforge-projectx` (:8790),
  `parkourforge-production-worker`, `parkourforge-cleanup.timer`.
- nginx fronts :80 → 301 → :443 (Let's Encrypt cert for
  `5.161.227.73.sslip.io`, auto-renew via `certbot.timer`). Since 2026-07-06
  a single `location /api/ { proxy_pass http://127.0.0.1:3000; }` covers ALL
  API namespaces (the old per-path locations caused the recurring "Unexpected
  token '<' ... is not valid JSON" 404-HTML class every time a new route
  shipped). Extra locations: `/fix`, `/static/`, `/api/jobs` →
  127.0.0.1:8789 (remix fix editor), `/generated/` → :3000, `/healthz`.
  **Never leave `.bak` files inside sites-enabled — nginx loads every file
  there and dies on duplicate listen.**
- **ufw MUST allow 443/tcp** (`ufw allow 443/tcp`). Incident 2026-07-06: TLS
  was configured while ufw was inactive; a reboot re-armed ufw with the
  provision-time ruleset (22/80 only) and silently blackholed HTTPS — Vercel
  proxy calls timed out (UI toast "HTTP 500", `UND_ERR_CONNECT_TIMEOUT` in
  Vercel runtime logs) while everything on-box looked healthy. Diagnostic
  that found it: tcpdump saw inbound 443 SYNs with no ACKs.
- Remix variant throughput knobs (in `/opt/parkourforge/.env.local`, main
  worker only — extra-1 pins its own zeros): `CODEX_VARIANT_WORKERS=8`
  (lane count, code max 8) AND `CODEX_VARIANT_PARENT_WORKERS=8` (per-parent
  cap, default 4 — THIS is what limits a single big variant batch). Restart
  `parkourforge-video-worker` to apply; in-flight jobs auto-requeue.
- Adaptive Remix cap: keep `CODEX_VARIANT_WORKERS=8`, leave
  `CODEX_VARIANT_ADAPTIVE_CONCURRENCY=1` (default). The worker runs up to
  `CODEX_VARIANT_SOLO_WORKERS` (default: `CODEX_VARIANT_WORKERS`) when Remix
  is alone, but drops to `CODEX_VARIANT_SHARED_WORKERS=4` when a heavy
  external batch is detected (`scripts/cli-render-batch.ts` or
  `/tmp/cli-render-batch-*`). Override detection with
  `CODEX_VARIANT_SHARED_BUSY_PATTERNS=pattern1,pattern2`; set
  `CODEX_VARIANT_ADAPTIVE_CONCURRENCY=0` only for manual fixed concurrency.
- Env: `GENERATED_DIR=/data/parkourforge` (remapped off the Mac path),
  `WORKER_PROXY_TOKEN` set (activates the receiver gate),
  `PRODUCTION_WORKER_BASE_URL` UNSET for the web service (must run locally,
  not self-proxy), worker bases 127.0.0.1.
- Broll library for renders: `DAPITAL_BROLL_LIBRARY_ROOT=/data/parkourforge/broll`
  (rsync of the Mac SSD library's render-time subset: `manifests/ clips/
  generated-ai/ indexes/ speed-meme-selected/` — skip `source-videos/`,
  `reports/`, `quarantine/`). Re-sync after any library intake on the Mac.
- **Materialized generated-broll pool** (separate from the library!): generate
  references previously-materialized assets (AI images + section cuts) by
  `/generated/broll/<file>` URL WITHOUT recreating them — Remotion 404s and
  the render fails (`read-file.js`) if they're absent. Sync the Mac's
  `~/Movies/InterviewPeterTool/broll/` → `/data/parkourforge/generated/broll/`
  after any Mac-side generation/intake. Backgrounds pool does NOT need this
  (missing clips fall back gracefully). **Sync WITHOUT preserving mtimes**
  (`rsync -rlpgoD`, no `-t`, or `touch` afterwards).
- **parkourforge-cleanup rules (rewritten 2026-07-06):** the original
  `find generated -mtime +3 -delete` deleted the synced broll pool (old Mac
  mtimes) mid-batch and would have deleted finished renders 3 days after a
  batch. Now prunes ONLY ephemeral artifacts (generated/audio, generated/
  props, runtime videos, /tmp bundle dirs); NEVER mtime-prunes generated/
  broll, generated/backgrounds, or generated/renders. Script lives at
  /usr/local/bin/parkourforge-cleanup (not in the repo).
- CLI batch render on the VPS: `cd /opt/parkourforge && set -a &&
  . .env.local && set +a && pnpm render:cli-batch --company=dapital
  --xlsx=<workbook.json> --limit=N --execute` (needs web on :3000 and the
  `ruby` apt package for brand_playbooks YAML parsing).

## Production-scale stability (2026-07-07 — the batch-killer)

The whole-batch ECONNREFUSED failures were NOT load or code — they were
`OOMPolicy=stop` on `parkourforge-web.service`. A remotion render (headless
chrome, ~26G on the 30G box) spikes memory → systemd-oomd stops web to relieve
pressure (web itself uses ~500M), surfacing as "Stopping parkourforge-web" +
every batch row failing with `connect ECONNREFUSED 127.0.0.1:3000`. Fixes now
in place — verify them (also in `scripts/vps-smoke.sh`):

- Drop-in `/etc/systemd/system/parkourforge-web.service.d/oom.conf`:
  `OOMPolicy=continue` + `OOMScoreAdjust=-600` (web is never oomd's victim).
- `REMOTION_RENDER_CONCURRENCY=2` (was 4) — caps per-render chrome memory.
- `DAPITAL_AI_VIDEO_BROLL=0` — ship AI stills + Remotion Ken-Burns, not pixverse
  (pixverse polls minutes/beat, untenable at 210/day and saturates the relay).
- `OPENAI_IMAGE_GENERATION_TIMEOUT_MS=35000` + image-timeout circuit breaker
  (2 consecutive timeouts → skip AI for 3 min, library fallback) so a degraded
  relay never stalls a batch.

**Run batches detached, and clean up after killing one:**

```bash
# launch a batch as a transient service (survives ssh-session teardown; its own
# cgroup so its memory doesn't entangle web):
systemd-run --unit=pf-run1 --property=OOMScoreAdjust=200 \
  bash -lc 'cd /opt/parkourforge && set -a && . .env.local && set +a && \
    pnpm render:cli-batch --company=dapital --xlsx=<wb.json> --start=61 --limit=33 \
    --concurrency=2 --execute --cover="$DAPITAL_COVER_IMAGE" > /root/run1.log 2>&1'
```

- Do NOT `nohup ... &` inside an ssh command — the session scope's teardown and
  26G memory accounting entangle the render.
- Killing a batch leaves **tsx children + ffmpeg + headless-chrome orphaned**
  (pnpm doesn't reap them; `pkill -f cli-render-batch` misses them) → CPU piles
  to load 40. Use kill-tree on the batch's root. **NEVER blind-`pkill -9 ffmpeg`
  or `pkill -P <pid>`** — the uvicorn worker (:8789) spawns ffmpeg for legit
  remix jobs; killing those hits `parkourforge-video-worker`. The remix workers
  are NOT needed for a dapital/cluely render — `systemctl stop
  parkourforge-video-worker{,‑extra-1} parkourforge-production-worker` to free
  the box cleanly, restart them after.

## Updating the VPS after a code change

**⚠️ NEVER restart `parkourforge-web` while a render batch is running** — every
in-flight `/api/generate` SSE dies (`aborted` / `ECONNREFUSED 127.0.0.1:3000`)
and the whole batch churns to failure (2026-07-06: a mid-batch restart failed
all 66 rows). Check first: `pgrep -fa cli-render-batch` must be empty, and the
remix queue idle. Web rebuilds are safe (old process keeps serving); only the
restart is destructive.

The web service serves a COMPILED Next build — editing route/lib files does
nothing until you rebuild. From the Mac repo root:

```bash
# 1) sync source safely. Never copy .env.local or Mac runtime symlinks.
scripts/sync-vps.sh

# If you must use rsync manually, keep these excludes:
rsync -az --delete \
  --exclude '.git' --exclude 'node_modules' --exclude '.next' \
  --exclude 'apps/web/.next' --exclude 'generated' \
  --exclude '.env.local' --exclude '*/.runtime' --exclude 'output' \
  -e "ssh -i ~/.ssh/hetzner_parkour_worker" \
  ./ root@5.161.227.73:/opt/parkourforge/

# 2) rebuild Next (web routes/lib) — old process keeps serving during build
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 \
  'cd /opt/parkourforge/apps/web && set -a && . /opt/parkourforge/.env.local && set +a && pnpm build'

# 3) restart the affected service(s)
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 \
  'systemctl restart parkourforge-web'         # route/lib change
# python worker change instead: systemctl restart parkourforge-video-worker
```

Verify after restart: `systemctl is-active parkourforge-web`, then
`curl https://5.161.227.73.sslip.io/healthz` (200) and the gate check
(no-token → 403, `-H X-ParkourForge-Worker-Proxy-Token:$TOK` → 200).
Skipping the rebuild is the #1 "my change didn't take" trap.

## Smoke test (run after EVERY deploy, reboot, or env change)

```bash
ssh root@<vps> 'bash /opt/parkourforge/scripts/vps-smoke.sh'
```

`scripts/vps-smoke.sh` (in the repo; rsync it with everything else) machine-
checks the entire "migration half-done" failure class: systemd units, ports,
binaries (ruby/yt-dlp/openpyxl), Impact font, every required env + referenced
path, pool file counts, **Mac-target symlinks** (see below), ufw 443, nginx
hygiene, the public HTTPS seams exactly as Vercel/browsers hit them (healthz,
token gate 403/JSON, public download allowlist, fix editor), Next build
freshness vs sources, and /data headroom. Exit 0 + `SMOKE PASS` or it prints
`FAIL` lines telling you what to fix. 57 checks as of 2026-07-06.

**Mac-symlink trap (2026-07-06, repeated 2026-07-07):** the repo contains
Mac-side runtime symlinks (for example `.runtime` paths and `output`). A full
rsync without excludes copies those symlinks verbatim, and also overwrites the
VPS-owned `/opt/parkourforge/.env.local`. On Linux, writes through Mac symlinks
silently create phantom `/Volumes/...` trees on the root disk, while the env
overwrite drops VPS paths such as `DAPITAL_BROLL_LIBRARY_ROOT`. Always use
`scripts/sync-vps.sh` or an equivalent rsync with `--exclude '.env.local'`,
`--exclude '*/.runtime'`, and `--exclude 'output'`. The smoke script FAILs on
any symlink targeting `/Volumes/*` or `/Users/*`.

## Verification on first boot

1. `pnpm onboard:company --playbook=dapital` and `--playbook=cluely` (checks
   library mount + assets).
2. One `--limit=1 --no-gate --execute` smoke render per company.
3. One gated render (needs TWELVELABS key) + check the sidecars.
4. Worker: create one remix job end-to-end (needs HEYTOKEN + backgrounds).
