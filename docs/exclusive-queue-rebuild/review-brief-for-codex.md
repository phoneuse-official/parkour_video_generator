# Review brief — exclusive job-queue rebuild (for Codex)

**Commits under review:** `98c5cf4` (the rebuild, 44 files) + `f1c845a` (deploy-guard
follow-up). Compare view: `git diff 41718e8...f1c845a` or
https://github.com/ViralProductLab/parkour_video_generator/compare/41718e8...f1c845a

**Status: this is LIVE in production** since 2026-07-29 (VPS release `f1c845a`,
`CODEX_EXCLUSIVE_WORKERS=1` in `/opt/parkourforge/.env.local`). One cluely job verified
end-to-end (`job_bf6f21fb` → `cluely-xlsx-1000-*.mp4`, 90.8MB, real audio -21.8dB mean,
artifact `exclusive:cluely:xlsx-1000-*`, batch `cluely:queue:2026-07-29`). The legacy
batch stack coexists untouched; flag off = legacy behavior (verified byte-identical CLI
output, 82-test flag-off regression suite).

## What this is

Replaces the exclusive batch/workbook/slice layer (dapitalClientBatch.ts orchestration,
scheduler `exclusive-batch` tasks, chunk-of-3 script supply) with per-video jobs:

- **Queue substrate**: python video-worker `jobs` table, additive columns (`pipeline`,
  `company_id`, `script_json`, `contract_json`, `provenance_json`, `batch_day_key`,
  `request_key`, `generate_post_intent`), new `exclusive` claim lane.
- **Execution**: resident Node claimer (`parkourforge-exclusive-worker.service`,
  `apps/web/scripts/exclusive-worker.ts`) claims over the remote-worker HTTP surface;
  python never spawns/kills Node. Per job: script authoring (`generateCompanyScripts`
  count=1 under a spanning generation lock) → render via `renderOneExclusiveVideo`
  (extracted from cli-render-batch.ts; legacy CLI now delegates to the same function).
- **Design record**: `architecture-map.md` in this directory — §6 amendments are the
  binding decisions (they came out of a 4-lens adversarial review). Implementation
  inventory + wire contract: `implementation-status.md`.

## Where your scrutiny is worth the most (ranked)

1. **`apps/web/lib/renderOneExclusiveVideo.ts` + the `cli-render-batch.ts` refactor.**
   The single-source-of-truth extraction of the per-video loop (was :1409-2082). Eight
   order-sensitive invariants documented in architecture-map §2.1 must hold verbatim
   (preflight-before-spend; exactly ONE never-retried generate POST;
   invalidate-authority-before-overwrite; fail-closed TL gate; quarantine on every
   failure path...). A line-by-line diff review already ran, but this is the highest
   blast-radius file in the repo — independent eyes wanted.
2. **Shared remix machinery edits** in `services/video-worker/app/{db,main,pipeline}.py`:
   lane guards (`pipeline != 'exclusive'` in master/any claim branches), the hardened
   `/progress` endpoint (PROCESSING-only; was an unconditional status overwrite), the
   liveness veto added to the 60-min staleness sweep, bootstrap row cap
   (`CODEX_BOOTSTRAP_MAX_JOBS=500`). These execute for REMIX jobs too — regression risk
   sits here, not in the new code paths.
3. **Spend-safety protocol**: `generate_post_intent` marker (worker persists via
   `/progress` BEFORE the generate POST; resume decides fail-closed vs proceed from
   marker + cached-sidecar trust). Exclusive jobs are never auto-requeued
   (stale PROCESSING → FAILED "Worker lost — human retry"). Check the marker
   monotonicity and the retry path in `main.py` + `exclusiveWorkerDaemon.ts`.
4. **A deliberate deviation I want your judgment on** (`f1c845a`): the adversarial
   review's A5.1 said the deploy idle-proof jq must count `.queueSummary.paused`. Landed
   that way, then it blocked a deploy by counting 28 operator-paused REMIX rows — the
   pause-the-queue deploy-window pattern died. I changed the guard to count paused only
   via the exclusive lane (`overview` route folds exclusive paused into lane `waiting`,
   picked up by the lanes term). Rationale in the commit message. If you think inert
   paused remix rows should still block deploys, overrule me.
5. **`scriptGeneration.ts` A7 changes** (dedup convergence: clash-hook echo in retry
   guidance, scoped avoid-window, number-seeded hook family) — gated on a
   `perJobAuthoring` option the legacy caller never passes; verify the legacy default
   path is truly untouched.

## Known open items — don't re-flag, they're tracked (implementation-status §5)

Workbook migration blocked on python consuming the `seed` block (migrate CLI is
dry-run-only until then); legacy retirement (routes/panels/scheduler branches/ps
patterns) deferred until soak; repair-band verdict on resume fails closed; zh strings
for 2 new phases; retry over-counts the rolling daily limit (conservative direction);
concurrency currently 1, design target 3.

## Verification already run (so you can target gaps instead)

Live python↔Node wire test (uvicorn + real client: idempotent create, claim parse,
concurrency cap, 409-as-abort, fail→retry→reclaim); full `tsc --noEmit`; python 486
tests; node 232 tests incl. flag-off regression; `verify-release-governance.sh` pass;
deploy smoke + one real production job end-to-end.
