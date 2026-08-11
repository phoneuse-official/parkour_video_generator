# Remix B-roll temporal region tracking

This layer cleans rectangular or UI-like source regions after the plan has
selected them. It moves crop edges inward only when the current frame contains
strong boundary evidence, stabilizes the result across adjacent frames, and
returns to the original plan whenever confidence is low.

It is not a general person/hair cutout model. Irregular subjects continue to
use the source-mask manifest contract in `remix-broll-source-masks.md`.

## Path to production

1. **Boundary detection — implemented.** Strong horizontal and vertical UI
   edges can remove a limited amount of rectangular background overhang.
2. **Temporal stability — implemented.** Forward/backward checked optical flow,
   previous-frame smoothing, plan-overlap checks, and scene-cut reset prevent
   frame-to-frame crop jitter.
3. **Negative exclusion — implemented.** Active creator/character regions and
   subtitle bands can trim an otherwise valid candidate. Circles, source cards,
   and externally masked regions are left unchanged.
4. **Safe operation — implemented.** Low-confidence candidates use the plan.
   Tracking is bounded to inward changes, emits debug metrics, defaults to
   shadow mode, and has an immediate environment rollback.
5. **Replay and canary acceptance — required before `apply` becomes the
   production default.** Run matched historical extraction jobs, review the
   rendered output, then promote gradually.

## Runtime controls

```dotenv
PROVEN_TEMPORAL_REGION_TRACKING=shadow
PROVEN_EXTRACTION_TEMPORAL_REGION_TRACKING=shadow
PROVEN_TEMPORAL_REGION_MIN_CONFIDENCE=0.60
PROVEN_TEMPORAL_REGION_MAX_INSET_RATIO=0.08
PROVEN_TEMPORAL_REGION_ANALYSIS_MAX_DIMENSION=720
```

`PROVEN_TEMPORAL_REGION_TRACKING` accepts:

- `off`: do not analyze or alter regions.
- `shadow`: calculate candidates and metrics, but render the original plan.
- `apply`: render candidates that pass all safety checks.

`PROVEN_EXTRACTION_TEMPORAL_REGION_TRACKING` overrides the global mode only
for the standalone source-B-roll extraction render. In `apply` mode the
renderer persists a per-frame plan and post-selection QA binds the exact plan
and video SHA-256 values; a later sidecar rewrite can no longer reuse an older
review verdict. Hash-bound hard-ad product windows opt out of refinement and
retain their reviewed crop geometry.

The analysis runs on a reduced-resolution copy while final crop coordinates are
mapped back to the source resolution. The source video itself is not
downscaled.

The compose debug report records mode, confidence settings, applied frames,
plan fallbacks, negative clamps, shadow candidates, and bounded candidate
samples.

## Promotion gates

Use at least 30 completed historical jobs covering UI panels, moving camera,
subtitles, creator overlays, short cuts, and textureless screens.

Build the set directly from the artifact registry instead of curating it by
hand:

```bash
python services/video-worker/run_build_broll_regression_set.py \
  --db /data/parkourforge/generated/history/render-artifacts.sqlite \
  --worker-db /data/parkourforge/runtime/video-worker/video-worker.sqlite \
  --artifact-root /data/parkourforge/generated \
  --target 30 \
  --require-replay-ready \
  --require-source-replay-ready \
  --output /data/parkourforge/generated/history/broll-regression-set.json
```

The selection order is exact extraction flags (`background_leak`,
`subtitle_leak`, and related types), unique Remix jobs in the Library
needs-attention view, then balanced historical semantic QA issue types.
The worker database link makes the manifest operational rather than just a
catalog: each selected row includes its source video, work directory, worker
status, and latest precise QA report. Both replay-ready switches should be used
on the worker host so the 30-case promotion run contains no dead paths.
Completed Remix jobs now attach their precise extraction QA snapshot to
artifact sync, preserving those exact flags in `gate_issues_json` and
`metadata_json.extractionGateIssues`.

Promote from `shadow` to a 5% `apply` canary only when all of these hold:

- zero new creator-identity or wrong-region leaks;
- no increase in missing-material or over-trim issues;
- candidate-to-plan IoU is at least `0.75` at p99 and never below `0.52`;
- temporal jitter is no worse than the plan and no visible one-frame crop
  pops remain;
- mean tracking overhead is at most 10 ms for one region at 720×1280, and
  end-to-end render time increases by at most 20%;
- all compositor and video-worker tests pass.

Review the 5% canary before moving to 25%, then review again before 100%.
Keep `shadow` metrics enabled for one full production cycle after promotion.

## Rollback

Set:

```dotenv
PROVEN_TEMPORAL_REGION_TRACKING=off
```

No plan regeneration or code rollback is required.
