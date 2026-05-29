# ParkourForge Power Feature Parity Restoration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the powerful production, discovery, social-source, Studio, Remix, worker, and pipeline features from both source repos into `parkourforge` before doing further polish.

**Architecture:** Treat `parkourforge` as the unified product, not a simplified rewrite. Port feature engines from `minicraft_parkour` into `apps/web` with compatibility routes preserved. Restore `Auto-Minecraft1` as two first-class backend engines: `services/video-worker` for codex-video Remix/source-video workflows and `services/studio-worker` for ProjectX Studio workflows. UI work should wrap the restored engines rather than replacing them.

**Tech Stack:** Next.js 16, React 19, TypeScript, Remotion 4, Python FastAPI, SQLite/local JSON stores, FFmpeg, Apify, Brave Search, X API, OpenAI/Anthropic/Fish/ElevenLabs, Google Drive, local Playwright/unittest verification.

---

## Feature Parity Rule

Do not remove source-repo capabilities unless the plan marks them as intentionally deferred. A route, script, provider, queue, or worker endpoint that existed in `minicraft_parkour` or `Auto-Minecraft1` should either:

1. exist in `parkourforge`,
2. be wrapped by a compatibility route, or
3. be listed in `docs/FEATURE_PARITY_LEDGER.md` with a reason and replacement path.

## File Structure

- Create `docs/FEATURE_PARITY_LEDGER.md`: source-to-target feature inventory with status.
- Restore under `apps/web/lib/discovery/providers/`: `linkedinProvider.ts`, `redditProvider.ts`, `webProvider.ts`, `xProvider.ts`.
- Restore under `apps/web/lib/discovery/`: `scoring.ts`, `sourcePreflight.ts`, and full `scan.ts` provider orchestration.
- Restore under `apps/web/lib/`: `apify.ts`, `socialExtract.ts`, `viralRewrite.ts`, `scriptQuality.ts`, `productionQueue.ts`, `productionJobs.ts`, `googleDrive.ts`, `iphonePublishing.ts`, plus any missing `_node/*` helpers.
- Restore routes under `apps/web/app/api/`: `linkedin/extract`, `linkedin/transform`, `history`, `drive/upload`, `production/daily100`, `publishing/iphone`.
- Restore pages under `apps/web/app/(dashboard)/`: a `production` page for Daily100 and a richer `discovery/performance` page or dashboard tab.
- Restore scripts under `apps/web/scripts/`: `discovery-scan.ts`, `production-worker.ts`, `analyze-performance.ts`, `build-company-script-plans.ts`, reference-analysis scripts, and scraper utilities that still apply.
- Preserve and extend `services/video-worker/app/*`: source intake, job queue, retry/stop/delete/download, fix UI, character upload, media library, page capture, editor state, quality loop, remote worker APIs, Windows worker handoff, and batch variants.
- Restore `Auto-Minecraft1/backend/projectX` into `services/studio-worker`: script planning, hook generation, reference planning, asset search/import, AI image generation, auto-source jobs, media planning, Fish voice previews, audio plans, render jobs, task library, batch variants, and final video serving.
- Restore `Auto-Minecraft1/workers/windows` into `workers/windows`: Windows render worker install/start scripts and worker client.
- Restore `Auto-Minecraft1/scripts`: learning-report/finalization scripts that still apply to the unified product.

## Task 1: Create Feature Parity Ledger

**Files:**
- Create: `docs/FEATURE_PARITY_LEDGER.md`
- Modify: `README.md`

- [ ] **Step 1: Add the ledger with source repo feature groups**

Create `docs/FEATURE_PARITY_LEDGER.md` with this structure:

```markdown
# Feature Parity Ledger

ParkourForge should preserve powerful capabilities from both source repos. This ledger tracks what exists, what is restored, and what is intentionally deferred.

## minicraft_parkour

| Feature | Source Path | Target Path | Status | Notes |
| --- | --- | --- | --- | --- |
| Discovery provider scan | `lib/discovery/providers/*` | `apps/web/lib/discovery/providers/*` | Missing | Restore Reddit, X, LinkedIn, web providers. |
| Discovery scoring/preflight | `lib/discovery/scoring.ts`, `lib/discovery/sourcePreflight.ts` | `apps/web/lib/discovery/*` | Missing | Required before scan can be real. |
| Daily100 production API | `app/api/production/daily100/route.ts` | `apps/web/app/api/production/daily100/route.ts` | Missing | Restore start/stop/pause/resume. |
| Production queue | `lib/productionQueue.ts`, `lib/productionJobs.ts` | `apps/web/lib/productionQueue.ts`, `apps/web/lib/productionJobs.ts` | Missing | Restore or adapt SQLite. |
| Social extraction | `lib/socialExtract.ts`, `app/api/linkedin/extract/route.ts` | `apps/web/lib/socialExtract.ts`, `apps/web/app/api/linkedin/extract/route.ts` | Missing | Supports LinkedIn, X, Reddit, GitHub URLs. |
| Social transform | `lib/socialTransform.ts`, `app/api/social/transform/route.ts` | `apps/web/lib/socialTransform.ts`, `apps/web/app/api/social/transform/route.ts` | Partial | Confirm parity and manual/discovery modes. |
| Viral rewrite | `lib/viralRewrite.ts` | `apps/web/lib/viralRewrite.ts` | Missing | Required for source post to script variants. |
| History API | `app/api/history/route.ts`, `lib/history.ts` | `apps/web/app/api/history/route.ts`, `apps/web/lib/history.ts` | Partial | Library exists; route missing. |
| Google Drive upload | `app/api/drive/upload/route.ts`, `lib/googleDrive.ts` | `apps/web/app/api/drive/upload/route.ts`, `apps/web/lib/googleDrive.ts` | Missing | Restore export workflow. |
| iPhone publishing queue | `app/api/publishing/iphone/route.ts`, `lib/iphonePublishing.ts` | `apps/web/app/api/publishing/iphone/route.ts`, `apps/web/lib/iphonePublishing.ts` | Missing | Restore if local posting pipeline remains useful. |
| Performance analysis | `app/discovery/performance/page.tsx`, `scripts/analyze-performance.ts` | `apps/web/app/(dashboard)/discovery/performance/page.tsx`, `apps/web/scripts/analyze-performance.ts` | Missing | Needed for feedback loop. |
| Auto-produce script | `scripts/auto-produce.ts` | `apps/web/scripts/auto-produce.ts` | Partial | Current target is dry-run only. |
| Production worker script | `scripts/production-worker.ts` | `apps/web/scripts/production-worker.ts` | Missing | Required for Daily100 batches. |

## Auto-Minecraft1

| Feature | Source Path | Target Path | Status | Notes |
| --- | --- | --- | --- | --- |
| FastAPI remix worker | `backend/codex-video/app/*` | `services/video-worker/app/*` | Partial | Core files exist; verify endpoint parity. |
| Static fix/editor UI | `backend/codex-video/static/*` | `services/video-worker/app/static/*` or existing static mount | Partial | Confirm `/fix` and editor paths. |
| Batch variants | `backend/codex-video/app/pipeline.py` | `services/video-worker/app/pipeline.py` | Partial | Verify UI path and tests. |
| Quality loops and audits | `backend/codex-video/run_*.py` | `services/video-worker/run_*.py` | Partial | Scripts exist; add documented commands. |
| Remote worker API | `backend/codex-video/app/main.py` worker endpoints | `services/video-worker/app/main.py` | Partial | Preserve heartbeat, claim, progress, upload, bundle, source-original, runtime-config, complete, fail. |
| Windows worker | `workers/windows/*` | `workers/windows/*` | Missing | Restore install/start scripts and worker client. |
| ProjectX studio worker | `backend/projectX/app/*` | `services/studio-worker/app/*` | Missing | Restore as a first-class Studio engine, not deferred. |
| ProjectX static UI | `backend/projectX/static/*` | `services/studio-worker/static/*` | Missing | Preserve original direct API UI for fallback/debugging. |
| ProjectX scripts | `backend/projectX/scripts/*` | `services/studio-worker/scripts/*` | Missing | Restore scene-engine and frontend-growth verification scripts. |
| ProjectX tests | `backend/projectX/tests/*` | `services/studio-worker/tests/*` | Missing | Restore render/subtitle tests. |
| Learning/finalization scripts | `scripts/build_ig_learning_report.py`, `scripts/finalize_v5_job.py` | `scripts/*` | Missing | Restore operator scripts. |
```

- [ ] **Step 2: Link the ledger from `README.md`**

Add under the Docs section:

```markdown
- [Feature parity ledger](docs/FEATURE_PARITY_LEDGER.md)
```

- [ ] **Step 3: Verify**

Run:

```bash
test -f docs/FEATURE_PARITY_LEDGER.md && rg -n "Feature parity ledger" README.md
```

Expected: the ledger exists and README contains the new docs link.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/FEATURE_PARITY_LEDGER.md
git commit -m "docs: add feature parity ledger"
```

## Task 2: Restore Real Discovery Providers

**Files:**
- Create: `apps/web/lib/discovery/providers/linkedinProvider.ts`
- Create: `apps/web/lib/discovery/providers/redditProvider.ts`
- Create: `apps/web/lib/discovery/providers/webProvider.ts`
- Create: `apps/web/lib/discovery/providers/xProvider.ts`
- Create: `apps/web/lib/discovery/scoring.ts`
- Create: `apps/web/lib/discovery/sourcePreflight.ts`
- Modify: `apps/web/lib/discovery/scan.ts`
- Test: `apps/web/tests/discovery-scan.test.ts`

- [ ] **Step 1: Copy provider modules from `minicraft_parkour`**

Copy these files exactly first, then fix import paths if TypeScript requires it:

```bash
cp ../minicraft_parkour/lib/discovery/providers/linkedinProvider.ts apps/web/lib/discovery/providers/linkedinProvider.ts
cp ../minicraft_parkour/lib/discovery/providers/redditProvider.ts apps/web/lib/discovery/providers/redditProvider.ts
cp ../minicraft_parkour/lib/discovery/providers/webProvider.ts apps/web/lib/discovery/providers/webProvider.ts
cp ../minicraft_parkour/lib/discovery/providers/xProvider.ts apps/web/lib/discovery/providers/xProvider.ts
cp ../minicraft_parkour/lib/discovery/scoring.ts apps/web/lib/discovery/scoring.ts
cp ../minicraft_parkour/lib/discovery/sourcePreflight.ts apps/web/lib/discovery/sourcePreflight.ts
```

- [ ] **Step 2: Restore provider orchestration in `scan.ts`**

Replace the placeholder scan with the original provider orchestration from `../minicraft_parkour/lib/discovery/scan.ts`. Keep the target import root as `@/`.

- [ ] **Step 3: Add missing helper dependencies**

If imports fail, copy the missing helper files from `../minicraft_parkour/lib/_node/` and `../minicraft_parkour/lib/` into `apps/web/lib/` using the same relative paths.

- [ ] **Step 4: Run typecheck**

```bash
pnpm typecheck
```

Expected: TypeScript either passes or reports only missing imports from copied source modules. Resolve missing imports by copying the source helper rather than stubbing behavior.

- [ ] **Step 5: Verify scan behavior without provider keys**

```bash
pnpm --filter @parkourforge/web exec tsx -e "import('@/lib/discovery/scan').then(async m => console.log(JSON.stringify(await m.runDiscoveryScan(), null, 2)))"
```

Expected: scan returns a summary with Reddit attempted if enabled, and key-dependent providers marked disabled or returning key-specific errors. It must not always return every provider as disabled.

- [ ] **Step 6: Commit**

```bash
git add apps/web/lib/discovery apps/web/lib/_node apps/web/lib
git commit -m "feat: restore discovery providers"
```

## Task 3: Restore Manual Social Link Extraction and Script Generation

**Files:**
- Create: `apps/web/lib/apify.ts`
- Create: `apps/web/lib/socialExtract.ts`
- Create: `apps/web/lib/viralRewrite.ts`
- Modify: `apps/web/lib/socialTransform.ts`
- Create: `apps/web/app/api/linkedin/extract/route.ts`
- Create: `apps/web/app/api/linkedin/transform/route.ts`
- Modify: `apps/web/app/api/social/transform/route.ts`
- Modify: `apps/web/app/(dashboard)/studio/page.tsx`
- Test: `apps/web/tests/social-extract.test.ts`

- [ ] **Step 1: Copy social extraction and rewrite engines**

```bash
cp ../minicraft_parkour/lib/apify.ts apps/web/lib/apify.ts
cp ../minicraft_parkour/lib/socialExtract.ts apps/web/lib/socialExtract.ts
cp ../minicraft_parkour/lib/viralRewrite.ts apps/web/lib/viralRewrite.ts
cp ../minicraft_parkour/lib/socialTransform.ts apps/web/lib/socialTransform.ts
```

- [ ] **Step 2: Copy compatibility API routes**

```bash
mkdir -p apps/web/app/api/linkedin/extract apps/web/app/api/linkedin/transform
cp ../minicraft_parkour/app/api/linkedin/extract/route.ts apps/web/app/api/linkedin/extract/route.ts
cp ../minicraft_parkour/app/api/linkedin/transform/route.ts apps/web/app/api/linkedin/transform/route.ts
cp ../minicraft_parkour/app/api/social/transform/route.ts apps/web/app/api/social/transform/route.ts
```

- [ ] **Step 3: Add Studio source-url mode**

Add a source URL input to Studio that calls `/api/linkedin/extract`, then `/api/social/transform`, then fills the four variant cards with returned scripts. Keep the label generic: `LinkedIn, Reddit, X, or GitHub URL`.

- [ ] **Step 4: Verify URL extraction route validates unsupported URLs**

```bash
curl -sS -X POST http://localhost:3000/api/linkedin/extract \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/not-supported"}'
```

Expected: JSON error explaining supported LinkedIn, X/Twitter, Reddit, or GitHub links.

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib apps/web/app/api/linkedin apps/web/app/api/social apps/web/app/'(dashboard)'/studio/page.tsx
git commit -m "feat: restore social link to scripts workflow"
```

## Task 4: Restore Daily100 Production Queue

**Files:**
- Create: `apps/web/lib/productionQueue.ts`
- Create: `apps/web/lib/productionJobs.ts`
- Create: `apps/web/app/api/production/daily100/route.ts`
- Modify: `apps/web/lib/autoProduceClient.ts`
- Create: `apps/web/scripts/production-worker.ts`
- Modify: `package.json`
- Test: `apps/web/tests/production-queue.test.ts`

- [ ] **Step 1: Copy production queue and jobs**

```bash
cp ../minicraft_parkour/lib/productionQueue.ts apps/web/lib/productionQueue.ts
cp ../minicraft_parkour/lib/productionJobs.ts apps/web/lib/productionJobs.ts
mkdir -p apps/web/app/api/production/daily100
cp ../minicraft_parkour/app/api/production/daily100/route.ts apps/web/app/api/production/daily100/route.ts
cp ../minicraft_parkour/scripts/production-worker.ts apps/web/scripts/production-worker.ts
```

- [ ] **Step 2: Decide SQLite compatibility**

Run:

```bash
node -e "console.log(Boolean(process.getBuiltinModule?.('node:sqlite')))"
```

Expected: `true` means keep source implementation. If `false`, replace the database loader in `apps/web/lib/productionQueue.ts` with a project dependency such as `better-sqlite3` and add that dependency to `apps/web/package.json`.

- [ ] **Step 3: Restore real `runAutoProduce`**

Replace the dry-run body in `apps/web/lib/autoProduceClient.ts` with the source implementation from `../minicraft_parkour/lib/autoProduceClient.ts`. Keep any ParkourForge-specific company IDs that already exist.

- [ ] **Step 4: Add scripts**

Add root scripts:

```json
{
  "production:worker": "pnpm --filter @parkourforge/web exec tsx scripts/production-worker.ts",
  "production:daily100": "pnpm --filter @parkourforge/web exec tsx scripts/auto-produce.ts -- --limit=100 --variants=1 --quality=draft"
}
```

- [ ] **Step 5: Verify API compiles**

```bash
pnpm typecheck
pnpm build
```

Expected: both pass. If source imports missing helper modules, copy the real helper modules from `minicraft_parkour`; do not replace queue behavior with placeholders.

- [ ] **Step 6: Commit**

```bash
git add package.json apps/web/lib/productionQueue.ts apps/web/lib/productionJobs.ts apps/web/lib/autoProduceClient.ts apps/web/app/api/production apps/web/scripts/production-worker.ts
git commit -m "feat: restore daily100 production queue"
```

## Task 5: Add Production UI for Daily100

**Files:**
- Create: `apps/web/app/(dashboard)/production/page.tsx`
- Modify: `apps/web/components/layout/sidebar.tsx`
- Modify: `apps/web/stores/app-store.ts`
- Test: `apps/web/tests/e2e/production.spec.ts`

- [ ] **Step 1: Add sidebar navigation**

Add `Production` between `Discovery` and `Projects`, pointing to `/production`, with a fitting lucide icon such as `Factory` or `Gauge`.

- [ ] **Step 2: Create the page**

The page should call `GET /api/production/daily100` to load the latest job and `POST /api/production/daily100` for:

```ts
{ companyId, productionMode, targetVideos, batchSize, maxBatches, scanFirst, renderQuality }
{ action: "stop", jobId }
{ action: "pause-render", jobId }
{ action: "resume-render", jobId }
```

Render:
- target videos controls: 10, 25, 50, 100
- fast/quality mode
- draft/final render
- scan-first toggle
- start, stop, pause, resume buttons
- produced count, ready-to-post count, current batch, queue depths, failure summary, recent events

- [ ] **Step 3: Add Playwright route test**

Create `apps/web/tests/e2e/production.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("production page loads daily100 controls", async ({ page }) => {
  await page.goto("/production");
  await expect(page.getByRole("heading", { name: "Production" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Start/i })).toBeVisible();
  await expect(page.getByText(/Daily100/i)).toBeVisible();
});
```

- [ ] **Step 4: Run test**

```bash
pnpm test:e2e -- apps/web/tests/e2e/production.spec.ts
```

Expected: page loads and controls are visible.

- [ ] **Step 5: Commit**

```bash
git add apps/web/app/'(dashboard)'/production apps/web/components/layout/sidebar.tsx apps/web/stores/app-store.ts apps/web/tests/e2e/production.spec.ts
git commit -m "feat: add daily100 production console"
```

## Task 6: Restore History, Drive Upload, Publishing, and Performance

**Files:**
- Create: `apps/web/app/api/history/route.ts`
- Create: `apps/web/app/api/drive/upload/route.ts`
- Create: `apps/web/app/api/publishing/iphone/route.ts`
- Create: `apps/web/lib/googleDrive.ts`
- Create: `apps/web/lib/iphonePublishing.ts`
- Create: `apps/web/lib/scriptQuality.ts`
- Create: `apps/web/app/(dashboard)/discovery/performance/page.tsx`
- Create: `apps/web/scripts/analyze-performance.ts`

- [ ] **Step 1: Copy routes and libraries**

```bash
mkdir -p apps/web/app/api/history apps/web/app/api/drive/upload apps/web/app/api/publishing/iphone apps/web/app/'(dashboard)'/discovery/performance
cp ../minicraft_parkour/app/api/history/route.ts apps/web/app/api/history/route.ts
cp ../minicraft_parkour/app/api/drive/upload/route.ts apps/web/app/api/drive/upload/route.ts
cp ../minicraft_parkour/app/api/publishing/iphone/route.ts apps/web/app/api/publishing/iphone/route.ts
cp ../minicraft_parkour/lib/googleDrive.ts apps/web/lib/googleDrive.ts
cp ../minicraft_parkour/lib/iphonePublishing.ts apps/web/lib/iphonePublishing.ts
cp ../minicraft_parkour/lib/scriptQuality.ts apps/web/lib/scriptQuality.ts
cp ../minicraft_parkour/app/discovery/performance/page.tsx apps/web/app/'(dashboard)'/discovery/performance/page.tsx
cp ../minicraft_parkour/scripts/analyze-performance.ts apps/web/scripts/analyze-performance.ts
```

- [ ] **Step 2: Add route visibility**

Expose performance from the Discovery page as a tab or link. Do not hide it as an unreachable route.

- [ ] **Step 3: Add package dependencies if needed**

If `googleDrive.ts` imports Google APIs, add the same dependency from `minicraft_parkour/package.json` to `apps/web/package.json`.

- [ ] **Step 4: Verify**

```bash
pnpm typecheck
pnpm build
```

Expected: both pass.

- [ ] **Step 5: Commit**

```bash
git add apps/web/app/api/history apps/web/app/api/drive apps/web/app/api/publishing apps/web/app/'(dashboard)'/discovery/performance apps/web/lib apps/web/scripts/analyze-performance.ts apps/web/package.json pnpm-lock.yaml
git commit -m "feat: restore export and performance workflows"
```

## Task 7: Restore Auto-Minecraft1 ProjectX Studio Worker

**Files:**
- Create: `services/studio-worker/app/*`
- Create: `services/studio-worker/static/*`
- Create: `services/studio-worker/scripts/*`
- Create: `services/studio-worker/tests/*`
- Create: `services/studio-worker/requirements.txt`
- Modify: `package.json`
- Modify: `start.sh`
- Modify: `docs/LOCAL_SINGLE_MACHINE_SETUP.md`
- Test: `services/studio-worker/tests/test_render_pipeline_subtitles.py`

- [ ] **Step 1: Copy ProjectX app, static UI, scripts, and tests**

```bash
mkdir -p services/studio-worker
cp -R ../Auto-Minecraft1/backend/projectX/app services/studio-worker/app
cp -R ../Auto-Minecraft1/backend/projectX/static services/studio-worker/static
cp -R ../Auto-Minecraft1/backend/projectX/scripts services/studio-worker/scripts
cp -R ../Auto-Minecraft1/backend/projectX/tests services/studio-worker/tests
```

- [ ] **Step 2: Create Studio worker requirements**

Start with the existing video-worker requirements, then add ProjectX-only packages discovered by import errors. Create `services/studio-worker/requirements.txt`:

```text
fastapi
uvicorn[standard]
python-multipart
pydantic
requests
numpy
opencv-python
Pillow
moviepy
openai
anthropic
```

- [ ] **Step 3: Add root script**

Add to root `package.json`:

```json
{
  "studio-worker:dev": "cd services/studio-worker && ../../.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8790"
}
```

- [ ] **Step 4: Update `start.sh` modes**

Ensure `./start.sh studio` starts the Next.js app and `services/studio-worker` on `127.0.0.1:8790`, and `./start.sh full` starts web, video worker, and studio worker.

- [ ] **Step 5: Preserve ProjectX local-only runtime semantics**

Do not copy `../Auto-Minecraft1/backend/projectX/runtime/*` into git. Document the runtime secret file destinations in `docs/SECRETS_AND_ASSETS.md`:

```text
services/studio-worker/runtime/brave_search_api_key.txt
services/studio-worker/runtime/comfly_api_key.txt
services/studio-worker/runtime/fish_audio_api_key.txt
services/studio-worker/runtime/giphy_api_key.txt
services/studio-worker/runtime/pexels_api_key.txt
services/studio-worker/runtime/screenshotapi_token.txt
services/studio-worker/runtime/serpapi_api_key.txt
services/studio-worker/runtime/sub2api_gemini_api_key.txt
services/studio-worker/runtime/tenor_api_key.txt
services/studio-worker/runtime/vectorengine_api_key.txt
```

- [ ] **Step 6: Verify Studio worker boot**

```bash
pnpm studio-worker:dev
```

Expected: Uvicorn starts on `127.0.0.1:8790`. In a second terminal:

```bash
curl -sS http://127.0.0.1:8790/api/bootstrap
```

Expected: JSON bootstrap payload with background, voice, character, and recent job fields.

- [ ] **Step 7: Run ProjectX tests**

```bash
.venv/bin/python -m unittest discover -s services/studio-worker/tests
```

Expected: tests pass or fail only for missing optional provider secrets. Fix path assumptions before committing.

- [ ] **Step 8: Commit**

```bash
git add package.json start.sh docs/LOCAL_SINGLE_MACHINE_SETUP.md docs/SECRETS_AND_ASSETS.md services/studio-worker
git commit -m "feat: restore projectx studio worker"
```

## Task 8: Restore Studio Worker API Client and UI Surface

**Files:**
- Create: `apps/web/lib/studioWorkerApi.ts`
- Modify: `apps/web/app/(dashboard)/studio/page.tsx`
- Modify: `apps/web/app/(dashboard)/settings/page.tsx`
- Test: `apps/web/tests/e2e/studio-worker.spec.ts`

- [ ] **Step 1: Add Studio worker client**

Create `apps/web/lib/studioWorkerApi.ts`:

```ts
const STUDIO_WORKER_BASE =
  process.env.NEXT_PUBLIC_STUDIO_WORKER_BASE || "http://localhost:8790";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${STUDIO_WORKER_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.detail || body.error || body.message || `HTTP ${res.status}`);
  }
  return body as T;
}

export const studioWorkerApi = {
  baseUrl: STUDIO_WORKER_BASE,
  bootstrap: () => request<unknown>("/api/bootstrap"),
  scriptPlan: (payload: unknown) =>
    request<unknown>("/api/script/plan", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  scriptHooks: (payload: unknown) =>
    request<unknown>("/api/script/hooks", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  referencePlan: (payload: unknown) =>
    request<unknown>("/api/reference/plan", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  mediaPlan: (payload: unknown) =>
    request<unknown>("/api/media/plan", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  renderJob: (payload: unknown) =>
    request<unknown>("/api/render/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  renderJobStatus: (jobId: string) =>
    request<unknown>(`/api/render/jobs/${encodeURIComponent(jobId)}`),
  taskVideo: (taskId: string) =>
    `${STUDIO_WORKER_BASE}/api/tasks/${encodeURIComponent(taskId)}/final_video.mp4`,
};
```

- [ ] **Step 2: Add Studio mode selector**

In `apps/web/app/(dashboard)/studio/page.tsx`, add a segmented mode selector:
- `Remotion variants`
- `ProjectX Studio`

`ProjectX Studio` should expose topic/script/reference input, duration, style, ad brief fields, buttons for script plan, media plan, render job, and recent render status.

- [ ] **Step 3: Add diagnostics in Settings**

Settings should check both:
- `NEXT_PUBLIC_VIDEO_WORKER_BASE` default `http://localhost:8789`
- `NEXT_PUBLIC_STUDIO_WORKER_BASE` default `http://localhost:8790`

Show worker online/offline status with retry buttons.

- [ ] **Step 4: Add Playwright coverage**

Create `apps/web/tests/e2e/studio-worker.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("studio exposes projectx mode", async ({ page }) => {
  await page.goto("/studio");
  await expect(page.getByRole("button", { name: /ProjectX Studio/i })).toBeVisible();
});
```

- [ ] **Step 5: Commit**

```bash
git add apps/web/lib/studioWorkerApi.ts apps/web/app/'(dashboard)'/studio/page.tsx apps/web/app/'(dashboard)'/settings/page.tsx apps/web/tests/e2e/studio-worker.spec.ts
git commit -m "feat: expose projectx studio workflow"
```

## Task 9: Restore Auto-Minecraft1 Remote Worker and Windows Worker Parity

**Files:**
- Create: `workers/windows/*`
- Modify: `services/video-worker/app/main.py`
- Modify: `services/video-worker/tests/test_worker_remote.py`
- Modify: `docs/LOCAL_SINGLE_MACHINE_SETUP.md`
- Modify: `docs/FEATURE_PARITY_LEDGER.md`

- [ ] **Step 1: Copy Windows worker assets**

```bash
mkdir -p workers
cp -R ../Auto-Minecraft1/workers/windows workers/windows
```

- [ ] **Step 2: Verify remote worker endpoints exist**

Compare and preserve these `backend/codex-video/app/main.py` endpoints in `services/video-worker/app/main.py`:

```text
POST /api/worker/heartbeat
POST /api/worker/claim
POST /api/worker/jobs/{job_id}/progress
POST /api/worker/jobs/{job_id}/upload
GET  /api/worker/jobs/{job_id}/bundle
GET  /api/worker/jobs/{job_id}/source-original
GET  /api/worker/runtime-config
POST /api/worker/jobs/{job_id}/complete
POST /api/worker/jobs/{job_id}/fail
```

- [ ] **Step 3: Add remote worker tests**

Create `services/video-worker/tests/test_worker_remote.py` with tests that cover:
- heartbeat writes worker state
- unauthorized worker token is rejected when token is configured
- claim returns no job cleanly when queue is empty
- runtime-config returns configured pipeline roots without secret values

- [ ] **Step 4: Document Windows worker flow**

Add to `docs/LOCAL_SINGLE_MACHINE_SETUP.md`:

```markdown
## Optional Windows Worker

The Windows worker is restored from `Auto-Minecraft1/workers/windows`. Use it only when rendering needs to run on a separate Windows machine.

1. Configure the worker token and API base URL.
2. Run `workers/windows/install-worker.ps1`.
3. Start with `workers/windows/start-worker.bat`.
4. Confirm the Mac/local app sees heartbeats through `/api/worker/heartbeat`.
```

- [ ] **Step 5: Commit**

```bash
git add workers/windows services/video-worker/app/main.py services/video-worker/tests/test_worker_remote.py docs/LOCAL_SINGLE_MACHINE_SETUP.md docs/FEATURE_PARITY_LEDGER.md
git commit -m "feat: restore remote video worker support"
```

## Task 10: Restore Auto-Minecraft1 Operator Scripts and Vendor Pipeline Docs

**Files:**
- Create: `scripts/build_ig_learning_report.py`
- Create: `scripts/finalize_v5_job.py`
- Modify: `docs/POWER_FEATURES_RUNBOOK.md`
- Modify: `docs/FEATURE_PARITY_LEDGER.md`

- [ ] **Step 1: Copy operator scripts**

```bash
cp ../Auto-Minecraft1/scripts/build_ig_learning_report.py scripts/build_ig_learning_report.py
cp ../Auto-Minecraft1/scripts/finalize_v5_job.py scripts/finalize_v5_job.py
```

- [ ] **Step 2: Verify path assumptions**

Search copied scripts for old absolute paths:

```bash
rg -n "/Users/jfg|final2|Auto-Minecraft1|backend/codex-video|backend/projectX" scripts/build_ig_learning_report.py scripts/finalize_v5_job.py
```

Expected: any old path is replaced with a repo-root-relative path.

- [ ] **Step 3: Document vendor roots**

Add this section to `docs/POWER_FEATURES_RUNBOOK.md`:

````markdown
## Auto-Minecraft1 Vendor Pipelines

The restored Remix worker depends on these local vendor roots:

- `vendor/Minecraft`
- `vendor/proven-video`
- `vendor/replicate`
- `vendor/subtitle-tools`

The default environment variables are:

```text
MINECRAFT_PIPELINE_ROOT=vendor/Minecraft
PROVEN_PIPELINE_ROOT=vendor/proven-video
REPLICATE_ROOT=vendor/replicate
SUBTITLE_TOOLS_DIR=vendor/subtitle-tools
```
````

- [ ] **Step 4: Commit**

```bash
git add scripts/build_ig_learning_report.py scripts/finalize_v5_job.py docs/POWER_FEATURES_RUNBOOK.md docs/FEATURE_PARITY_LEDGER.md
git commit -m "feat: restore auto-minecraft operator scripts"
```

## Task 11: Verify Auto-Minecraft1 Worker Parity

**Files:**
- Modify: `docs/FEATURE_PARITY_LEDGER.md`
- Modify: `services/video-worker/tests/*`
- Modify: `docs/LOCAL_SINGLE_MACHINE_SETUP.md`

- [ ] **Step 1: Compare endpoint lists**

Run:

```bash
rg -n "@app\\.(get|post|delete|put|patch)" ../Auto-Minecraft1/backend/codex-video/app/main.py services/video-worker/app/main.py
```

Expected: every useful source endpoint exists in the target or is listed as intentionally deferred.

- [ ] **Step 2: Add parity notes to ledger**

For each missing worker endpoint, add one ledger row with target status `Missing` or `Deferred`. Do not leave unknown gaps.

- [ ] **Step 3: Add tests for critical worker behaviors**

Ensure Python tests cover:
- health/bootstrap
- upload intake
- Instagram URL intake normalization
- job create/retry/stop/delete
- artifact/download path safety
- subtitle burn path resolution

- [ ] **Step 4: Run worker tests**

```bash
pnpm test:python
```

Expected: all worker tests pass.

- [ ] **Step 5: Commit**

```bash
git add docs/FEATURE_PARITY_LEDGER.md docs/LOCAL_SINGLE_MACHINE_SETUP.md services/video-worker/tests
git commit -m "test: verify video worker parity"
```

## Task 12: End-to-End Verification Gates

**Files:**
- Modify: `package.json`
- Modify: `apps/web/tests/e2e/smoke.spec.ts`
- Create: `apps/web/tests/e2e/discovery-production.spec.ts`
- Create: `docs/POWER_FEATURES_RUNBOOK.md`

- [ ] **Step 1: Add stronger smoke tests**

Extend smoke coverage to include:
- `/studio`
- `/remix`
- `/discovery`
- `/production`
- `/projects`
- `/settings`
- `/api/discovery/queue`
- `/api/production/daily100`
- `http://127.0.0.1:8789/api/health` when video worker is running
- `http://127.0.0.1:8790/api/bootstrap` when studio worker is running

- [ ] **Step 2: Add runbook**

Create `docs/POWER_FEATURES_RUNBOOK.md` documenting:
- how to configure provider keys
- how to run a scan
- how to paste a LinkedIn/Reddit/X/GitHub URL
- how to start Daily100
- how to run the production worker
- how to export to Drive
- how to verify the worker
- how to run ProjectX Studio worker
- how to run the optional Windows worker

- [ ] **Step 3: Run full local gates**

```bash
pnpm verify
pnpm test:e2e
```

Expected: all tests pass. If provider keys are absent, tests should assert disabled/friendly states rather than requiring live third-party calls.

- [ ] **Step 4: Commit**

```bash
git add package.json apps/web/tests docs/POWER_FEATURES_RUNBOOK.md
git commit -m "test: add power feature verification gates"
```

## Task 13: UI Polish Only After Parity

**Files:**
- Modify: `apps/web/app/(dashboard)/discovery/page.tsx`
- Modify: `apps/web/app/(dashboard)/studio/page.tsx`
- Modify: `apps/web/app/(dashboard)/projects/page.tsx`
- Modify: `apps/web/app/(dashboard)/settings/page.tsx`

- [ ] **Step 1: Improve Discovery UI around restored engines**

Add candidate detail drawers, score reasons, bridge plans, and actions:
- Generate scripts
- Render variants
- Add to Daily100
- Reject
- Save

- [ ] **Step 2: Improve Studio UI around restored URL extraction**

Add source modes:
- Manual script
- Topic
- LinkedIn/Reddit/X/GitHub URL
- Discovery candidate
- ProjectX topic/script/reference render

- [ ] **Step 3: Improve Projects library**

Show rendered metadata from queue/history, including caption, DM template, Drive status, publish score, ready-to-post, render FPS, and duplicate-risk metadata.

- [ ] **Step 4: Build Settings diagnostics**

Settings should show provider key status, worker health, FFmpeg status, background probe status, Drive config status, output folder paths, and local queue paths.

- [ ] **Step 5: Commit**

```bash
git add apps/web/app/'(dashboard)'
git commit -m "feat: polish power feature workflows"
```

## Self-Review

- Spec coverage: This plan restores the missing `minicraft_parkour` features the user called out, including Daily100, provider scanning, LinkedIn/Reddit/X/GitHub source extraction, social-to-script transform, production queue, Drive/publishing/history, and performance analysis. It also restores `Auto-Minecraft1` features directly: ProjectX Studio worker, codex-video worker parity, remote/Windows worker support, static debug tools, operator scripts, and vendor pipeline documentation.
- Placeholder scan: No task is marked as vague future work. ProjectX is restored as a first-class `services/studio-worker` engine rather than being deferred.
- Type consistency: The target app path is consistently `apps/web`; source imports should remain `@/` because the web app already uses that alias.
