# Exclusive Queue Rebuild — Architecture Map

**Goal.** Retire the exclusive batch/workbook/slice layer (`dapitalClientBatch.ts` + VPS tick scheduler tasks + supply chunking + the operator's shell-script orchestration) and give dapital/cluely production the same operating model as the remix pipeline: **a resident worker claiming per-video jobs from a true job queue**, with jobs, phases, progress, resume, retry, pause — no batches, no workbooks, no supply slicing.

All paths relative to worktree root `/Users/abdullaababakre/Documents/Minecraft parkour/parkour_video_generator/.claude/worktrees/exclusive-worker-queue/` (`apps/web/` prefix implied for web files unless absolute).

---

## 1. Current-state map

### 1.1 Exclusive batch stack (the stack being replaced)

```
Browser (create/jobs pages)
  │  POST /api/clients/{clientId}/batch  (Idempotency-Key required)
  ▼
app/api/clients/[clientId]/batch/route.ts:43,68   ── proxy → VPS (PRODUCTION_WORKER_BASE_URL)
  ▼
lib/dapitalClientBatch.ts  (2,856 lines — the layer that dies)
  startClientBatchRun            :2615   idempotency, daily/active caps, inventory selection
  buildInventorySelection        :1236   workbook rows × ready artifacts × reservations
  reservedVariantIds             :1193   fail-closed reservation scan over all run dirs
  runExclusiveBatchSupply        :2460   chunk-of-3 paid script supply (transactions, flock)
  runExclusiveBatchRender        :2444   → spawns scripts/cli-render-batch.ts
  readClientBatchRun             :1896   status derived from scheduler task + exit-code receipts
  persistedSchedulerTaskForRun   :503    kind "exclusive-batch", resourceUnits 8, maxAttempts 1
  wrappedSchedulerCommand        :475    batch.log / exit-code.txt / completed-at.txt shell wrapper
  ── run dir: ${GENERATED_DIR}/history/exclusive-client-batches/{clientId}/{runId}/
     run.json, selection.json, selection.rendering.json, batch.log, exit-code.txt,
     completed-at.txt, results.json, script-supply/chunk-NNN.*, transaction-NNN-*/
  ▼
lib/vpsRenderScheduler.ts  (tick-driven, state file GENERATED_DIR/history/vps-render-scheduler.json)
  normalizeVpsSchedulerTaskEnvelope :108   exclusive → forced render-heavy / 8 units / 90|80 prio
  evaluateVpsSchedulerGate          :978   RAM/disk-82%/load/proc gates + exclusive-vs-unmanaged mutex :1026
  planVpsSchedulerStarts            :1518  VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES cap :1533
  tickVpsRenderScheduler            :1576  persist-before-systemd-run, receipt-based completion
  collectVpsResourceSnapshot        :1044  ps regex /lib\/dapitalClientBatch\.ts.*--run-(supply|batch)=/ :1074-1093
  ▼  systemd-run transient unit parkourforge-scheduled-<taskId>-a<n>-<nonce>
node --conditions=react-server --import tsx lib/dapitalClientBatch.ts --run-supply=|--run-batch=<runDir>
  ▼ (supply) scripts/run-script-generation-transaction.sh → scripts/generate-scripts.ts
  ▼ (render) scripts/cli-render-batch.ts --xlsx=<selection.json> --result-manifest=<results.json>
```

Tick driver: `deploy/systemd/parkourforge-render-scheduler.service` + `.timer` (OnUnitInactiveSec=15s; ExecStartPost chain: `artifacts:sync-remix --scheduled`, `artifacts:cover-jobs --limit 1`, `twelvelabs:samples`).

Script supply path (paid, chunked at 3 — `SCRIPT_SUPPLY_CHUNK_SIZE`, dapitalClientBatch.ts:202):
- `lib/scriptGeneration.ts` `generateCompanyScripts` :2456 — writer Claude (`claude-sonnet-5`, provider hard-pinned anthropic for dapital/cluely, :481-513), reviewer Luna (`gpt-5.6-luna` via OpenAI Responses, :1995-2007), golden angle assignment `lib/exclusiveGoldenCorpus.ts:229`, contract authoring `buildExclusiveVisualContract` (`lib/exclusiveVisualContract.ts`), cross-company hook/shingle dedup ledger `.local/script-ledger.json` (:1598).
- All-or-nothing append into workbook (`DAPITAL_SCRIPT_XLSX`/`CLUELY_SCRIPT_XLSX`, live values `/data/parkourforge/script-workbooks/*-master-v1.json` via `parkourforge-runtime.env:25-26` which overrides unit `Environment=` lines), SHA-pinned transactions under flock `apps/web/.local/.script-generation.lock`.
- **Known livelock at chunk>1** (script-gen report §5): hook-dedup gate rejects on 12,000-entry ledger the writer never sees; no retry guidance for hook clashes; deterministic golden briefs converge; all-or-nothing chunk + `persistLedgerOnlyWhenComplete` learns nothing; identical replay burns paid Sonnet+Luna calls forever. **Chunk=1 with per-accept ledger persistence dissolves it** — exactly what a per-job script phase gives.

Render path (`scripts/cli-render-batch.ts`, 2,120 lines): per-video loop :1409-2082 — contract preflight (server authority replaces workbook copy, :1441-1455) → cache/trust check :1480-1588 → single never-retried SSE `POST /api/generate` :1616-1656 → props audits :1658-1711 → Remotion muted render :1713 → ffmpeg audio mix/mux :1716 → composition audit :1732 → TL sampling :1758 → Twelve Labs final gate (neutral-bg re-render) :1781-1866 → artifact upsert + auto-repair (rounds=1 hardcoded :1104) :1867-1959 → publish gate + delivery :1960-2057 → quarantine-on-error :2059-2082.

UI/readers of the batch model:
- `components/jobs/exclusive-batches-panel.tsx` (polls `/api/clients/{id}/batch`, controls via `POST /api/scheduler {taskId: run.schedulerTaskId}`)
- `components/create/dapital-client-panel.tsx` (create/poll/download; `runStageLabel` regexes over `logTail` :181-229)
- `components/create/exclusive-run-list.tsx`, `components/create/exclusive-client-panel.tsx`
- `app/api/command-center/overview/route.ts:694-728` `buildExclusiveLane` (reads `listClientBatchRuns`; `failed` hardcoded 0)
- `app/api/clients/[clientId]/renders/route.ts:120` + `renders/download/route.ts:329` (tar streaming)
- `apps/web/scripts/vps-render-scheduler.ts:83-99` manual `enqueue-exclusive` CLI

### 1.2 Remix worker stack (the reference model)

```
Browser  → Next proxy (X-ParkourForge-Worker-Proxy-Token) → FastAPI (services/video-worker/app/main.py:912)
  GET /api/bootstrap         main.py:1733   jobs list (the UI feed)
  POST /api/jobs             main.py:3652   atomic create_jobs_with_debits (db.py:996)
  POST /api/jobs/{id}/retry|stop, /api/jobs/batch-action  main.py:3773-3791
  POST /api/worker/claim     lane-aware remote claim (X-Worker-Token)
  ▼
SQLite jobs table (db.py:82-121 + additive ALTER migrations :171-193)
  status QUEUED|PROCESSING|COMPLETED|FAILED|PAUSED; phase free-text; progress 0-100
  claim_next_queued_job(lane)  db.py:900-965   BEGIN IMMEDIATE + rowid FIFO + rowcount check
  lanes: master / variant / soft_ad / any — inferred from parent_job_id + project_mode
  ▼
Resident daemon lane threads (pipeline.py:5732-5756, CODEX_*_WORKERS env)
  queue_loop → pump_queue_once → process_queued_job :4069
  adaptive concurrency: _external_heavy_render_active :398-431 (ps patterns incl. cli-render-batch)
  resume: recover_stale_queue_jobs_once :4497, requeue_processing_jobs (db.py:850, CODEX_MAX_RESUME_ATTEMPTS=3,
  dead-letter + refund), _active_processes.json process-group liveness, PAUSED-vs-FAILED (job_was_paused :671)
  ▼
Completion → handle_job_completed (job_completion.py) → fire-and-forget POST /api/library/remix-sync
  → scheduler-tick sweep scripts/sync-remix-artifacts.ts → render_artifacts registry → Library
```

### 1.3 Shared authority layer (survives unchanged)

- `lib/renderArtifactStore.ts` — SQLite registry, `ready_to_post ⇒ qa_status='pass' AND gate_score≥85` enforced 3× (:214, :239, :283) + JS `materializeInput` :584; exclusive dapital/cluely additionally require lowercase-sha256 `contractDigest` (:127-146); file path is canonical identity, ids are aliases (:811-835); `invalidateRenderArtifactAuthorityByFilePath` :908; availability watcher :1132-1236; ready-lineage validation :1290-1363; rollback-compatible additive DDL only (:365-381).
- `lib/libraryRenders.ts` — exclusive day grouping `exday:<companyId>:<YYYY-MM-DD UTC>` (:139-144), server-side whole-group id resolution (:281-325); `lib/libraryGrouping.ts` groupKey = pipeline + deliveryBatchId; partial-remainder delivery (`skipDownloaded`, 409 semantics, `app/api/library/bundles/route.ts:55-97`).
- `lib/exclusiveReadyDelivery.ts` — `isExclusivePublishReady` = readyToPost ∧ pass ∧ ≥85 (:20-24).
- Deploy machinery: `scripts/deploy-vps.sh` idle proof :1061/:1282, `scripts/count_render_processes.py`, `scripts/vps-deploy-phase.sh` hardcoded unit lists, prefix drop-in guard `parkourforge-.service.d/90-parkourforge-deploy-guard.conf`, auto-discovered `parkourforge-video-worker-extra-*.service` namespace.

---

## 2. REUSE — exact modules/functions to lift

### 2.1 Render engine internals (`scripts/cli-render-batch.ts`)

Extract the per-video loop body (:1409-2082) into `renderOneExclusiveVideo(job)` — assessed LOW-to-MODERATE: strictly linear, no cross-item state, per-item try/catch already yields a self-contained `BatchResult`. Parameterize: `batchId`/`batchKey` (opaque caller string — used in 2 artifact upserts + TL sampling), `workDir`, injected `generatedPaths`/`artifactStore` modules (env-then-import ordering hoisted to init), results callback instead of `persistResults`.

Already-exported reusable helpers: `buildExclusiveGenerateRequest` :126, `rewriteGeneratedAssetUrls` :198, `buildAudioMixGraph` :242, `buildAudioWav`, `muxFinalVideo` :944, `renderMutedWithRetry` :634, `readSseUntilDone` :360 (node:http SSE, 30-min idle timeout), `requestExclusiveContractPreflight` :593, `requireExclusiveCachedAuthorityArtifacts` :512, `writeCompositionAudit` :797, `quarantineUnreadyRender` :1246, `isTrustedCachedCompositionAuditWithMedia` :1178, `requireExclusiveDeterministicRenderQa` :771, `parseExclusiveRenderConcurrency` :1033, `publishReadyBatchExitCode` :169, `resolveCoverSource` :984.

Order-sensitive invariants to preserve verbatim (render-engine report §3): (a) preflight before any paid POST; (b) exactly ONE generate POST, never retried; (c) `invalidateRenderArtifactAuthorityByFilePath` BEFORE quarantine/overwrite of `finalPath`; (d) props re-persisted before muted-props write; (e) WAV kept until after neutral-bg gate; (f) mux temp-name+rename; (g) fail-closed TL gate; (h) quarantine on every failure path.

Supporting libs reused as-is: `lib/exclusiveVisualContract.ts` (contract/authority/digest), `lib/exclusiveCompositionBinding.ts`, `lib/exclusiveMediaIntegrity.ts`, `lib/exclusiveBatchQuality.ts`, `lib/dapitalRenderQa.ts`, `lib/twelveLabsFinalGate.ts`, `lib/exclusiveTwelveLabsSampling.ts`, `scripts/repair-dapital-render.ts`, `lib/playbookBeatBroll.ts` (server-side moderation retries).

### 2.2 Script generation (per-job phase, count=1)

- `generateCompanyScripts` (`lib/scriptGeneration.ts:2456`) called with `count: 1, startNumber: N` — writer/reviewer loop, gates, golden assignment, ledger dedup all work at count=1, and ledger persists on accept (1/1 complete) — livelock dissolved.
- Keep: strict Anthropic transport schema :1751, gate sequence :2925-3092, Luna review retry whitelist :2011-2031, provenance minting (`lib/exclusiveScriptProvenance.ts`), golden corpus + assignment (`lib/exclusiveGoldenCorpus.ts:229`), ledger read/bound/persist (:1598, `boundExclusiveScriptLedgerEntries`), `partitionContiguousGeneratedScripts` :406 (trivially satisfied at count=1).
- Keep the flock (`apps/web/.local/.script-generation.lock`) around ledger append — concurrent exclusive jobs must serialize the paid-generation critical section.
- Retry-safety kernel from `dapitalClientBatch.ts` if any staged-transaction shape survives: `priorSupplyTransactionForSafeRetry` :2209, `validateCompletedSupplyMarker` :2269, `assertExclusiveSupplyProviderRetrySafe` (`lib/exclusiveSupplyTransaction.ts:533`), `writeExclusiveSupplyTextAtomic` :293. If the workbook dies (recommended, §5 Q2), the transaction machinery shrinks to: ledger append under flock + provenance receipt on the job row.

### 2.3 Reusable batch-channel policy pieces (`lib/dapitalClientBatch.ts`)

`isExclusiveBatchClientId` :352, `defaultClientBatchParams`/`envDefaultsFor`/`serverRenderConcurrency` :364-391 (server-owned param policy — browser never supplies paths), `parseRunProvenance` :603 (provenance receipt validation), output authority family `validatedManifestResults`/`isOwnedPublishedVariant`/`validatePublishedOutputFile`/`validatedContractDigest` :1433-1585, `writeJsonAtomic` :421, `slugifyAngle`/`buildVariantId` :1369-1379, rolling-24h `boundedProductionLimit` cap logic :2671-2677, `renderCliArgs`/`runInherited` invocation boundary :428-473.

### 2.4 Worker patterns (python `services/video-worker/app/`)

Transfer unchanged: `BEGIN IMMEDIATE` claim + rowid FIFO + rowcount check (db.py:900-965); `resume_attempts` cap + dead-letter (db.py:842-897); `_active_processes.json` process-group liveness + cross-process kill (pipeline.py:531-556); `updated_at` staleness requeue under `runtime/queue_worker.lock` flock (pipeline.py:476, :4497); PAUSED-vs-FAILED semantics (pipeline.py:666-686); `Waiting for slot`/`Worker claimed` phase conventions; `QUEUE_WAKE_EVENT` trigger pattern (:5716); adaptive shared-host concurrency `_external_heavy_render_active` (:398-431); proxy-token middleware (main.py:883-1028: "socket source and Host are routing facts, never authorization signals"); `batch-action` endpoint semantics (main.py:3791); atomic create (db.py:996).

Scheduler pieces reused as a library (not retired): admission-gate math `evaluateVpsSchedulerGate` (RAM ≥8GB, disk ≥30GB free, **disk used ≤82%**, load1, max render procs) — the resident worker should consult the same snapshot/gate before claiming; `collectVpsResourceSnapshot` :1044.

### 2.5 UI convergence points

`components/jobs/batch-status-rack.tsx` (already decoupled shared rack, :40-42); `buildRemixJobGroups`/`buildRemixJobDayGroups` (`components/create/remix-panel-model.ts:451-593`); `remix-variant-status-grid.tsx` status mapping; `lib/videoWorkerApi.ts` job client; i18n keys from commit 0614773.

---

## 3. RETIREMENT inventory

| Dying thing | Current dependents (must be rewired/removed) |
|---|---|
| **`lib/dapitalClientBatch.ts` orchestration core** — `startClientBatchRun`, `readClientBatchRun`, `listClientBatchRuns`, `runExclusiveBatchSupply`, `runExclusiveBatchRender`, `reservedVariantIds`, entire `parseStoredBatchRun` family, orphan reconcile :1841, CLI ps-scan discovery :2000, `--run-supply/--run-batch` entrypoint :2836 | `app/api/clients/[clientId]/batch/route.ts`; legacy `app/api/clients/dapital/batch/route.ts`; `renders/download/route.ts:9` (`readClientBatchRun` for `?runId=` tar); `command-center/overview/route.ts:697` (`buildExclusiveLane`); `scripts/vps-render-scheduler.ts:5,83-99`; **`lib/vpsRenderScheduler.ts:1074` textual ps-regex coupling** (breaks scheduler process accounting the moment the file is renamed); tests `tests/exclusive-client-batch.test.ts`, `tests/direct-execution.test.ts`, `tests/exclusive-supply-transaction.test.ts`, `tests/vps-render-scheduler.test.ts` |
| **On-disk run-dir format** `${GENERATED_DIR}/history/exclusive-client-batches/{clientId}/{runId}/` (run.json, selection*.json, batch.log, exit-code.txt, completed-at.txt, results.json, script-supply/*) | run readers above; `reservedVariantIds` inventory math; orphan-evidence checks; `hasTerminalStoredRunReceipt`. Keep dirs read-only for history until drained, then archive |
| **Scheduler `kind:"exclusive-batch"` machinery** — `normalizeVpsSchedulerTaskEnvelope` exclusive branch :120-134 + parse-time reapplication :504-507; exclusive/unmanaged mutex :1026-1032; `activeExclusiveBatchPids` regexes :1074-1093; per-tick exclusive cap :1532-1550; `enqueue-exclusive` CLI + uniqueKey scheme | scheduler state parser, gate, planner; command-center scheduler card (`command-center-dashboard.tsx:668-730`); `ExclusiveBatchesPanel` pause/resume/cancel via `POST /api/scheduler`. Scheduler itself survives for remix-sync/cover/TL ExecStartPost + growth/generic kinds |
| **Transient systemd-run units** `parkourforge-scheduled-exclusive-*` + completion receipts `<statePath>.receipts/` for exclusive tasks | scheduler `refreshRunningTasks`/`classifyVpsSchedulerAttempt` :1252-1447 (survive for other kinds) |
| **Workbooks as production source of truth** — `DAPITAL_SCRIPT_XLSX`/`CLUELY_SCRIPT_XLSX`, `/data/parkourforge/script-workbooks/*-master-v1.json`, append transactions, backups `script-workbook-backups/`, `readExclusiveScriptWorkbook`, xlsx column parsing, `readJsonExclusiveScripts` silent-contract-drop trap (`lib/exclusiveBatchWorkbook.ts:91`) | inventory selection; preflight hashes; `assertStoredRunSelectionBinding`; `generate-scripts.ts --append-to`; `parkourforge-runtime.env:25-26`; unit `Environment=` dead fallbacks (`parkourforge-web.service:32`); `scripts/vps-smoke.sh:460` live-env check; `EXCLUSIVE_SUPPLY_ONLY_COMPANIES` smoke handling |
| **Supply chunking** — `SCRIPT_SUPPLY_CHUNK_SIZE=3` :202, `planExclusiveSupplyChunks` :285, chunk pointers/markers, `run-script-generation-transaction.sh` bash wrapper, `recover-exclusive-supply-transaction.ts` (as batch-chunk recovery), the chunk>1 hook-dedup livelock | supply runner only; `mergeSupplySelectionRows`; two-phase `selection.rendering.json` flip |
| **Batch bookkeeping in cli-render-batch** — `parseArgs`, workbook read/start/limit slicing, `--result-manifest` persistResults, batch report files `batch-report-{clientId}-*.json`, SUMMARY/exit-code aggregation, fanout expansion :1364-1391 | wrapped scheduler shell (non-empty results.json check); renders route report listing (route.ts, top-8 reports); `hasCompleteOutputEvidence`. Fanout, if still wanted, becomes "create N jobs" |
| **Env knobs** — `EXCLUSIVE_ACTIVE_RUN_LIMIT_PER_CLIENT`, `EXCLUSIVE_BATCH_BASE_URL` (→ worker config), `VPS_SCHEDULER_MAX_EXCLUSIVE_BATCHES`, `VPS_SCHEDULER_BLOCK_EXCLUSIVE_BATCHES`, `EXCLUSIVE_SCRIPT_REQUEST_BATCH_SIZE` (chunk-shaped), `<ID>_SCRIPT_XLSX` | `.env.local` on VPS, `parkourforge-runtime.env`, smoke checks. Keep: `EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT`, `EXCLUSIVE_RENDER_CONCURRENCY`, `PARKOURFORGE_SKIP_FINAL_GATE`, `<ID>_COVER_IMAGE`/`_RENDER_DIR`, all `TWELVELABS_*`, writer/reviewer model envs |
| **UI panels** — `exclusive-batches-panel.tsx` (rackItems inference + scheduler-task controls), `dapital-client-panel.tsx` batch polling + `runStageLabel` logTail regexes :181-229, `exclusive-run-list.tsx`, "Waiting for VPS scheduler" strings | `global-jobs-overview.tsx` exclusive card expansion; jobs page; zh i18n strings (retarget, don't delete) |
| **Idempotency-Key request layer** `lib/exclusiveBatchRequestKey.ts` + `ExclusiveBatchRequestIdempotency` component | batch POST routes. Replace with job-create idempotency (worker-side atomic create; remix model has none beyond source claims — exclusive needs one, see §5 Q6) |
| **Operator shell-script orchestration** (manual `enqueue-exclusive`, ad-hoc CLI batch runs discovered via ps) | `listActiveCliClientBatchRuns` merge; `count_render_processes.py` pattern `lib/dapitalClientBatch\.ts.*--run-(supply|batch)=` (update, don't just delete — see §4.2) |

---

## 4. CONTRACTS the new system must honor

### 4.1 The 7/13 authority chain (non-negotiable)

1. Only `generate-scripts.ts`-authored contracts render: a dapital/cluely render item without a valid `qualityContract` hard-fails (`cli-render-batch.ts:1429-1431`). The job row must carry the contract minted by the script phase; there is no contract-less path.
2. The job-carried contract is an **admission ticket only** — the server preflight (`preflightOnly: true` POST /api/generate) returns `ExclusiveVisualContractAuthority` (`exclusive-contract-authority-v1` + canonical sha256 digest) which replaces it as the sole render/cache/audit authority (:1441-1455); digest re-checked against generation props and cached sidecars.
3. Provenance: `exclusive-script-provenance-v1` (writer `anthropic-messages` receipt, reviewer `openai-responses` with `pass===true`, HTTPS exact origins) must be minted at generation and must match **currently env-resolved** models/origins at render time (`exclusiveProductionInventory.ts:154`) — changing `EXCLUSIVE_SCRIPT_*_MODEL` or base URLs invalidates unrendered jobs; the rebuild must surface this as a job-fail reason, not silently re-author.
4. Artifact invariants: `ready_to_post ⇒ pass ∧ score≥85` (+ contractDigest for dapital/cluely), enforced by CHECK + triggers + `materializeInput`; `invalidateRenderArtifactAuthorityByFilePath` before any final-path reuse; write only via `upsertRenderArtifact`/`insertRenderArtifactIfMissing`; respect `deploymentWriteGateMarker()`; additive rollback-compatible DDL only (never bump `PRAGMA user_version` past 2).
5. Paid-spend exactly-once: one generate POST per job attempt, never auto-retried (server may already be billing TTS/AI media); ledger append + provenance under the generation flock; broll hierarchy stays official→library→hook→AI-video (memory: e414a39 restoration, never AI-first); auto-repair rounds stay hard-capped at 1.

### 4.2 Deploy-guard visibility (ops report §1)

`deploy-vps.sh` idle proof = max over `workload.overall`, `queueSummary`, `scheduler` counts (including **paused**), per-lane running+waiting, `activeProductionJobs` — twice (:1061, :1282), plus `count_render_processes.py == 0`. The new queue MUST inflate at least one of those counters for every queued/processing/paused exclusive job, and drain to zero for deploys. Concretely: if exclusive jobs live in the video-worker jobs table, `queueSummary` counts them automatically; `buildExclusiveLane` must be re-sourced from the job feed (gaining a real `failed` count). `count_render_processes.py` patterns must match the new per-job render subprocess names (they already match `cli-render-batch` and generic remotion/ffmpeg; the retired `--run-supply/--run-batch` pattern gets replaced, and the same update must land in `vpsRenderScheduler.ts:1074-1093` and the python worker's `CODEX_VARIANT_SHARED_BUSY_PATTERNS`).

Systemd: any new resident unit must be `parkourforge-*` (inherits the prefix deploy guard fail-closed); prefer the `parkourforge-video-worker-extra-*.service` namespace for auto-discovery in backup/stop/start/smoke — otherwise touch every hardcoded list (`deploy-vps.sh:1216,1255,1345-1372`; `vps-deploy-phase.sh:312,450-478,511+`; `vps-deploy-finalizer.sh:176`; `vps-smoke.sh:74,86`). Env loading order: `/opt/parkourforge/.env.local` then `parkourforge-runtime.env`; never re-declare runtime.env keys via `Environment=`.

### 4.3 Artifact & delivery grouping

- Artifact identity: `id = exclusive:<company>:<variantId>`, `groupId = exclusive:<company>`, final path must be canonical `<RENDER_DIR>/<companyId>-<variantId>.mp4` (`hasCanonicalExclusiveRenderPath`, renderArtifactStore.ts:1246) or ready-authority silently fails.
- `batchId` remains required for Library day-cards: `exday:<companyId>:<UTC-day>` grouping keys off `Boolean(batchId)` + `updatedAt` (`libraryRenders.ts:139-144, 211-216`); the new system must stamp a batchId-shaped string per job (recommend `<company>:queue:<jobId>` or a day-scoped id) or day cards vanish. `deliveryRootId` semantics: top-up/repair inherits the original delivery's id; null falls back to batch id.
- Repair lineage: `-repairN` naming, parent `supersededBy` acknowledgment, same contractDigest, depth ≤64 (:1290).
- Never ffmpeg/import work in a Library HTTP request path; sweeps run in the scheduler-tick singleton.
- Download tar route safety properties (O_NOFOLLOW, identity re-check, 8GiB cap) carry over to any job-scoped download.

### 4.4 Speed-mode & gate knobs

`PARKOURFORGE_SKIP_FINAL_GATE=1` must keep meaning: skip neutral-bg QA render + TL gate, deliver unscored, relax cache-trust (`speedDeterministicReady`) and completion evidence, exclude auto-repair (scoreless repair loop guard, cli-render-batch.ts:1896-1899), success = not-failed. `TWELVELABS_GATE_NEUTRAL_BG=0` gates the delivered file. Normal mode fails closed on any TL outage. Publish bands: pass ships ready, **repair band ships as reviewable deliverable** (scores swing ±30), fail/unscored hard-quarantine. Overnight-launch memory: gates may be operator-relaxed ("两道都放") — keep both knobs operable per-job-batch, not compile-time.

### 4.5 Moderation retries & provider budgets

Server-side, inside /api/generate: `PLAYBOOK_CONTRACT_MODERATION_MAX_ATTEMPTS` (default 6) for contract-bound AI lines; riders from attempt ≥2; moderation never trips the relay breaker; contract-bound lines bypass an open AI-broll circuit breaker (`playbookBeatBroll.ts:303-489`). The rebuild must not add a client-side retry around the generate POST that would multiply these. Script phase keeps writer budget (2 attempts + top-up + truncation fallback), Luna transient-retry whitelist (4 attempts — 2026-07-25 incident), provider failure circuit (3), timeout-never-retried billing rule.

### 4.6 Daily limits & concurrency

`EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT` (rolling 24h Σ of requested videos, default 10,000 = operator "effectively unbounded" — never re-throttle per openai-budget memory) enforced at job creation. Render concurrency clamp 1-4 (`EXCLUSIVE_RENDER_CONCURRENCY`). Host admission: respect the 82% disk gate + RAM/load thresholds before claiming (reuse `evaluateVpsSchedulerGate` math); exclusive render is whole-box-heavy — default one concurrent exclusive render job, env-raisable, and it must yield to (or share via the adaptive-cap pattern with) remix lanes on the same VPS.

---

## 5. Open design questions (with recommendations)

**Q1. Where does the job queue live — python video-worker jobs table, or a new Node-side queue?**
*Recommendation: extend the python video-worker's jobs table and claim machinery; execution stays in Node.* Add additive columns (`pipeline TEXT` discriminator, `company_id`, `script_json`, `contract_json`, `provenance_json`, `qa_status/gate_score` mirrors, `batch_day_key`) via the existing ALTER-loop pattern (db.py:171-193), an `exclusive` lane predicate in `claim_next_queued_job` (pipeline: master predicate must add `AND pipeline != 'exclusive'` to avoid collision), and `CODEX_EXCLUSIVE_WORKERS` (default 1). The lane thread spawns one Node subprocess per job: `node --conditions=react-server --import tsx scripts/render-one-exclusive.ts --job=<id>` reporting phase/progress back over the existing worker HTTP surface. This buys the entire UX for free — bootstrap feed, batch-action pause/stop/retry, resume_attempts/dead-letter, `_active_processes.json` kill/liveness, queueSummary deploy visibility — at the cost of a python↔node hop that the remote-worker endpoints already model. A parallel Node-only queue would duplicate all of that and add a second deploy-guard integration.

**Q2. Does the workbook survive?**
*Recommendation: retire it as source of truth; job row carries script+contract+provenance.* The ledger (dedup) and golden corpus (briefs) remain the only cross-job generation state. Script numbers still need contiguity for golden assignment: replace "workbook max+1" with a per-company counter (small table or the ledger file) allocated under the generation flock. Keep existing workbooks read-only as historical import: a one-shot migration turns remaining producible rows into queued jobs (preserving their contracts), after which `*_SCRIPT_XLSX` env and runtime.env entries are deleted. This also kills the `readJsonExclusiveScripts` silent-contract-drop trap.

**Q3. One job per video, or job = script+render phases together?**
*Recommendation: one job per video with two phases in sequence: `Script authoring` → render phases.* Chunk=1 script generation dissolves the hook-dedup livelock (script-gen §5) provided the ledger persists per accept (it does at count=1). Phase strings should mirror the render lifecycle: `Waiting for slot` → `Worker claimed` → `Script authoring` → `Contract preflight` → `Generating media` (SSE progress stages mapped to %) → `Rendering` → `Audio mix` → `QA gate` → `Repair` → `Ready to post` / `Delivered unscored` (speed mode). Resume rule: a job that dies after the generate POST resumes at the cache-trust check (`isTrustedCachedCompositionAuditWithMedia`) — trusted output short-circuits to done; untrusted invalidates+quarantines and, because the generate POST is never auto-retried, the job **fails** for human retry rather than silently re-spending. Human retry = fresh attempt = new spend, matching today's semantics.

**Q4. What happens to the VPS tick scheduler?**
*Recommendation: keep it, stripped.* It still drives remix artifact sync, cover jobs, TL samples (ExecStartPost chain) and growth/generic kinds. Remove the exclusive-batch normalization branch, mutex, per-tick cap, ps regexes, and `enqueue-exclusive`. The admission-gate function is refactored into a shared lib consumed by both the tick scheduler and the exclusive lane's claim check. Scheduler card in command-center shrinks accordingly.

**Q5. How do Library day-cards keep working without batchIds?**
*Recommendation: stamp `batch_id = <company>:queue:<UTC-day>` on each job's artifacts at upsert.* `exdayKey` derives from `updatedAt` + `Boolean(batchId)`, so any non-empty batchId per job suffices; a day-scoped batchId additionally keeps the non-day fallback resolution (`listAllArtifactIdsForGroup` by `batchId: groupId`) meaningful. Reconcile the local-vs-UTC day discrepancy by keeping exclusive day grouping UTC everywhere (jobs UI included) — hand-overs are per UTC day by operator convention.

**Q6. Job-creation idempotency — keep the Idempotency-Key contract?**
*Recommendation: yes, simplified.* Replace the run-level `Idempotency-Key` + orphan-reconcile machinery with a `request_key` column + unique index on the jobs table: same key returns the same job set; no evidence-gated resubmission needed because the worker's staleness-requeue/dead-letter owns recovery. The remix `create_jobs_with_debits` transaction is the insertion point.

**Q7. UI: per-client panels vs unified jobs view?**
*Recommendation: unified.* `ExclusiveBatchesPanel` + `dapital-client-panel` polling die; exclusive jobs render through the remix job components (`batch-status-rack`, day groups, variant grid) filtered by `pipeline === "exclusive"`, with `company_id` as the group label. Real per-job PROCESSING % replaces the synthetic single running slot and logTail regex stage inference. Keep `GET /api/clients` for the create-page lane roster and the renders/tar download routes (re-keyed from runId to jobId set or day key). Downloads keep going through Library day-cards (partial-remainder flow already shipped, 41718e8).

**Q8. Inventory/reservation model?**
*Recommendation: it disappears.* "Available scripts" was workbook-supply accounting; with per-job authoring there is no pre-produced inventory to reserve. Duplicate-spend protection moves to: (a) unique variantId per job (allocator under flock), (b) `render_artifacts` ready-set check at job creation (don't create a job for an already-ready variantId), (c) source-claim-style unique index if re-creation must be blocked. `getClientBatchInventory`/`reservedVariantIds` and the 409 `EXCLUSIVE_INVENTORY_SHORTAGE` contract retire with the batch API.

**Q9. Migration/rollout sequencing?**
*Recommendation:* (1) land worker schema + lane + Node per-job CLI behind `CODEX_EXCLUSIVE_WORKERS=0`; (2) extract `renderOneExclusiveVideo` and prove parity by running one job against a staging GENERATED_DIR; (3) update `count_render_processes.py` + scheduler/worker ps patterns in the same release; (4) drain all batch runs to terminal receipts (deploy guard enforces this anyway); (5) flip UI + overview lane sourcing; (6) migrate residual workbook rows to jobs; (7) delete batch routes/panels/scheduler branches; (8) archive run dirs. Deploy each step through the normal idle-guard flow — the guard cannot be dodged (vps-queue-hold memory) and stop() destroys transient units, which is fine because the resident lane persists jobs, not processes.

---

## 6. Design amendments (post-review)

Four adversarial reviews (invariants, ops-deploy, throughput-ux, alternatives) ran against this map. The Q1 substrate decision **stands** — python jobs table, bootstrap feed, batch-action surface, and `queueSummary` deploy visibility are the battle-tested 60% a Node-only queue would badly duplicate, and the tick-scheduler alternative is disqualified outright (scheduler idle proof counts *paused* tasks, so a per-video scheduler queue makes deploys impossible; scheduler resume = re-run-from-scratch = re-spend). The following amendments are **decisions**, superseding the conflicting text above.

### A1. Execution seam: resident Node claimer over the remote-worker HTTP protocol (amends Q1)

The python-lane-thread-spawns-Node-subprocess design is **dropped**. The exclusive worker is a resident Node process (one `parkourforge-*` unit) that claims via the already-shipped remote-worker surface: `POST /api/worker/claim` (new `exclusive` lane, skipping `_ensure_worker_source_original`), `/progress`, `/heartbeat`, `/complete`, `/fail`. Python never spawns, kills, or reasons about Node processes; `_active_processes.json` coupling, subprocess env plumbing, and the two-retry-brains seam are deleted in one move. Stop/pause is signaled through the progress channel: a stopped/paused job rejects progress posts (A4) and the Node worker aborts its current phase on rejection. Rationale: the original hybrid put the runtime boundary through the single most dangerous invariant in the system — exactly-once paid spend under an auto-requeue regime tuned for retriable remix jobs.

### A2. Spend-safety: durable spend-intent + resumable script phase (amends Q3, §2.2)

1. **Pre-POST spend marker.** Before the generate POST, the worker writes a durable `generate_post_intent` marker onto the job row (via `/progress` payload). On resume: marker present + no trusted cached sidecar → fail closed for human retry; marker absent → the POST was never sent and the render phase may proceed. Crash-before-POST no longer burns jobs; crash-after-POST is decidable instead of inferred.
2. **Script phase is resumable, not replayable.** The accepted script/contract/provenance must be persisted to the job row **before or atomically with** the ledger append (single critical section under the generation lock), and the ledger append must be idempotent per job (keyed by variantId). A crash between ledger append and job-row persist must not leave a ghost hook that Jaccard-rejects the job's own retry into dead-letter.
3. **Free phases re-run on resume.** Q3's resume rule is amended: only the generate POST is unrepeatable. A job holding a valid >5MB `finalPath` with digest-verified props but no gate sidecar (killed between mux-rename and sidecar persist) **re-runs the TL gate from persisted artifacts** (`requireExclusiveCachedAuthorityArtifacts`) instead of invalidate+quarantine+fail. Routine worker restarts must not convert fully-paid renders into burned spend.

### A3. Exclusive jobs are never auto-requeued to QUEUED (amends §2.4)

`requeue_processing_jobs` / `recover_stale_queue_jobs_once` must special-case `pipeline='exclusive'`: a stale exclusive PROCESSING job goes to **FAILED** ("worker lost — human retry"), never back to QUEUED. `CODEX_MAX_RESUME_ATTEMPTS` auto-rerun semantics are remix-only. Additionally, the 60-minute `updated_at`-only requeue path must gain a liveness check for all lanes (it currently never consults process liveness), and the Node worker must heartbeat `updated_at` via `/heartbeat` independently of render progress so a broken progress channel doesn't present as staleness. Human retry of a FAILED exclusive job consults the A2 spend marker before any new POST, and the server-side per-variantId generation lock (`app/api/generate/route.ts:1214`) plus a retry cooldown guard against a live orphaned generation still spending on the same variantId.

### A4. Lane predicates and the progress endpoint (amends Q1, §2.4)

- `AND pipeline != 'exclusive'` lands in the **master AND `any`** branches of `claim_next_queued_job` — `/api/worker/claim` defaults to `any`, and an unguarded remote remix worker would claim an exclusive job and fail it at source-download.
- `POST /api/worker/jobs/{id}/progress` accepts updates **only when current status is PROCESSING** — the existing unconditional `status='PROCESSING'` overwrite resurrects PAUSED/FAILED/COMPLETED rows from straggler posts. Progress narration stops being written to `error_message`. The Node worker throttles progress posts to ≥500ms.

### A5. Deploy-guard closes two holes before exclusive lands (amends §4.2)

1. **Paused counts.** The idle-proof jq reads only `.queueSummary.processing + .queued`; `.paused` is counted only for scheduler tasks. The rebuild retires today's two paused-exclusive visibility sources, so the deploy jq must add `.queueSummary.paused` (and the new exclusive lane counts paused into `waiting`). Ships with rollout step 3, not later.
2. **Degraded feed fails closed.** The overview's 2.5s worker-feed timeout silently yields empty jobs → all-zero queueSummary → false idle proof. The guard must hard-fail when `degradedSources` includes `remixWorker`, and `/api/bootstrap` gets a row cap/pruning before the jobs table absorbs 210/day.

### A6. Ledger concurrency and location (amends §2.2)

"Flock around ledger append" is insufficient (lost-update: concurrent jobs rebase on stale snapshots) and currently names a lock nothing surviving takes (`scriptGeneration.ts` has no internal locking — only the dying batch wrapper flocks). Decision: the generation lock **spans read → generate → validate → append** for the script phase — paid script generation is serialized across exclusive workers. This is acceptable (~seconds of ledger work vs minutes of render) and is the only option that also serializes the script-number allocator and dedup horizon. The ledger path must be resolved from a pinned root (webRoot), not `process.cwd()`.

### A7. Script-phase dedup actually has to converge (amends §1.1 "livelock dissolves" claim)

Count=1 fixes chunk-atomicity waste only; cross-job hook convergence survives (gate checks 12k entries, writer sees last 80; no retry guidance for hook clashes; attempt budget is exactly 2 at count=1; deterministic briefs replay byte-identically on retry). Required in the rebuild: (a) the clashing existing hook text is echoed into retry guidance; (b) the writer's avoid-window is theme/company-scoped rather than global-last-80; (c) hook-family seeding keys off script number, not attempt index (today every job's attempt 1 uses `hookStyles[0]` fleet-wide).

### A8. Throughput: the cap must be bidirectional and the default must clear 210/day (amends §4.6)

- `CODEX_EXCLUSIVE_WORKERS` default is **3** (env-clampable 1–4), not 1 — one job at a time with 1 video/job is a regression vs today's 4-way in-batch concurrency and cannot hit one video per 6.9 minutes.
- The exclusive worker re-checks the shared-host gate **between phases**, not only at claim time, and yields before entering its render-heavy phase when remix renders are active; the remix variant-lane throttle alone is one-way and phase-blind.
- The in-code default of `CODEX_VARIANT_SHARED_BUSY_PATTERNS` (pipeline.py) must gain the new CLI's pattern — not just the env var — and any production `.env.local` override of that env var must be audited at rollout, since deploys never touch it.

### A9. UI plumbing is real work, not free (amends Q7)

Required, in scope: `pipeline` + `company_id` fields on the `Job` type, bootstrap payload, and parsers; a company/day grouping branch (exclusive jobs have no `parentJobId` — the existing grouper degenerates them into 210 single-job cards); a rack-item builder from sibling exclusive jobs; and **UTC** day keys for exclusive day groups (`buildRemixJobDayGroups` uses local-timezone keys, which would split days against Library's `exday:` UTC grouping).

### A10. Rollout resequencing and untracked processes (amends Q9, §4.2)

- **Steps 2 and 3 swap**: ps-pattern updates (`count_render_processes.py`, scheduler regexes, python busy patterns) ship **before** any parity run — otherwise the parity subprocess is invisible to the idle proof and survives `maintenance_stop` into the write-gated maintenance window. Pattern updates are **additive**: legacy `--run-supply/--run-batch` patterns survive until step 8.
- The parity test needs a second Next instance whose GENERATED_DIR equals the CLI's staging dir (named outside `parkourforge-*`), and the parity checklist asserts **non-silent narration** — the audio mixer substitutes anullsrc silence on a GENERATED_DIR-world miss with only a console.warn, and no QA check catches it.
- Step 4 gains an explicit operator action: **enumerate and stop all `pf-*` transient units** (`pf-supply-cluely`, `pf-cluely-finisher`, `pf-convergence`) before the drain — they match nothing the deploy guard knows and would execute mixed old/new release code across the symlink flip.
- New-CLI scratch dirs reuse the `cli-render-batch-` temp prefix so `cleanup_vps_storage.py` reaping and the python busy pattern keep working for free.
- `GENERATED_DIR` must be **explicitly set in the exclusive worker unit's environment** — the "env-then-import hoisted to init" claim in §2.1 is wrong (static imports resolve `GENERATED_DIR` before `loadEnvFiles` runs; correctness rests entirely on spawn env), and a missing value silently reverts to the compiled-in default → the two-GENERATED_DIR-worlds incident class. `speedMode` is plumbed explicitly on every binding call — the process-env fallback would let a host-level env silently override the per-job knob (§4.4).
- Systemd config: the lane is configured via `/opt/parkourforge/.env.local` (never a drop-in — `install_units` wipes all drop-ins each deploy; never a runtime.env default — it loads after and would override the operator's host value). The worker tolerates ECONNREFUSED on its claim loop at boot (extras start before `parkourforge-web`).

### Noted risks (implementation-time, no design change)

- `verify-release-governance.sh:261` forbids deploy scripts grepping `cli-render-batch` — constrains how pattern updates are written.
- `vps-smoke.sh` extra-unit checks assume python video-worker clones; the Node claimer unit needs its own smoke stanza rather than the extra namespace, or the namespace checks need loosening.
- Bootstrap `SELECT *` latency growth at 210/day (mitigated by A5's row cap, monitor anyway).
- Overview `buildExclusiveLane` re-sourcing gains a real `failed` count — jobs-page and command-center copy must handle nonzero failures gracefully.

### Rejected attacks (reviewed and dismissed)

- SQLite write volume from sub-second progress: WAL + busy_timeout absorbs it; the problem was endpoint semantics (A4), not the DB.
- Per-video loop cross-item state: none found; §2.1's extraction assessment holds.
- `claim_next_queued_job` atomicity: BEGIN IMMEDIATE + rowcount check is sound as-is.
- Ledger persist-on-accept at count=1: holds (`shouldPersistExclusiveScriptLedger(1,1,·)=true`).
- Crash between artifact upsert and completion: safe — sidecar persists before upsert, resume short-circuits to done.
- Node-only queue (alternative 1): claim/resume/dead-letter are cheap to rebuild, but the UI feed, batch-action surface, proxy middleware, and deploy-guard integration are not; revisit only if exclusive lifecycle changes start forcing frequent python deploys.
- Tick-scheduler-per-video (alternative 2): disqualified — paused tasks block deploys forever, no phase model, pause=kill/resume=re-spend, JSON-state-file scale mismatch.
