# Exclusive Queue Rebuild — Implementation Status

Date: 2026-07-28. State: all five workstreams landed in this worktree (uncommitted), cross-contract
checked, and verified end-to-end with a live python-server ↔ Node-client wire test. Everything is
flag-gated behind `CODEX_EXCLUSIVE_WORKERS` (unset/0 = legacy batch path, no behavior change except
the spec-mandated hardening listed under "Legacy-visible changes"). The legacy batch stack is NOT
retired — this release is purely additive (rollout steps 1–3 of map §Q9/A10).

---

## 1. What landed

### python-queue (`services/video-worker/app/`)
- Additive `jobs` columns: `pipeline`, `company_id`, `script_json`, `contract_json`,
  `provenance_json`, `batch_day_key`, `request_key`, `generate_post_intent` (+ partial unique index
  `(request_key, variant_index)`, index `(pipeline, status)`). NULL `pipeline` = remix.
- `POST /api/exclusive/jobs` (proxy surface): idempotent by `requestKey`, cross-company key reuse
  409, rolling-24h `EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT` (default 10,000) 429, rows created
  QUEUED / "Waiting for slot" / `credits_cost 0`.
- Worker surface: `claim` lane `"exclusive"` (skips remix source machinery; refuses to exceed
  `exclusive_worker_count()` concurrent PROCESSING; `laneClosed` when flag=0), hardened `/progress`
  (PROCESSING-only, 409 = stop/pause signal; persists script/contract/provenance, monotonic
  `generate_post_intent`, regex-validated `batchDayKey`; `message` never persisted), per-job
  `/heartbeat` (updated_at bump only), `/complete` (requires existing non-empty `finalPath`;
  idempotent on COMPLETED; 409 otherwise), `/fail` (PROCESSING→FAILED; terminal states ignored).
- A3: stale exclusive PROCESSING rows → FAILED "Worker lost — human retry" (both sweeps), never
  auto-requeued; 60-min sweep gained a liveness veto for all lanes; sweep UPDATEs re-check
  `updated_at < cutoff`. A4 lane guards: `master`/`any` claim predicates exclude exclusive rows.
- A5.2: `/api/bootstrap` row cap `CODEX_BOOTSTRAP_MAX_JOBS` (default 500; active rows always kept).

### node-worker (`apps/web/lib/exclusiveWorker*`, `scripts/exclusive-worker.ts`)
- Resident claimer daemon (A1): claim loop with host-admission gate (reuses
  `evaluateVpsSchedulerGate` math), duplicate-claim guard, 30s fleet+per-job heartbeats, SIGTERM
  drain, ECONNREFUSED boot tolerance, flag-off = exit 0.
- Script phase (A2.2/A6/Q2): single `exclusive-script-generation` lock spans read→generate→
  validate→append→job-row persist; per-company script-number allocator + per-job accept receipts
  (both idempotent per jobId); `generateCompanyScripts({count:1, perJobAuthoring:true})`; fails
  closed without approved contract + provenance (7/13 gate).
- Spend safety (A2.1/A2.3): `generatePostIntent:true` posted unthrottled immediately before the
  single generate POST; a claim arriving with the flag set refuses any new POST and passes
  `resumeHints.generatePostSent:true` into the render module's fail-closed resume fork.
- A8: bounded remix-yield re-check at the module's "Rendering" transition; A4: ≥500ms same-phase
  progress throttle, phase transitions always post; all requests deadline-bounded (30s).
- `package.json` script `worker:exclusive`.

### render-extract (`apps/web/lib/renderOneExclusiveVideo.ts` + slimmed `scripts/cli-render-batch.ts`)
- Per-video pipeline extracted verbatim (preflight → single never-retried generate POST → props
  audits → muted render → audio mix/mux → composition audit → TL sampling → TL gate → artifact
  upsert/auto-repair(≤1) → publish/delivery → quarantine-on-error), parameterized by
  `ExclusiveRenderJobInput` (explicit generatedDir/speedMode/gateNeutralBackground — no env reads
  in phase code except the two documented exceptions). Invariants (a)–(h) preserved, including
  invalidate-before-quarantine and the A2.3 resume rules (trusted cache short-circuits; paid
  artifacts + missing gate sidecar re-run free gates — with narration-audio verification before
  choosing that path; anything else fails closed = human retry = new spend).
- CLI keeps byte-identical args/manifests/reports/exit codes and re-exports every legacy symbol.

### ui-api (`types`, `videoWorkerApi`, `remix-panel-model`, `exclusive-job-queue-panel`, overview route, i18n)
- `Job`/`VideoJob` + parsers gain `pipeline`/`companyId`/`batchDayKey` (camel+snake tolerant).
- Exclusive jobs group by company + UTC day (`exclusive:<companyId>:<day>`, A9), render through the
  shared `BatchStatusRack` in the new `ExclusiveJobQueuePanel` (jobs page, above the legacy batches
  panel); rack `n` unique per rack; remix panel filters exclusive jobs out (no double render).
- Overview `buildExclusiveLane` re-sourced additively (legacy runs + job counts, paused→waiting,
  real `failed`); `buildRemixLane` excludes exclusive jobs (no double count); global `queueSummary`
  stays unfiltered (deploy-guard feed). zh i18n for all Q3 phase strings.

### ops-deploy (`deploy/systemd/`, `scripts/*.sh`, ps patterns, migration CLI)
- New unit `parkourforge-exclusive-worker.service` (parkourforge-* prefix guard, env order
  `.env.local`→runtime.env→tmpdir-ram.env, explicit GENERATED_DIR, enablement snapshot-preserved,
  never force-enabled). All hardcoded unit lists updated (deploy-vps, vps-deploy-phase,
  vps-deploy-finalizer, smoke); dedicated smoke stanza (flag-aware in every branch).
- A5: both idle proofs add `.queueSummary.paused` and hard-fail on `degradedSources` containing
  `remixWorker` (checked before trusting any zero).
- ps patterns (additive, A10): `scripts/render-one-exclusive.ts` + TMPDIR-agnostic
  `cli-render-batch-` in `count_render_processes.py`, `vpsRenderScheduler.ts`, and (applied this
  pass per the handoff note) python `_variant_busy_process_patterns()` in-code defaults — resident
  claimer deliberately unmatched everywhere.
- `scripts/migrate-workbook-to-jobs.ts` (rollout step 6 tool): dry-run ready; real runs hard-gated
  by `--confirm-seed-consumed` + a per-response seed-persistence probe (aborts on first seedless
  echo) because the python create endpoint does NOT yet consume the `seed` block.

### integration pass (this document's author)
- Applied `handoff-python-busy-pattern.md` into `pipeline.py` (+2 tests in
  `test_adaptive_variant_concurrency.py`: tmpfs-scratch child detected, resident claimer never).
- Live cross-language wire check (real uvicorn + real `createExclusiveWorkerHttp`): create/replay,
  claim parse (snake_case row), concurrency cap, top-level persist, monotonic spend marker,
  per-job heartbeat, complete+idempotency, 409-as-abort after complete and on pause (progress AND
  complete), fail→retry→requeue, empty-finalPath 400, malformed batchDayKey 400 — ALL PASS.

## 2. The wire contract (authoritative summary)

- Claim: `POST /api/worker/claim {workerId, lane:"exclusive"}` → `{ok, claimed, job?}` where `job`
  is the RAW snake_case row (`pipeline`, `company_id`, `script_json`, `contract_json`,
  `provenance_json`, `generate_post_intent`, `batch_day_key`, `work_dir`, …); flag=0 →
  `{claimed:false, laneClosed:true}`. Node parser tolerates camel too and hard-rejects
  non-exclusive rows.
- Progress: top-level `{workerId, phase?, progress?, script?, contract?, provenance?,
  generatePostIntent?: true, batchDayKey?: "YYYY-MM-DD"}`; 409 (also 404/410) =
  `ExclusiveJobAbortedError` = stop/pause; unknown fields are silently dropped by pydantic — any
  shape drift is a false durability ack, keep `ExclusiveProgressPost` in lockstep with
  `WorkerProgressRequest`.
- Heartbeat: fleet `POST /api/worker/heartbeat` (worker state only) + per-job
  `POST /api/worker/jobs/{id}/heartbeat {workerId}` (updated_at bump; what the staleness sweeps
  and batch-action guards consult).
- Complete/Fail: `{workerId, phase, finalPath}` (finalPath must exist non-empty; "Ready to post" /
  "Delivered unscored") / `{workerId, phase, error}`.
- Bootstrap job JSON is camelCase (`pipeline`, `companyId`, `batchDayKey`, `requestKey`,
  `generatePostIntent`, parsed `script`/`contract`/`provenance`); UI groups on
  `pipeline === "exclusive"`.
- Day keys: job row carries the bare UTC `YYYY-MM-DD`; artifacts are stamped
  `<companyId>:queue:<day>` (`exclusiveQueueBatchKey`) so Library `exday:` day-cards keep working.
- Phases: exactly the `EXCLUSIVE_JOB_PHASES` list (Q3) + python sentinels
  "Worker lost — human retry" / transient "Claimed by <workerId>".

## 3. Legacy-visible changes when the flag is OFF (all spec-mandated)

- A4 `/progress` hardening: PROCESSING-only (409 otherwise), narration never persisted to
  `error_message` — applies to remix workers too, by design.
- A3 60-min requeue sweep now consults local process liveness for all lanes (spares live jobs);
  sweep UPDATEs re-check staleness (strictly narrower).
- A5.2 bootstrap terminal-row cap (default 500; active rows always included).
- A5 deploy-guard: idle proofs count paused and fail closed on a degraded worker feed.
- Additive ps busy-patterns (supersets of the old match sets; `cli-render-batch-` also covers
  legacy CLI children under a relocated TMPDIR).
- A7 `scriptGeneration.ts` changes are keyed off `perJobAuthoring` (only the worker script phase
  passes it); the sole legacy caller (`scripts/generate-scripts.ts`) is byte-identical in behavior
  (seedOffset 0, global avoid window, no clash echo).
- `cli-render-batch.ts` refactor: same args/usage/manifests/exit codes; all previous exports
  re-exported.

## 4. Verification (this integration pass)

- `pnpm exec tsc --noEmit` (full apps/web): clean, exit 0.
- `python3 -m compileall services/video-worker/app`: clean.
- Python suite (uv run pytest tests/): **486 passed, 1 skipped, 107 subtests** (incl. 22 exclusive
  queue tests + 2 new busy-pattern tests).
- Node suites: exclusive-worker-{config,client,daemon,script-phase,authoring} 51/51;
  render-one-exclusive-video + cli-render-batch + exclusive-render-entrypoints +
  exclusive-job-grouping + migrate-workbook-to-jobs + vps-render-scheduler 99/99; flag-off
  regression (script-generation, exclusive-client-batch, exclusive-generation-lock,
  exclusive-supply-transaction, direct-execution, dapital-repair, i18n-coverage, video-worker-api,
  library-grouping) 82/82.
- `scripts/count_render_processes.py --self-test`: pass. `bash scripts/verify-release-governance.sh`:
  full pass, exit 0.
- Live wire check (§1, integration pass): ALL PASS.
- CLI usage smoke: unchanged output.

## 5. What remains (not executable from this tree)

1. **Rollout steps 3→8 on the VPS** (map Q9/A10, resequenced): deploy this release through the
   normal idle-guard flow; audit `/opt/parkourforge/.env.local` for a
   `CODEX_VARIANT_SHARED_BUSY_PATTERNS` override (must contain `cli-render-batch-`); operator
   enables the lane (`CODEX_EXCLUSIVE_WORKERS=<1-4>` in `.env.local`, then
   `systemctl enable --now parkourforge-exclusive-worker`).
2. **Parity run** (step 2, after patterns ship): one job against a staging GENERATED_DIR with a
   second Next instance; checklist must assert non-silent narration.
3. **Drain + stop `pf-*` transient units** (`pf-supply-cluely`, `pf-cluely-finisher`,
   `pf-convergence`) before any symlink flip; drain batch runs to terminal receipts.
4. **Workbook migration** (step 6): python must first consume the `seed` block of
   `POST /api/exclusive/jobs` (persist script/contract/provenance/variantId so the script phase is
   pre-satisfied); until then `migrate-workbook-to-jobs.ts` only runs `--dry-run` (real runs are
   double-guarded). Then delete `*_SCRIPT_XLSX` env + runtime.env entries.
5. **Retirement (steps 7–8)**: delete batch routes/panels/`dapitalClientBatch.ts` orchestration/
   scheduler exclusive-batch branches/legacy ps patterns; archive run dirs. The legacy stack
   currently coexists (batch UI panels still render below the new queue panel).
6. **Open policy/polish items**: repair-band verdict on resume currently fails closed
   (invalidate+quarantine) — operator may prefer delivering repair-band renders on resume; zh
   entries for "Worker lost — human retry" / "Paused by user" (English fallback today); POST
   /api/jobs//retry/batch-action responses remain unbounded (only /api/bootstrap capped); job
   retry resets `created_at`, over-counting the rolling-24h limit (conservative direction);
   `EXCLUSIVE_SCRIPT_NUMBER_FLOOR` must be set at migration time to clear the historical workbook
   max per company.
