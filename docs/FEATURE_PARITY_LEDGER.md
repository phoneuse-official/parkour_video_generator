# Feature Parity Ledger

ParkourForge should preserve powerful capabilities from both source repos. This ledger tracks what exists, what is restored, and what is intentionally deferred.

## minicraft_parkour

| Feature | Source Path | Target Path | Status | Notes |
| --- | --- | --- | --- | --- |
| Discovery provider scan | `lib/discovery/providers/*` | `apps/web/lib/discovery/providers/*` | Restored | Reddit, X, LinkedIn, and web providers copied with scan orchestration. |
| Discovery scoring/preflight | `lib/discovery/scoring.ts`, `lib/discovery/sourcePreflight.ts` | `apps/web/lib/discovery/*` | Restored | Covered by `apps/web/tests/discovery-scan.test.ts`. |
| Daily100 production API | `app/api/production/daily100/route.ts` | `apps/web/app/api/production/daily100/route.ts` | Restored | Start/stop/pause/resume restored. |
| Production queue | `lib/productionQueue.ts`, `lib/productionJobs.ts` | `apps/web/lib/productionQueue.ts`, `apps/web/lib/productionJobs.ts` | Restored | SQLite queue restored; Node runtime supports `node:sqlite`. |
| Social extraction | `lib/socialExtract.ts`, `app/api/linkedin/extract/route.ts` | `apps/web/lib/socialExtract.ts`, `apps/web/app/api/linkedin/extract/route.ts` | Restored | Supports LinkedIn, X, Reddit, and GitHub URLs. |
| Social transform | `lib/socialTransform.ts`, `app/api/social/transform/route.ts` | `apps/web/lib/socialTransform.ts`, `apps/web/app/api/social/transform/route.ts` | Restored | Manual and discovery transform route restored. |
| Viral rewrite | `lib/viralRewrite.ts` | `apps/web/lib/viralRewrite.ts` | Restored | Source post to script variants restored. |
| History API | `app/api/history/route.ts`, `lib/history.ts` | `apps/web/app/api/history/route.ts`, `apps/web/lib/history.ts` | Restored | History route restored. |
| Google Drive upload | `app/api/drive/upload/route.ts`, `lib/googleDrive.ts` | `apps/web/app/api/drive/upload/route.ts`, `apps/web/lib/googleDrive.ts` | Restored | Export workflow restored with `googleapis`. |
| iPhone publishing queue | `app/api/publishing/iphone/route.ts`, `lib/iphonePublishing.ts` | `apps/web/app/api/publishing/iphone/route.ts`, `apps/web/lib/iphonePublishing.ts` | Restored | Drive/Sheets-backed local posting queue restored. |
| Performance analysis | `app/discovery/performance/page.tsx`, `scripts/analyze-performance.ts` | `apps/web/app/(dashboard)/discovery/performance/page.tsx`, `apps/web/scripts/analyze-performance.ts` | Restored | Dashboard page and analysis script restored. |
| Auto-produce and operator scripts | `scripts/*` | `apps/web/scripts/*` | Restored | All source scripts copied; root aliases added for common commands. |
| Production worker script | `scripts/production-worker.ts` | `apps/web/scripts/production-worker.ts` | Restored | Required for Daily100 batches. |

## Auto-Minecraft1

| Feature | Source Path | Target Path | Status | Notes |
| --- | --- | --- | --- | --- |
| FastAPI remix worker | `backend/codex-video/app/*` | `services/video-worker/app/*` | Restored | Endpoint file parity verified against source. |
| Static fix/editor UI | `backend/codex-video/static/*` | `services/video-worker/static/*` | Restored | Static file parity verified against source. |
| Batch variants | `backend/codex-video/app/pipeline.py` | `services/video-worker/app/pipeline.py` | Restored | Existing worker tests retained. |
| Quality loops and audits | `backend/codex-video/run_*.py` | `services/video-worker/run_*.py` | Restored | Operator scripts are present under `services/video-worker`. |
| Remote worker API | `backend/codex-video/app/main.py` worker endpoints | `services/video-worker/app/main.py` | Restored | Endpoint file parity verified against source. |
| Windows worker | `workers/windows/*` | `workers/windows/*` | Restored | Install/start scripts and worker client copied. |
| ProjectX studio worker | `backend/projectX/app/*` | `services/projectX/app/*` | Restored | Restored under existing `services/projectX` path and port 8790. |
| ProjectX static UI | `backend/projectX/static/*` | `services/projectX/static/*` | Restored | Direct ProjectX UI restored for fallback/debugging. |
| ProjectX scripts | `backend/projectX/scripts/*` | `services/projectX/scripts/*` | Restored | Scene-engine and frontend-growth verification scripts restored. |
| ProjectX tests | `backend/projectX/tests/*` | `services/projectX/tests/*` | Restored | `PYTHONPATH=services/projectX .venv/bin/python -m unittest discover -s services/projectX/tests` passes. |
| Learning/finalization scripts | `scripts/build_ig_learning_report.py`, `scripts/finalize_v5_job.py` | `scripts/*` | Restored | `finalize_v5_job.py` adapted to `services/video-worker`. |
