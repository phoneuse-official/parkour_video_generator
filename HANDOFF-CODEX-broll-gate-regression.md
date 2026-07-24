# FOR CODEX — exclusive render pipeline is fully blocked (0/4 renders) after 1f9cb06

**Status: production render is DOWN for both dapital and cluely.** Every exclusive
render fails at a pre-render gate. No videos can be produced. Script generation,
TTS, relay, disk, and services are all healthy — only asset binding / b-roll is broken.

Found by canary on 2026-07-24 while preparing a 120+120 launch. **Launch was aborted**;
nothing shipped.

---

## Symptom

Four render attempts, four failures, two distinct errors:

**dapital (3 new-voice + 1 old-voice, all failed):**
```
deterministic render QA failed before render: line 2: Asset QA failed before render:
Dapital mid-video concept visual slot has no attached AI-generated horizontal B-roll.
Do not silently leave the middle with no B-roll. line 3: ... line 4
```
- raised at `apps/web/lib/brollAssetQa.ts:262` (severity `error` for dapital, `warning` for cluely)
- gate invoked at `apps/web/scripts/cli-render-batch.ts:1688` (`requireExclusiveDeterministicRenderQa`), **before** `renderMedia`

**cluely (3 new-voice, failed):**
```
generated composition is not bound to the current selection contract before render:
Line 11: Speed fallback clip cluely_official_raise_15m__wordmark_glass_math has no
deterministic semantic overlap with line 11.
```
- raised at `apps/web/lib/exclusiveCompositionBinding.ts:352`
- condition: `authority && contractLine.assetIds.length === 0 && contractLine.allowAiConcept === true && contractLine.slot === "concept_visual"` then requires `dapitalCandidateSemanticRelevance(...).keywordOverlap >= 1`
- gate invoked at `cli-render-batch.ts:1676`, also **before** render

## Root cause (as far as I got)

The two brands fail with different symptoms that share one origin: **mid-video
`concept_visual` slots are not getting a usable asset.**

- **dapital: the segment has NO b-roll at all.** `selectAssetForSlot`
  (`brollAssetQa.ts:165`) returns non-null whenever `assets.length > 0` for
  `concept_visual` (it falls through to `assets[0]`). It returned null ⇒ the
  asset list for those lines was **empty**. So nothing — AI or library — was attached.
- **cluely: an asset WAS attached** (an official wordmark clip, as a speed
  fallback) but the new semantic-overlap requirement rejects it, because a
  generic official clip shares no keywords with the spoken line.

Pre-1f9cb06 this path degraded gracefully — speed mode explicitly tolerated a
library clip or an empty ai-concept line. The new gates turn that degradation
into a hard, fail-closed error, so any run where AI b-roll doesn't materialize
now produces zero videos instead of slightly-weaker videos.

## Attribution — this is NOT the new script voice

An A/B settles it: an **old-voice** dapital script (restored from the
pre-tonight master backup) fails with the **identical** error under the same
conditions. The failures are asset-binding, not script content.

Supporting timeline:
- dapital last rendered successfully **2026-07-15** (129 dapital mp4s on disk; that batch was 3/3 `done`).
- `1f9cb06` ("Harden exclusive speed-mode delivery authority") deployed **2026-07-23**.
- **No dapital render has run between that deploy and tonight** — task #43
  ("Deploy foundation 1f9cb06 + canary") was never executed, so this regression
  shipped without a canary.

## What I already ruled out

| Checked | Result |
|---|---|
| AI relay health | healthy — review model 1–2s, image gen 21–34s HTTP 200, **zero** moderation blocks |
| Daily budget guards | `OPENAI_DAILY_IMAGE_LIMIT=0`, `OPENAI_DAILY_RESPONSES_LIMIT=0` (unlimited, as intended) |
| TTS | working (audio written during the failed runs) |
| Disk | 61% used, well under the 82% scheduler gate |
| Services | web / pf-scheduler / production-worker all active; `.env.local` intact after deploy |
| AI-video kill switch | `DAPITAL_AI_VIDEO_BROLL` unset ⇒ enabled by default |
| **Timeout / circuit-breaker tuning** | **tried and had NO effect** — see below |

I raised `DAPITAL_DYNAMIC_AI_BROLL_TIMEOUT_MS` 165s→300s,
`..._TIMEOUT_THRESHOLD` 2→6, `..._COOLDOWN_MS` 3min→30s,
`DAPITAL_AI_BROLL_MAX_RATIO` 0.35→0.5, `GENERATED_BROLL_MAX_ATTEMPTS`→8,
restarted web, re-ran. **Identical failure.** So it is not the
timeout/cooldown circuit breaker in `dapitalBeatBroll.ts`. **I have since
reverted these** so you debug against stock config.

## Repro

```bash
# on the VPS, with a contract-bearing script in the master workbook:
curl -s -X POST http://localhost:3000/api/clients/dapital/batch \
  -H "X-ParkourForge-Worker-Proxy-Token: $WORKER_PROXY_TOKEN" \
  -H "Idempotency-Key: repro-$(date +%s)" \
  -H 'Content-Type: application/json' -d '{"count":1}'
```
Fails in ~14 min at the pre-render gate. Failed run dirs (logs + selection +
contract digests preserved) under
`/data/parkourforge/generated/history/exclusive-client-batches/<brand>/`:
- `dapital-20260724T202235-64huhx` (3 new-voice)
- `dapital-20260724T210655-x4mzc5` (1 **old**-voice — the A/B)
- `cluely-20260724T202503-x2tkkv` (3 new-voice)

## Suggested directions (your call — you own this subsystem)

1. **Why is the dapital asset list empty for mid-video lines?** That is the
   primary bug; the QA gate is arguably correct to complain. Check whether the
   contract binding path still honours the official/library/hook/AI-video
   hierarchy (cf. `e414a39`, task #31) or whether concept_visual lines now end
   up with nothing bound.
2. **Should these gates be fail-closed in speed mode?** `PARKOURFORGE_SKIP_FINAL_GATE=1`
   used to unlock binding-audit tolerance (library clip *or* empty allowed on
   ai-concept lines). Both new gates ignore that, which converts a graceful
   degradation into total loss of output. If speed mode is meant to prioritise
   throughput, these two checks probably need to respect it.
3. **`dapitalCandidateSemanticRelevance` is being applied to cluely** fallbacks
   (`exclusiveCompositionBinding.ts:349`). Requiring keyword overlap from a
   generic official clip may be unsatisfiable by construction for cluely.

## Separate, smaller bug found the same night

The batch's **in-batch script supply stage is also broken**. A batch posted with
a shortage generates the scripts fine and appends them to the master, then dies:
```
Exclusive supply transaction receipt does not match the requested chunk.
flock exited 1
```
`apps/web/lib/exclusiveSupplyTransaction.ts:370` (`recoverExclusiveSupplyTransaction`
field/path equality check); `maxAttempts: 1` so one failure kills the run.
Workaround in use: pre-populate the master and post a render-only batch
(`available >= count` ⇒ no supply stage). Run dir:
`exclusive-client-batches/dapital/dapital-20260724T193314-cjy76o`.

## State left behind (safe / reversible)

- **Nothing was launched.** Queue is idle.
- Master workbooks **restored from backup** to their pre-tonight contents
  (dapital 19, cluely 240 — all **OLD-voice**). Backups kept at
  `/data/parkourforge/script-workbooks/*.preNewVoice-20260724T193048Z.bak`.
- ⚠️ **Those masters are old-voice.** The new edgier voice (`f2c2104`) is
  deployed and generates fine (dapital ~71% / cluely 68% acceptance); the
  masters must be regenerated with it before any launch, or the batch will
  ship the old bland voice.
- Env tuning reverted; `.env.local` backup at
  `/opt/parkourforge/.env.local.bak-broll-tune-20260724T213138Z`.
- VPS is on `f2c2104`, Vercel production is on `f2c2104`, both healthy.
