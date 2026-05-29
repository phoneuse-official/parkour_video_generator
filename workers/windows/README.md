# CreatorForge Windows Worker

This folder turns any Windows PC into a CreatorForge render worker.

The Windows PC does not need a public IP and does not need any open inbound
ports. It connects out to the cloud API, claims one queued job, renders locally,
then uploads the final video and the small artifact bundle required for variants.

## First-Time Setup

1. Install prerequisites:
   - Git for Windows
   - Node.js LTS
   - Python 3.11 or 3.12, with "Add Python to PATH" checked
   - ffmpeg, added to PATH

2. Open PowerShell in the project root and run:

   ```powershell
   .\workers\windows\install-worker.ps1
   ```

3. Edit `.env.worker` in the project root:

   ```env
   CREATORFORGE_API_BASE=https://your-worker-api-domain.com
   CREATORFORGE_WORKER_TOKEN=the-token-from-server
   CREATORFORGE_WORKER_ID=win-worker-01
   CREATORFORGE_WORKER_LANE=any
   CREATORFORGE_RUNTIME_DIR=.worker-runtime
   ```

4. Start the worker:

   ```bat
   workers\windows\start-worker.bat
   ```

## Adding Or Replacing A Worker PC

1. Clone/copy the project.
2. Run `install-worker.ps1`.
3. Copy `.env.worker` from a working machine.
4. Change only `CREATORFORGE_WORKER_ID`.
5. Run `start-worker.bat`.

## Recommended Early Settings

Run one worker process per Windows PC first. Do not run multiple terminals until
the machine has completed several jobs without running out of disk or memory.

Use a large local disk. The worker runtime folder can grow quickly:

```env
CREATORFORGE_RUNTIME_DIR=D:\creatorforge-worker-runtime
```

## Server Requirements

The cloud API must set:

```env
CODEX_DISABLE_LOCAL_WORKERS=1
CODEX_REMOTE_WORKER_TOKEN=use-a-long-random-token
```

This keeps the small cloud server from rendering locally and lets Windows
machines handle the queue.

