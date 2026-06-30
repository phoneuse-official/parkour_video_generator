# Secrets and Assets

Only `.env.example` should be committed. Real secrets, generated media, uploaded source videos, and local background MP4s are ignored by git.

## Local-Only Destinations

Use these paths for operator-machine files:

```text
vendor/replicate/.env
services/video-worker/.runtime/*.txt
services/projectX/runtime/*.txt
vendor/media/backgrounds/*.mp4
```

These files must not be committed.

## Root Web Environment

The repo uses the root `.env.local` as the single local environment source for the Next.js app, production workers, and video worker. Do not copy secrets into `apps/web/.env.local` or `services/video-worker/.env`; those package-local files are ignored by the dev launcher and should be treated as stale compatibility files.

From the repo root, copy:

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

`pnpm run dev`, `pnpm production:worker`, `./start.sh full`, and `./start.sh worker` load the root `.env.local` before starting child processes.

## Generated Output

These outputs are local runtime artifacts:

```text
apps/web/public/generated/
services/video-worker/.runtime/
services/video-worker/runtime/
```

Keep them out of git. If an output needs to be preserved, move it to external storage or an operator-controlled asset folder.

## SSD-Backed Local Runtime

On this operator machine, the largest local runtime directories were moved to the always-connected SSD on 2026-06-27. The repo paths remain in place as symlinks, so application code should continue to use the normal repo-relative paths.

SSD root:

```text
/Volumes/Mac SSD/parkour_video_generator_external/
```

Symlinked repo paths:

```text
services/video-worker/.runtime -> /Volumes/Mac SSD/parkour_video_generator_external/services/video-worker/.runtime
vendor/proven-video/.runtime -> /Volumes/Mac SSD/parkour_video_generator_external/vendor/proven-video/.runtime
services/projectX/runtime -> /Volumes/Mac SSD/parkour_video_generator_external/services/projectX/runtime
apps/web/public/generated -> /Volumes/Mac SSD/parkour_video_generator_external/apps/web/public/generated
output -> /Volumes/Mac SSD/parkour_video_generator_external/output
```

Do not replace these symlinks with real directories unless the data is intentionally being moved back onto the internal disk. To verify the links:

```bash
find services/video-worker/.runtime vendor/proven-video/.runtime services/projectX/runtime apps/web/public/generated output -maxdepth 0 -type l -ls
```

## Background Videos

Large background videos belong in:

```text
vendor/media/backgrounds/
```

They are intentionally ignored to avoid bloating the repo. Use `pnpm probe:backgrounds` after installing local videos to verify that ffprobe can read their duration.
