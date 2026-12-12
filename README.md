# ParkourForge

ParkourForge is a toolkit for producing short-form parkour and source-video remixes.

The v1 architecture is intentionally hybrid:

- `apps/web`: Next.js operator UI, Studio workflow, Remotion compositions, scripts, generated variants, and local render controls.
- `services/video-worker`: Python FastAPI worker for proven FFmpeg/OpenCV source-video remix rendering.
- `services/projectX`: Python FastAPI worker for Studio composition and asset search.
- `packages/shared`: shared TypeScript schemas and job/asset contracts used by the web app and scripts.

## Local Development

Install Node.js 24, pnpm 10.34.0 (or enable Corepack), Python 3.12, FFmpeg
with `ffprobe`, and Ruby (used to read the YAML brand playbooks). From the
repository root:

```bash
pnpm install --frozen-lockfile
python3 -m venv .venv
.venv/bin/pip install -r services/video-worker/requirements.txt
.venv/bin/pip install -r services/projectX/requirements.txt
cp .env.example .env.local
./start.sh full
```

Then open:

```text
http://localhost:3000
```

Useful modes:

```bash
pnpm run dev:web
pnpm run worker:dev
pnpm run projectx:dev
./start.sh studio
```

If the default ports are busy because another app owns them, run the services on temporary ports:

```bash
PORT=3010 VIDEO_WORKER_PORT=8799 pnpm run dev
PROJECTX_PORT=8798 pnpm run projectx:dev
```

If this same repo already has a Next dev server running, stop that old terminal first.

Use **Create** to start a remix from a source video or **Studio** to compose a
video in the browser. Add only the credentials needed for your workflow to
`.env.local`; GIF search via Giphy, for example, uses your own `GIPHY_API_KEY`.
Supply your own media with the rights you need and keep credentials and runtime
outputs out of version control.

`./start.sh full` generates a local upload signing secret and allows uploads
from the web app's loopback origins when those settings are blank. If you start
the web app and video worker separately, configure the same
`HARD_AD_UPLOAD_TICKET_SECRET` for both processes and set
`HARD_AD_UPLOAD_ALLOWED_ORIGINS` to the exact web origin on the worker.

Run the main verification gate before shipping changes:

```bash
pnpm verify
```

## Docs

- [Local single machine setup](docs/LOCAL_SINGLE_MACHINE_SETUP.md)
- [Secrets and assets](docs/SECRETS_AND_ASSETS.md)
- [Unified product UX](docs/UNIFIED_PRODUCT_UX.md)
- [Feature parity ledger](docs/FEATURE_PARITY_LEDGER.md)

## License

PhoneUse's original source code is available under the [MIT License](LICENSE).
The license does not grant rights to third-party media, characters, brands, or
vendored third-party material. Verify the applicable permissions before using
or redistributing that material.
