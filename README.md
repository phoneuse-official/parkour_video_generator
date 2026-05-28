# ParkourForge

ParkourForge is a combined Minecraft parkour video system built from the strongest parts of `Auto-Minecraft1` and `minicraft_parkour`.

The v1 architecture is intentionally hybrid:

- `apps/web`: Next.js operator UI, Studio workflow, Remotion compositions, scripts, generated variants, and local render controls.
- `services/video-worker`: Python FastAPI worker for proven FFmpeg/OpenCV source-video remix rendering.
- `packages/shared`: shared TypeScript schemas and job/asset contracts used by the web app and scripts.

## Local Development

```bash
pnpm install
pnpm dev
```

The video worker runs separately:

```bash
python -m venv .venv
.venv/bin/pip install -r services/video-worker/requirements.txt
pnpm worker:dev
```

Copy `.env.example` to `.env.local` for local secrets. Do not commit generated media, API keys, or runtime outputs.
