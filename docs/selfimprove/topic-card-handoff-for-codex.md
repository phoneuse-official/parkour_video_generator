# Handoff — topic-card system (for Codex)

**Why this exists:** the build finished but my usage limit killed the
review/fix/verify phases mid-flight. The code below is **BUILT BUT NEVER
ADVERSARIALLY REVIEWED AND NEVER RUN AGAINST REAL NETWORK SOURCES.** Treat it
as a first draft with green unit tests, not as a vetted change.

Branch `worktree-exclusive-worker-queue`, commit `<this commit>`, on top of
production `5506a84`. Design decisions: `docs/selfimprove/topic-card-design.md`.

## What the system is for (operator intent, 2026-07-31)

Current dapital/cluely videos are "没营养 / 给广告铺路 / 假大空". Evidence from
a 15-account TikTok audit the same day: 13/15 accounts have never exceeded
~300-340 views (new-account test-pool ceiling), comments ≈ 0 and shares ≈ 0
everywhere, captions were templated per feature with a brand prefix. The three
videos that DID break out were insight-first, not product-first.

So: front content must start from **hot news or niche vertical mechanics** and
be genuinely useful; the brand appears naturally later. Every script must hit
four hooks — curiosity gap in 0-2s (concrete number/paradox), comedy ON the
actual event (Peter/Stewie conflict, never a generic joke), one concrete
mechanism explained (the save trigger), and a side-taking closer (the
comment/share trigger). Brand integration styles: `receipt` / `cameo` /
`punchline` / `none` (a share of ad-free videos for account health).

## What landed (all flag-gated behind `PARKOURFORGE_TOPIC_CARDS`)

| Component | Files |
|---|---|
| Harvester + distiller | `apps/web/scripts/harvest-topic-cards.ts`, `apps/web/lib/topicCards/**` |
| Authoring integration | `apps/web/lib/topicCardAuthoring.ts`, `apps/web/lib/scriptGeneration.ts` |
| Integration style | `apps/web/lib/integrationStyle.ts` + worker/contract/feature-export touchpoints |
| Tests | 6 new files, 78 tests |

New env: `PARKOURFORGE_TOPIC_CARDS`, `PARKOURFORGE_NEWS_RATIO[_<COMPANY>]`,
`PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_<COMPANY>`,
`PARKOURFORGE_TOPIC_PROOF_ROOT`.

## Verified only this much

- `pnpm exec tsc --noEmit` clean.
- New suites 78/78; legacy `script-generation` + `exclusive-worker-script-phase`
  + `forge-feature-sync` + `exclusive-worker-config` 94/94.
- **Nothing else.** No review pass, no real harvest, no VPS run, no deploy.

## Where I'd point scrutiny (ranked)

1. **Flag-off byte-identity.** `scriptGeneration.ts` is the hottest file in
   production (every exclusive job authors through it). Walk the default path
   line by line with the flag unset; the legacy caller
   (`scripts/generate-scripts.ts`) must be provably unchanged.
2. **Receipt shapes actually clearing the 7/13 authority chain.** The whole
   design bets that per-fact receipts turn the external-fact gate from a
   blocker into a rail (`exclusiveVisualContract.ts:643-652` wants BOTH a
   receipt id AND an `isLiteralProofCandidate` asset). If that bet is wrong,
   every news-driven script fails review and the system is worse than useless.
   The screenshot proof path (Playwright → asset intake) is the least-tested
   part of the build.
3. **Harvester in the scheduler tick.** It must never hang or exit nonzero —
   the same class of failure froze the remix sweep on 7/29 and silently killed
   the whole tick chain for ~40h (fixed in `5506a84`). Check every fetch has a
   timeout, the total wall budget holds, and zero-sources-succeed exits 0.
4. **Distiller producing unreceipted facts.** The design says a deterministic
   post-check (schema validation, not LLM trust) drops any fact that cannot be
   pinned to a receipt. Verify that check exists and cannot be bypassed.
5. **`integration_style: none` skipping the hard ad.** Confirm it cannot skip
   ads for legacy (flag-off) jobs, and that the style reaches
   `forge_artifact_features.features` for attribution.

## Known-open, don't re-flag

Real-network harvest never run (do it in a scratch dir before trusting source
parsers — CoinDesk/The Block/TechCrunch/Verge RSS shapes are unverified
against live payloads). No deploy. Caption overhaul (kill the brand prefix,
per-video unique curiosity captions) is a separate follow-up not in this diff.

## Production context while you work

Live queue right now: cluely goal batch `goal-cluely-topup-73-20260731`
(52 done / 7 failed / 21 active — failures self-heal via replacement jobs) plus
a remix/variant run (~198 planned). Deploys need the idle-guard window; paused
rows no longer block it (`b0a62d4`). Do not deploy this branch without the
review above.
