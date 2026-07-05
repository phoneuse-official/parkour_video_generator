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

## Verification on first boot

1. `pnpm onboard:company --playbook=dapital` and `--playbook=cluely` (checks
   library mount + assets).
2. One `--limit=1 --no-gate --execute` smoke render per company.
3. One gated render (needs TWELVELABS key) + check the sidecars.
4. Worker: create one remix job end-to-end (needs HEYTOKEN + backgrounds).
