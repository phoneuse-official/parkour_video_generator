# Non-Ad Growth Daily10 Validation - 2026-07-07

## Scope

- Mode: `productionMode: growth`
- Script mode: `technical_explainer`
- Active companies checked: InterviewCoder, Cluely, Dapital
- Paused companies remain excluded: Levels.fyi, Luel, Kled

## Findings

### InterviewCoder

- Daily10 completed earlier with 10 rendered videos and 0 hard production failures.
- Non-ad compliance was acceptable: no product CTA or discount language.
- Weaknesses found before fixes: repeated evergreen hooks, weak source specificity, generic B-roll in several samples.
- Follow-up fixes applied in this branch: source-derived Growth titles/keywords and non-ad final gate handling.

### Cluely

- Daily10 completed: 10/10 rendered, 0 failed.
- Follow-up VPS smoke after queue/env fixes: 1/1 rendered successfully.
  - Output: `/data/parkourforge/generated/renders/cluely-auto-blog-saner-ai-ai-productivity-statistics-growth-non-ad-v20260512c-1.mp4`
  - SOP note: `pass - product n/a, CTA n/a, 9 B-roll slots`
  - Target=3 was not expanded because the existing Cluely source pool only had 1 new usable candidate after prior Daily10 renders.
- Quality was not ready to scale: 7/10 samples were `repair`, mostly `broll_mismatch` or `generic_visual`.
- Root causes found:
  - Missing source titles caused repeated fallback titles such as `meeting panic: the fastest way...`.
  - Growth was using fast-library/exclusive playbook B-roll, which injected Cluely product-style panels into non-ad content.
  - B-roll queries were too generic and did not carry enough source/entity context.
- Fixes applied:
  - Source-aware, word-boundary Growth titles and keywords.
  - `technical_explainer` skips exclusive playbook B-roll.
  - Growth no longer forces `fast_library`; it can use the full B-roll planning path.

### Dapital

- Follow-up VPS smoke after queue/env fixes: 2/2 rendered successfully.
  - Outputs:
    - `/data/parkourforge/generated/renders/dapital-auto-www-n-tv-de-broker-vergleich-neobroker-growth-non-ad-v20260512c-1.mp4`
    - `/data/parkourforge/generated/renders/dapital-auto-www-handelsblatt-com-vergleich-trade-republic-al-growth-non-ad-v20260512c-1.mp4`
  - SOP notes: both `pass - product n/a, CTA n/a`, with 10 and 9 B-roll slots.
- Fresh Daily10 scan remains blocked with current provider set.
- `PRODUCTION_SOURCE_SCAN_PROVIDERS=web,linkedin` avoids known broken providers but Dapital fresh scan timed out after 180s.
- Existing queue validation after fixes successfully filtered to finance/trading lanes:
  - Neobroker comparison
  - Trade Republic alternatives
  - Social crypto trading app Fomo
- Bugs found and fixed:
  - Old queue candidates from Cluely/AI assistant lanes could leak into Dapital Growth. Added company-specific Growth source hard filters.
  - Dapital route appended `Comment TRADE` CTA even for `technical_explainer`. Fixed so non-ad Growth does not receive the soft-ad CTA.
- Remaining blocker:
  - Dapital cannot reliably produce Daily10 until source discovery is faster and broader for finance/trading news.

## Queue / VPS Runtime Fixes

- Fixed systemd runtime mismatch: web and production-worker now explicitly use `GENERATED_DIR=/data/parkourforge/generated`; jobs/tasks are visible in `/data/parkourforge/generated/history/production.sqlite`.
- Restored VPS B-roll path env for web and worker with systemd drop-ins:
  - `DAPITAL_BROLL_LIBRARY_ROOT=/data/parkourforge/broll`
  - `SPEED_MEME_SELECTED_DIR=/data/parkourforge/broll/speed-meme-selected`
  - public generated origin set to `https://5.161.227.73.sslip.io`
- Hardened queue stop semantics:
  - Stopping a job now cancels queued/retrying work and running non-render work.
  - Running render is allowed to finish naturally, but workers re-check job status before enqueueing upload or counting output.
- Hardened production-worker restart behavior:
  - `run-production-worker.mjs` forwards SIGINT/SIGTERM to the tsx child and SIGKILLs after 15s if needed.
  - `readSseUntilDone` now correctly aborts/cancels stuck SSE streams instead of letting prepare hang forever.
- VPS smoke now checks live systemd `GENERATED_DIR` for web and production-worker, not only `.env.local`.

## VPS Smoke Residuals

- Smoke still reports residual ops issues that are not blockers for the Growth smoke above:
  - Cluely workbook path missing on VPS: `/opt/parkourforge/apps/web/.local/Cluely_60_Cheat_Scripts_EN.xlsx`.
  - Some legacy Mac-target symlinks remain under `/opt/parkourforge`.
  - `/data` is around 90% used, so render storage cleanup is needed before scaling.
- Deploy note: do not rsync `.env.local` from local to VPS; keep VPS secrets/path env managed on-box or via explicit systemd drop-ins.

## Provider Status

- X: blocked by API 402 / credits depleted.
- Instagram/Apify: timed out or yielded stale posts in prior checks.
- Reddit: relevant subreddits returned HTTP 403.
- Web + LinkedIn: usable for Cluely and some Dapital queue candidates, but too slow/limited for Dapital fresh Daily10.

## Scale Decision

Do not expand Growth to Daily50 yet.

Daily50 should wait until:

- X/Apify/Instagram provider issues are resolved or replaced.
- Dapital source scan can enqueue 10 finance/trading candidates without timing out.
- A fresh Cluely Daily10 after the B-roll fixes shows materially fewer `broll_mismatch` repairs and enough fresh source coverage.
- VPS smoke residuals are cleared, especially `/data` disk headroom and missing Cluely workbook.
