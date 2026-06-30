# Local Single Machine Setup

This repo is designed to run as one local operator machine with a Next.js web app and a local FastAPI video worker.

## Prerequisites

Install:

1. Node.js LTS.
2. pnpm.
3. Python 3.11 or 3.12.
4. FFmpeg and ffprobe.

On macOS, the system dependencies are usually:

```bash
brew install node pnpm python ffmpeg
```

## First Run

From the repo root:

```bash
pnpm install
python3 -m venv .venv
.venv/bin/pip install -r services/video-worker/requirements.txt
.venv/bin/pip install -r services/projectX/requirements.txt
cp .env.example .env.local
```

Fill `.env.local` with the API keys required for the workflows you want to run. Script generation and TTS need model/audio keys. Source-video remix can run with fewer keys if you upload a local file and do not use external URL extraction.

## Local Secrets and Assets

Install local-only secrets from the secrets bundle only on the operator machine. Do not commit those files.

This machine keeps large generated/runtime directories on the always-connected SSD at `/Volumes/Mac SSD/parkour_video_generator_external/`. The repo paths are symlinks; see `docs/SECRETS_AND_ASSETS.md` before moving or replacing them.

Add local background MP4s here:

```text
vendor/media/backgrounds/
```

The current local background filenames expected by the copied config are:

```text
85.mp4
100.mp4
14.mp4
104.mp4
```

## Start

Run all services:

```bash
./start.sh full
```

Run only the web app:

```bash
./start.sh web
```

Run only the worker:

```bash
./start.sh worker
```

Run the web app plus ProjectX Studio worker:

```bash
./start.sh studio
```

Open:

```text
http://localhost:3000
```

The worker health endpoint is:

```text
http://localhost:8789/api/health
```

The ProjectX Studio bootstrap endpoint is:

```text
http://localhost:8790/api/bootstrap
```

## Verification

Run the main local gates:

```bash
pnpm typecheck
pnpm build
.venv/bin/python -m compileall -q services/video-worker/app vendor/Minecraft vendor/proven-video vendor/subtitle-tools
PYTHONPATH=services/projectX .venv/bin/python -m unittest discover -s services/projectX/tests
```

For the Discovery dry-run path:

```bash
pnpm auto:produce -- --limit=1 --variants=1 --quality=draft --no-scan
```
