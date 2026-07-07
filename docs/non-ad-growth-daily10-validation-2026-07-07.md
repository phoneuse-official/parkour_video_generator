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

- Fresh Daily10 scan is blocked with current provider set.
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
- A fresh Cluely Daily10 after the B-roll fixes shows materially fewer `broll_mismatch` repairs.
- Production queue jobs consistently persist to the sqlite task table after deploy/restart, not just route-visible queue state.
