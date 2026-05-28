# Secrets and Assets

Only `.env.example` should be committed. Real secrets, generated media, uploaded source videos, and local background MP4s are ignored by git.

## Local-Only Destinations

Use these paths for operator-machine files:

```text
services/video-worker/.env
apps/web/.env.local
vendor/replicate/.env
services/video-worker/runtime/*.txt
services/projectX/runtime/*.txt
vendor/codex-video/.env
vendor/projectX/runtime/*.txt
vendor/media/backgrounds/*.mp4
```

These files must not be committed.

## Root Web Environment

For the Next.js app, copy:

```bash
cp .env.example .env.local
```

The default worker endpoints are:

```text
NEXT_PUBLIC_VIDEO_WORKER_BASE=http://localhost:8789
VIDEO_WORKER_BASE=http://localhost:8789
```

Fill only the keys needed by the workflow being tested. For example:

```text
OPENAI_API_KEY=
FISH_API_KEY=
PETER_FISH_REFERENCE_ID=
STEWIE_FISH_REFERENCE_ID=
NEXT_PUBLIC_PETER_FISH_REFERENCE_ID=
NEXT_PUBLIC_STEWIE_FISH_REFERENCE_ID=
ELEVENLABS_API_KEY=
APIFY_API_TOKEN=
BRAVE_SEARCH_API_KEY=
SERPAPI_API_KEY=
KLIPY_API_KEY=
GIPHY_API_KEY=
```

`./start.sh full` and `./start.sh worker` source `services/video-worker/.env` before starting Uvicorn so worker code that reads `os.environ` can see those keys.

## Generated Output

These outputs are local runtime artifacts:

```text
apps/web/public/generated/
services/video-worker/.runtime/
services/video-worker/runtime/
```

Keep them out of git. If an output needs to be preserved, move it to external storage or an operator-controlled asset folder.

## Background Videos

Large background videos belong in:

```text
vendor/media/backgrounds/
```

They are intentionally ignored to avoid bloating the repo. Use `pnpm probe:backgrounds` after installing local videos to verify that ffprobe can read their duration.
