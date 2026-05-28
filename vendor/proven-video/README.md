# Proven Video Route

This directory freezes the approved `v1.x` extraction route for `VideoCoding`.

## Default Route

The default extraction path is now intentionally short:

1. `negative_profile`
2. `single_director_plan_v1`
3. `deterministic_smoothing_v2`
4. `render_v4`
5. `full_video_final_qa_v4`
6. `finalize` only if final QA passes

Core rule:

- One director outputs the final executable geometry.
- The system only smooths, renders, and gates.
- Failed QA does not publish.

## Default Director Settings

- Director mode: `single`
- Planner temperature: `0.3`
- Planning mode: `segmented`
- Sample interval: `1.0s`
- Clip radius: `0.9s`
- Max workers: `4`

## Release Policy

- Default launch path: `v1 precise extract` then `finalize`
- Required release gate: `final QA pass=true`
- `v2 precise` stays experimental
- Finalize must refuse reports whose gate is not release-ready
- Main-pipeline rollout stays gated until post-`v1.0` validation is done

Known issues and post-`v1.0` items are tracked in:

- `/Users/jfg/Desktop/final2/vendor/proven-video/V1_0_LAUNCH_NOTES.md`

## Canonical Scripts

- v1 precise extract:
  - `/Users/jfg/Desktop/final2/vendor/proven-video/run_v1_precise_pipeline.py`
- v2 experimental precise extract:
  - `/Users/jfg/Desktop/final2/vendor/proven-video/run_v2_precise_pipeline.py`
- wrapper entry:
  - `/Users/jfg/Desktop/final2/vendor/proven-video/run_proven_pipeline.py`
- finalize:
  - `/Users/jfg/Desktop/final2/backend/codex-video/run_post_extract_finalize.py`

## Non-Negotiable Rules

- The director returns final normalized geometry or `full_green`.
- Execution must not semantically reinterpret the director output.
- Deterministic smoothing may stabilize geometry; it may not invent new content rules.
- `final QA` is a hard gate, not a soft warning.
- If QA fails, the run is not release-ready.

## Quick Usage

Precise extract only:

```bash
/opt/homebrew/bin/python3 '/Users/jfg/Desktop/final2/vendor/proven-video/run_proven_pipeline.py' \
  extract \
  --original /absolute/path/video.mp4 \
  --work-dir '/Users/jfg/Desktop/final2/vendor/proven-video/.runtime' \
  --tag sample1 \
  --planner-temperature 0.3 \
  --reviewer-temperature 0.0 \
  --director-sample-every-sec 1.0 \
  --director-clip-radius-sec 0.9 \
  --director-max-workers 4
```

Precise extract + finalize:

```bash
/opt/homebrew/bin/python3 '/Users/jfg/Desktop/final2/vendor/proven-video/run_proven_pipeline.py' \
  full \
  --original /absolute/path/video.mp4 \
  --work-dir '/Users/jfg/Desktop/final2/vendor/proven-video/.runtime' \
  --tag sample1 \
  --output-dir /Users/jfg/Desktop \
  --planner-temperature 0.3 \
  --reviewer-temperature 0.0 \
  --director-sample-every-sec 1.0 \
  --director-clip-radius-sec 0.9 \
  --director-max-workers 4
```

Experimental v2 precise extract:

```bash
/opt/homebrew/bin/python3 '/Users/jfg/Desktop/final2/vendor/proven-video/run_proven_pipeline.py' \
  precise-v2 \
  --original /absolute/path/video.mp4 \
  --work-dir '/Users/jfg/Desktop/final2/vendor/proven-video/.runtime' \
  --tag sample1_v2
```
