# V1.0 Launch Notes

## Launch Position

`v1.0` is a controlled launch of the current `v1 precise` route, not a claim that the pipeline is fully stable on every repeat run.

- Release surface: `/Users/jfg/Desktop/final2/vendor/proven-video/run_v1_precise_pipeline.py`
- Required gate: final QA must return `pass=true`
- Wrapper entry: `/Users/jfg/Desktop/final2/vendor/proven-video/run_proven_pipeline.py`
- `v2 precise` remains experimental
- Whole-video final-QA repair loops and one-off final-touch loops are not part of the default `v1.0` route
- Full main-pipeline integration is postponed until post-`v1.0` optimization

## Stable Release Baseline

Current `v1.0` freeze assumptions:

- Director 1 planner: `temperature=0.3`
- Director 2 reviewer: `temperature=0.0`
- Segmented planner and segmented reviewer
- Adaptive review windows for longer videos
- Interval repair as the main exact-boundary repair stage
- Reviewer-authoritative repair application
- Final QA is mandatory before treating an output as publishable

Strongest current reference run:

- Sample: `DTfcyauDDND_original.mp4`
- Run tag: `DTfcy_intervalrepair_opt2_fresh`
- Total time: `717.532s`
- Final QA: `pass=true`, `overall_score=100`

Reference artifacts:

- `/Users/jfg/Desktop/final2/vendor/proven-video/.runtime/DTfcy_intervalrepair_opt2_fresh/DTfcyauDDND_original_DTfcy_intervalrepair_opt2_fresh_v1_precise_report.json`
- `/Users/jfg/Desktop/final2/vendor/proven-video/.runtime/final_qa_DTfcy_opt2_fresh/DTfcyauDDND_original_full_video_case_v4_precise_full_video_final_qa.json`

## Known Issues At V1.0 Launch

1. Gemini front-half variance still exists.
   Evidence: the same `DTfcyauDDND_original.mp4` sample passed in `opt2_fresh` but failed badly in `opt3_fresh`.
   Impact: the same input can still drift across runs.
   `v1.0` response: final QA is a hard release gate.

2. Interval repair can occasionally loosen a safe coarse background fix.
   Status: partially mitigated by the background-fix guardrail in `/Users/jfg/Desktop/final2/vendor/proven-video/pipeline_review_windows.py`.
   Remaining risk: the guardrail helps, but it has not yet been regression-tested across enough structures to remove the final QA gate.

3. Final-touch auto-repair after final QA is not stable enough.
   Evidence:
   - `opt3_guardrail` reduced a failure from `12` issues to `1` issue.
   - The experimental `v5 finaltouch` then regressed to `4` issues.
   `v1.0` response: do not enable final-touch auto-repair in the default route.

4. One known unresolved visual pattern remains.
   Pattern: thin gameplay leakage along the top edge of a dark purple source panel.
   Example interval: `DTfcyauDDND_original.mp4`, about `1.8s-6.5s`.

5. Long-video runtime is improved but still not where we want it.
   Current reference:
   - early smoke: `1104.691s`
   - optimized cold run: `717.532s`
   Impact: `v1.0` is usable, but not yet a speed-optimized final form.

6. Full main-pipeline integration is intentionally not done yet.
   This wrapper route is the `v1.0` launch surface.
   Integration into the larger main pipeline is a post-optimization task.

## Non-Default Experiments Excluded From V1.0

- `v2 precise`
- Whole-video `final QA -> repair-plan -> rerender` loops
- Single-issue final-touch loops after final QA
- Any auto-publish path that ignores final QA

## Post-V1.0 Optimization Queue

- Reduce planner variance in the front half
- Reduce repeated reviewer cost without losing quality
- Tighten persistent top-edge and side-edge gameplay leakage cases
- Validate the repair guardrail on at least `3-5` more structurally different videos
- Integrate the stabilized route into the main pipeline after repeatability improves
