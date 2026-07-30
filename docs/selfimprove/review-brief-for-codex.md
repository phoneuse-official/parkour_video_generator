# Review brief — selfimprove phase 1+2 (for Codex)

**Commits under review** (branch `worktree-exclusive-worker-queue`, on top of
production `4847672`): `8ce46c9` (forge feature exporter + weights puller +
scoring SQL), `2dac9a0` (scoring joins on `original_video_filename`),
`4daf101` (opening diversification + pHash + thumbnail matcher, 27 files,
+3.7k lines). Design docs in this directory: `auto-attribution-design.md`
(§4 = implementation status), `scoring.sql`.

**Status: NOT deployed.** Everything is flag-gated default-off; production
(the overnight cluely/dapital queue run) is untouched. Deploy happens after
this review, in the post-drain window.

## System context (constraints that shaped the design)

- Phone-farm posting is done by humans copy-pasting, possibly non-English —
  NO registration step, NO per-video instructions are possible. Attribution
  must be fully automatic server-side.
- views-enterprise PR #3 (already live) provides the receiving end:
  `enterprise_social_posts.original_video_filename` is immutable-once-set and
  a DB trigger derives the `variant:` tag. The matcher here is the only
  writer.
- Supabase project `zxcxirdijhzvslilxofa`; `forge_*` tables are RLS-on,
  service-role only; VPS holds the `sb_secret_` key.

## Where scrutiny is worth the most (ranked)

1. **False-positive attribution** (`apps/web/scripts/match-post-attribution.ts`
   + lib). Today's real covers are NEAR-IDENTICAL (that's the problem being
   fixed), so hamming collisions are the norm, not the exception. The margin
   gate (best must beat second-best by a margin, plus absolute threshold,
   plus posted_at >= artifact created_at) is the only thing standing between
   us and polluting an immutable column with wrong attributions that also
   poison the learning loop. Attack the gate math, the workspace scoping,
   and the concurrent-write path (enterprise trigger keeps the column
   immutable — matcher must treat a lost race as skip, never as retry-loop).
2. **Opening diversification determinism across retries**
   (remotion + `services/video-worker/app/variant_visual_profile.py` +
   `opening_jitter_seed`). A retried/resumed render MUST reproduce the same
   variation (cache-trust and composition audits compare against persisted
   props). Check the seed derivation is stable across worker restarts,
   python↔TS agree where both touch the same job, and contract-bound visuals
   (exclusiveVisualContract / compositionBinding) are provably out of the
   varied set.
3. **jsonb merge semantics** (`sync-forge-phashes.ts`, forgeFeatureSync):
   features PATCHes must merge keys, never replace the object — the exporter
   and the pHash sweep write disjoint keys to the same rows concurrently.
4. **Tick-chain safety of all three new scripts**: any network path that can
   exit nonzero or hang without timeout breaks the scheduler tick chain
   (same class as the remix-sync freeze found on 7/29).
5. **scoring.sql** (not yet scheduled): the
   original_video_filename-first join with tag fallback, div-by-zero guards,
   low-sample neutrality (<3 posts ⇒ weight 1.0), clamp 0.5..2.0.

## Deliberate choices to arbitrate (disagree freely)

- Matcher refuses ambiguity rather than guessing — coverage will be LOW until
  diversified openings ship. We accept sparse-but-clean attribution over
  dense-but-dirty.
- pHash = in-repo 64-bit dHash on an ffmpeg-extracted frame (t≈0.2s), no new
  deps. If you think a perceptual-hash lib is warranted, say so.
- Diversification varies bg start offset / character placement mirror / hue
  within QA density limits; anything contract-bound stays fixed.
- Weights cache consumers are NOT yet wired into generation knobs (golden
  angle biasing etc.) — deliberately deferred until scores exist.

## Known-open items — don't re-flag

pg_cron scheduling of scoring.sql (enabled only after attributed posts
exist); tick-chain unit wiring ships at the next deploy; the
`tests/frontend-ux.test.ts` line-budget failure on remix-video-panel.tsx is
pre-existing on main (proven by running it on an unmodified checkout);
python test env needs fastapi/Pillow installed (environment, not code);
legacy-JWT Supabase keys are dead project-wide (rotated to sb_secret_).

## Already verified (target the gaps instead)

Full tsc clean; eslint clean on all changed TS; 411/411 targeted + 1024/1025
full web (sole failure pre-existing, see above); python 84/84 on the six
affected suites; flag-off neutrality grep-audit of every flag evaluation
site (listed in auto-attribution-design.md §4); initial backfill executed
against live Supabase (643 artifact rows) via the already-deployed exporter
copy.
