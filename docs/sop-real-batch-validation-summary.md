# SOP Real Batch Validation Summary

Date: 2026-06-27 PDT

## Scope

This validation exercised the real `POST /api/generate` path with machine playbooks, SOP compliance reports, real B-roll planning, B-roll attach, and render-props QA metadata enabled.

Brands covered:

- InterviewCoder
- Cluely
- Levels.fyi
- Dapital

The runner applies timeout protection across the full SSE stream, records per-sample stage timing, supports targeted runs with `--seed-id`, writes incremental summaries after every sample, and can resume from existing `response.json`/`props.json` artifacts even when a previous run was killed before final summary write.

## Runs

| Run | Mode | Result | Notes |
| --- | --- | --- | --- |
| `real-4brand-script-baseline` | 20 samples, B-roll off | 20/20 generated | Dapital exposed product-before-tension and product-placement issues; Levels.fyi still showed proof/source planning warnings without B-roll repair. |
| `real-dapital-script-placement-repair-2` | Dapital 5, B-roll off | 5/5 generated, 3 pass, 1 needs_review, 1 fail | Script-level placement/tension repaired; remaining fail was B-roll generated proof/product distribution. |
| `real-dapital-api-sop-repair` | Dapital 5, B-roll off | 5/5 generated, 5 needs_review | API-level source-first proof and product-bridge repair removed Dapital hard errors; remaining issues were distribution warnings. |
| `real-4brand-broll` + rest runs | 20 samples, B-roll on | 20/20 generated across chunked runs | Full four-brand B-roll path completed. Long all-in-one runs can be killed before summary write, so large batches should run in chunks until orchestration is more durable. |
| `real-product-bridge-repair-smoke` | 3 samples, B-roll on | 3/3 generated, 3 needs_review | Verified generated product-bridge hard errors were removed for InterviewCoder, Cluely, and Dapital. |
| `real-runner-incremental-check` | 2 samples, plan-only | 2/2 expected failures recorded | Verified summary/report write after failed samples. |
| `real-runner-resume-artifact-check` | 1 sample, resume with no prior summary | 1/1 skipped from existing artifacts | Verified `--resume` can reconstruct success from response/props files without calling the API. |
| `real-warning-repair-smoke-3` | 4 samples, B-roll on | 4/4 generated, 4 needs_review | Verified CTA/reuse/meme/product/proof hard warnings were removed; remaining issues were distribution thresholds. |
| `real-4brand-warning-repair-clean` | 20 samples, B-roll on | 20/20 generated, 20 needs_review, 0 fail | Clean four-brand batch after repairs: 0 hard errors, 0 generated proof, 0 generated product bridge, 0 CTA reaction, 0 missing reuse reason, 0 non-reaction meme warnings. |
| `real-4brand-distribution-score-clean` | 20 samples, B-roll on | 20/20 generated, 20 pass, 0 needs_review, 0 fail | Distribution drift moved from SOP issues to observe-only B-roll distribution score. Scores ranged `70-100`, average `89`; all gate actions were `pass`. |
| `real-4brand-asset-qa-final-smoke` | 20 samples, B-roll on | 20/20 generated, 20 SOP pass | Added attached-asset QA. It exposed that product-bridge lines without planner slots could lose approved brand assets after duplicate filtering, even when distribution and SOP planning passed. |
| `real-4brand-product-reuse-fix-smoke` | 4 samples, B-roll on | 4/4 generated, 2 asset pass, 2 needs_review | Verified no-plan product bridge text now reuses approved brand-reference assets for Cluely, Levels.fyi, Dapital, and InterviewCoder. Remaining needs_review cases are proof/source asset gaps, not product bridge failures. |

Primary artifacts:

- `docs/sop-real-batch-report.md`
- `brand_playbooks/observation/real-batch/real-4brand-broll`
- `brand_playbooks/observation/real-batch/real-4brand-broll-cluely-rest`
- `brand_playbooks/observation/real-batch/real-4brand-broll-levelsfyi`
- `brand_playbooks/observation/real-batch/real-4brand-broll-levelsfyi-equity`
- `brand_playbooks/observation/real-batch/real-4brand-broll-levelsfyi-negotiation`
- `brand_playbooks/observation/real-batch/real-4brand-broll-dapital`
- `brand_playbooks/observation/real-batch/real-product-bridge-repair-smoke`
- `brand_playbooks/observation/real-batch/real-warning-repair-smoke-3`
- `brand_playbooks/observation/real-batch/real-4brand-warning-repair-clean`
- `brand_playbooks/observation/real-batch/real-4brand-distribution-score-clean`
- `brand_playbooks/observation/real-batch/real-4brand-asset-qa-final-smoke`
- `brand_playbooks/observation/real-batch/real-4brand-product-reuse-fix-smoke`

## Findings

Script and CTA rules are stable:

- Product placement landed at `75%` or `78%` across the four-brand real batch.
- Dapital script seeds now place the product after an inferred tension line.
- CTA extraction worked across all four brands, including Dapital keywords `ALPHA`, `CREATOR`, `PRIVATE`, and `FEED`.

Generated proof remains repaired:

- Full four-brand B-roll results had `0` generated-proof risks across 20 samples.
- Levels.fyi source-first proof repair remained stable in real B-roll mode.
- Dapital private-market proof now becomes a real screenshot proof slot instead of a generated concept visual.

Generated product bridge was repaired after the full batch exposed it:

- Full four-brand B-roll initially showed product-bridge hard errors on InterviewCoder, Cluely, and Dapital because a safe company visual was injected while the old generated product visual was still retained.
- The repair now replaces/filters unsafe generated product plans on brand mention lines.
- `real-product-bridge-repair-smoke` verified the fix: 3/3 targeted full-B-roll samples dropped from `fail` to `needs_review`, with no generated product-bridge hard errors.

Planner warning repairs were added:

- CTA lines are converted to branded/comment CTA visuals instead of reaction memes.
- Cluely and Dapital soft-ad scripts receive at least one mid-video proof/source screenshot when none exists.
- Reused B-roll plans get `reuseReason: source_reinforcement` when the same visual is intentionally repeated.
- Reaction memes on non-reaction lines are rerouted to concept visuals.
- The `real-4brand-warning-repair-clean` batch verified these issue classes all count `0`:
  - CTA slot should use branded CTA card
  - reused from line without valid `reuseReason`
  - proof/source slot uses generated visual
  - product bridge slot appears to use generated product visual
  - reaction meme appears on a non-reaction line

B-roll quality previously needed distribution tuning:

- `real-4brand-warning-repair-clean` generated all 20 samples with no hard errors, but all remained `needs_review` because distribution ranges were still strict warnings.
- The remaining warning families were percentage/ratio issues:
  - proof/source share low on some samples
  - concept visual share high on some samples
  - reaction meme share too high or too low depending on topic
  - screen/UI category still needs better semantics for screenshots vs product cards
- These were moved into observe-only quality scoring in the next run.

B-roll distribution scoring now replaces warning spam:

- `real-4brand-distribution-score-clean` generated 20/20 samples successfully with 20 `pass`, 0 `needs_review`, and 0 `fail`.
- Distribution drift no longer writes SOP `issues`; it writes `qualityReport.sopCompliance.broll.distribution`.
- The distribution score captures the useful quality signal:
  - InterviewCoder: `70-97`, with low proof/source and high reaction/concept flags preserved as score weaknesses.
  - Cluely: `100` across all five samples.
  - Levels.fyi: `76-100`, with proof/source and concept drift recorded without false `needs_review`.
  - Dapital: `84-100`, with concept/reaction drift recorded as score weaknesses.
- This confirms distribution should remain a ranking/review metric, while hard gates should focus on generated proof, generated product UI, wrong CTA, product-before-tension, banned visuals, and invalid assets.

Attached-asset QA now catches final B-roll failures that planning-level SOP cannot see:

- `qualityReport.brollAssetQa` checks the final selected asset for proof/source, product bridge, CTA card, and reaction meme slots.
- `real-4brand-asset-qa-final-smoke` showed planning could pass while the final product bridge was empty for Cluely, Levels.fyi, and Dapital.
- The root cause was duplicate filtering: a brand-reference image used earlier in the video could not be reused on the later product bridge when the line had no explicit planner slot.
- Resolver repair now infers protected product/CTA slots from text even when `brollPlan` is missing, creates a minimal protected plan, and allows product/CTA reference reuse.
- `real-4brand-product-reuse-fix-smoke` verified product lines attach approved assets:
  - InterviewCoder: `/assets/brand-reference/interviewcoder/live-coding-screen-share-01.png`
  - Cluely: `/assets/brand-reference/cluely/homepage.png`
  - Levels.fyi: `/assets/brand-reference/levelsfyi/compensation-page.png`
  - Dapital: `/assets/brand-reference/dapital/homepage.png`
- Remaining asset QA warnings are true source-coverage gaps:
  - InterviewCoder GitHub repo proof/source needs a readable repo/source screenshot.
  - Dapital English timeline/language-arbitrage proof needs a real source or approved source-style screenshot.

Operational reliability improved:

- Full all-brand B-roll runs can now complete as one command and also survive interruptions.
- The runner writes `summary.json`, `real-batch-summary.json`, and `docs/sop-real-batch-report.md` after each sample.
- `--resume` now skips completed samples using either prior summary results or existing `response.json`/`props.json` artifacts.

## Gate Recommendation

Do not enable hard gates globally yet.

Safe hard-gate candidates:

- Wrong-brand CTA.
- Product placement outside the default `65%-80%` window.
- Product before tension.
- Generated proof after source-first repair.
- Generated product bridge after product-bridge replacement repair.
- CTA reaction meme after CTA-card repair.
- Missing reuse reason after reuse repair.
- Non-reaction meme after meme-context repair.

Keep these observe-only for now:

- Slot distribution percentage drift.
- Exact proof/source, concept, reaction, and screen/UI ratios.

These warnings are useful for quality scoring, but they are still too sensitive to block production automatically.

## Next Engineering Work

1. Add or capture more approved proof/source assets:
   - InterviewCoder GitHub repo/resource screenshots
   - Dapital language-arbitrage/source proof screenshots
   - Dapital creator payout/private-market proof screenshots

2. Promote selected asset QA rules from observe-only to staged gates after one more full 5-per-brand batch:
   - block generated/reaction proof assets
   - block missing product bridge assets
   - keep missing proof/source as needs_review until acquisition coverage improves

3. Keep full B-roll batches out of CI until acquisition and render preflight are faster, but continue using them as manual regression checks.
