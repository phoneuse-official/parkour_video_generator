# Handoff / review brief — nutritious-front topic-card system

Branch: `worktree-exclusive-worker-queue`. Claude's first draft is commit
`85ecad6` (`UNREVIEWED`); the review fixes described here are the worktree diff
on top of it. Base/main at build time: `5506a84`. Do not deploy this lane as
part of a queue emergency; the production host must leave
`PARKOURFORGE_TOPIC_CARDS` unset/`0` for shadow harvesting first.

## Operator intent

Dapital and Cluely content must be worth watching even if the product is
removed: current news or a concrete niche mechanism first, event-specific
Peter/Stewie comedy, one useful explanation people may save, and a closer
that makes people choose a side/share it. Brand integration is measured as
`receipt | cameo | punchline | none`; `none` means a genuinely ad-free video.

## Review result on the first draft

The architecture was viable, but five production blockers were confirmed and
fixed in the worktree:

1. Legacy source-free prompts/gates still rejected real news and named
   companies. Receipted topic scripts now receive a narrowly scoped authority:
   exact FACTS may be repeated and entities may be named neutrally; attacks,
   speculation, promises and unreceipted numbers remain blocked. A
   deterministic post-writer check rejects invented numeric tokens.
2. A receipt id could be satisfied by an unrelated approved proof screenshot.
   Authoring now carries exact `{receiptId, proofAssetId, claim}` bindings;
   the visual contract semantically selects the receipt, restricts candidates
   to its exact asset, and fails closed on ambiguous zero-overlap receipts.
   Generated proof manifests are registered in both playbooks.
3. `integration_style=none` still forced the canonical brand line and CTA,
   while the first draft appended hard ads for other styles. The append path
   was removed. `none` is now exactly 12 editorial turns with zero brand,
   product or CTA, preserved through schema, reviewer, gates, visual authority,
   render rebuild and batch quality.
4. Screenshot acceptance only checked PNG size/dimensions, so a large
   Cloudflare page could become proof. It now also requires rendered page text
   to support the exact headline/claim/excerpt and a matching number when the
   fact contains one; otherwise the receipt degrades to `text_only`.
5. There was no daily trigger and authoring style was seeded from wall-clock
   day. A twice-daily best-effort systemd timer is now wired through normal
   deploy/rollback/smoke handling, and style selection is pinned to the queue's
   `batch_day_key` across midnight.
6. The long-lived B-roll cache never noticed a newly written proof manifest.
   It now fingerprints the dynamic topic manifest and reloads that company's
   snapshot after an atomic rewrite, without discarding static-cache behavior.
7. The first draft put the off flag and A/B knobs in the later-loaded tracked
   runtime env, which made host `.env.local` overrides ineffective. Those
   knobs now remain outside runtime.env: absent means off; the host file can
   actually control flag, ratio, model and style weights.
8. The generic `receipt` guidance incorrectly described Cluely as a product
   feed. Integration guidance is now brand-specific and capability-bounded;
   one-token entity matches, multi-fact lines and named-party attacks fail
   closed instead of borrowing a nearby receipt.

Attribution was also completed: accepted contracts export
`integration_style`, `topic_id`, `topic_niche_frame`, and `topic_score` to
Forge features so the self-improve loop can compare topic/style outcomes.

## Verification completed

- Focused regression: 49/49 in the final receipt/cache pass, plus the earlier
  143/143 topic pass (topic authoring/proof, integration
  style, visual contract, render rebuild, batch quality, Forge feature sync).
- Full Web regression after all review fixes: 1135/1135 passing.
- `pnpm run typecheck`: clean.
- Focused ESLint on all changed TS/TSX/test files: clean.
- Deploy shell syntax and systemd snapshot capture/restore self-test: clean.
- Real live-source dry run on 2026-07-31:
  - Dapital: 69 fresh candidates, 5/5 sources, 12 ranked for distillation.
  - Cluely: 52 fresh candidates, 3/3 sources, 12 ranked for distillation.
- Full local harvest reached the paid distillation boundary and degraded
  safely (warning + exit 0 + no card) because this workstation has no
  `OPENAI_API_KEY` or `VECTORENGINE_API_KEY`. The systemd service reads
  `/opt/parkourforge/.env.local`, so verify that one key exists during shadow
  rollout. Screenshot-grade live receipts still require a keyed full harvest
  on the VPS; text-only fallback is already covered.

## Review priorities for the next reviewer

1. **P0 — flag-off parity / current production safety.** Trace
   `generateCompanyScripts` with the flag at `0`; assignments, prompts,
   validators and persisted shapes must remain legacy-identical. Confirm the
   new timer cannot consume cards while the flag is off.
2. **P0 — source authority.** Attack multi-fact scripts: a line must never
   receive the wrong fact's screenshot, mix facts across topics, or introduce
   a new number after distillation. Confirm render-authority rebuild preserves
   exact receipt-to-asset binding.
   Also confirm a newly written proof manifest becomes visible without a
   worker restart and an unchanged manifest does not force full reparsing.
3. **P0 — true no-ad.** Search every brand/CTA/canonical-copy guard and render
   entrypoint. A `none` script must stay brand-free; other styles must not
   append a hard-ad video or weaken the normal canonical product/CTA rules.
4. **P1 — timer/deploy behavior.** Verify unit capture, install, guard,
   quiescence, rollback and smoke lists; confirm the oneshot exits 0 on source,
   LLM, browser and proof-root failures and remains wall-bounded.
5. **P1 — attribution integrity.** Confirm topic/style/niche/score come from
   stamped contract authority and remain absent on old rows.

## Rollout gate

Run one manual keyed harvest on the VPS into the configured topic-card/proof
roots, inspect both JSON cards plus their proof manifests/screenshots, and
leave the flag at `0` for the first scheduled shadow cycles. Then enable one
company at news ratio `0.3`; only after output review raise to `0.6` and enable
the second company. Kill switch: reset `PARKOURFORGE_TOPIC_CARDS=0`; harvested
cards stay on disk but are inert.
