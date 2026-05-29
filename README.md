# ParkourForge

ParkourForge is a combined Minecraft parkour video system built from the strongest parts of `Auto-Minecraft1` and `minicraft_parkour`.

The v1 architecture is intentionally hybrid:

- `apps/web`: Next.js operator UI, Studio workflow, Remotion compositions, scripts, generated variants, and local render controls.
- `services/video-worker`: Python FastAPI worker for proven FFmpeg/OpenCV source-video remix rendering.
- `packages/shared`: shared TypeScript schemas and job/asset contracts used by the web app and scripts.

## Local Development

```bash
pnpm install
python3 -m venv .venv
.venv/bin/pip install -r services/video-worker/requirements.txt
cp .env.example .env.local
./start.sh full
```

Then open:

```text
http://localhost:3000
```

Useful modes:

```bash
./start.sh web
./start.sh worker
```

Copy `.env.example` to `.env.local` for local secrets. Do not commit generated media, API keys, runtime outputs, or local background MP4s.

## Docs

- [Local single machine setup](docs/LOCAL_SINGLE_MACHINE_SETUP.md)
- [Secrets and assets](docs/SECRETS_AND_ASSETS.md)
- [Unified product UX](docs/UNIFIED_PRODUCT_UX.md)
- [Feature parity ledger](docs/FEATURE_PARITY_LEDGER.md)
