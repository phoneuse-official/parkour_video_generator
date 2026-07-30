# Auto-Attribution Design: Opening Diversification + pHash Matching

Goal: every rendered video gets a visually distinct, deterministic first frame; a sweep hashes
artifact first-frames into `forge_artifact_features.features.phash`; a VPS timer matches
unattributed `enterprise_social_posts` thumbnails back to artifacts and writes
`original_video_filename`. All new behavior is env-flagged, default-off, byte-identical when unset.

## 1. Opening-frame diversification — flag `PARKOURFORGE_DIVERSIFY_OPENING=1`

Both pipelines read the same flag (Node: `process.env`, Python: `os.environ`) and parse the SAME
truthy grammar — `1`/`true`/`yes`/`on`, case-insensitive (TS:
`DIVERSIFY_OPENING_TRUTHY_VALUES`, Python: `diversify_opening_enabled`; a cross-language parity
test pins the TS set against the Python source, because a value one side accepts and the other
rejects would silently half-enable the rollout from a shared VPS env file). Seeding is
deterministic: FNV-1a 64 over `variantId` (exclusive) / `f"{job_id}:{variant_index}"` (remix).
No `Math.random`, no re-rolls — same id always yields the same opening.

### Exclusive (Remotion) — three levers, in priority order
1. **Opening-frame pool.** `OPENING_FRAME_FILES_BY_COMPANY` (`apps/web/lib/openingFrame.ts`) is
   `string[]` per company; the seeded pick (`pickOpeningFrameFile`) selects
   `pool[seed % pool.length]` over `openingFrameDiversificationPool`, where the brand playbook's
   required `openingFrameFile` is a pool MEMBER (default index-0 entry), never a pin — pinning is
   only via the explicit `openingFramePinned: true` playbook field, or by a props value that
   already existed before the fill (the persisted pick of a resumed render, which keeps the cover
   byte-identical to the already-rendered frame 0 across pool changes). Ship 4–6 PNGs per brand in
   `public/assets/opening-frame/` and append them to the map to widen the pick. The cover MUST
   follow the pick: resolve the chosen file in `renderOneExclusiveVideo.ts` prop injection and
   override `coverSource` there (not in `dapitalClientBatch.ts` env defaults), so
   `<scopedId>-cover.png` == frame 0 always.
2. **Character float motion.** Add `visualStyle.creativeFingerprint` (already in props) to the
   `motionSeed` in `apps/web/remotion/CharacterLayer.tsx:140` when the flag prop is set. Plumb the
   flag as a composition prop so renders are reproducible from serialized props alone.
3. **First-background pick.** Replace the unseeded `randomItem` tie-breaks at
   `apps/web/lib/backgroundSelection.ts:310` and `:191` with a variantId-seeded index when the flag
   is on. Existing penalty/blacklist/freshness machinery is unchanged — only the tie-break is seeded.

### Remix (video-worker) — three levers
1. **Background start jitter.** Widen jitter in `_background_start_sec` (pipeline.py:4646) and apply
   it to the first mosaic segment; for fast-local-concat, exempt only the FIRST chunk from the
   `start_sec=0.0` pin (P:5027) so frame 0 varies while later chunks keep the fast path.
2. **Masters get a seeded profile.** Under the flag, drop the `is_variant` gate in
   `build_variant_visual_profile` (variant_visual_profile.py:182-196) for the mild dimensions only:
   character offset cycle, per-char scale cycle, background grade. Keep layout swap, mirror, and
   subtitle rotation variant-only. Hard clamps at compose C:2234-2255 already bound the output.
3. **Hue term.** Add `--background-hue` (±3, seeded) beside the existing eq flags, applied in
   `grade_bgr` and `_mosaic_segment_filter`. Bounded, changes the frame-0 pixel hash directly.

### Untouched (both pipelines)
Contract-bound: spoken-text hashes, line count/speakers, b-roll ownership, library-clip authority
metadata, plan version/digest (`exclusiveVisualContract.ts`, `exclusiveCompositionBinding.ts`).
Operator pins: `characterPreset` peter-left for dapital/cluely; human-figure background blacklist;
brand character assets never mirrored (`BRAND_CHARACTER_ASSET_PATTERN`). QA density bands
(`brollDensity.ts`, `dapitalRenderQa.ts`) and `openingVisualGate` are read-only signals — no lever
above moves b-roll timing, so density numbers are unaffected.

## 2. pHash pipeline — flag `PARKOURFORGE_PHASH_SWEEP=1`

**Algorithm (in-repo, zero new deps — sharp 0.34.5 is already a dependency):** 64-bit dHash.
Extract one frame with ffmpeg (reuse the `grabFrame` shape from `renderArtifactPoster.ts`:
`-ss 0.2 -i <file> -frames:v 1 -vf scale=480:-2 -q:v 4`, 30s timeout), then
`sharp(frame).grayscale().resize(9, 8, { fit: "fill" }).raw().toBuffer()`; bit i*8+j = 1 iff
`px[i][j] > px[i][j+1]`; serialize as 16-char lowercase hex. Helper lives in
`apps/web/lib/perceptualHash.ts` (pure: buffer→hex, plus `hammingDistance(hexA, hexB)`).
t=0.2s (frame ~6 at 30fps) is past the 1-frame opening cover on exclusive renders — intentional:
the platform thumbnail for exclusive posts is the cover PNG, which the matcher hashes separately
(see §3); 0.2s hashes the actual opening composition and works uniformly for remix output too.

**Where computed:** new cursor-less sweep `apps/web/scripts/sweep-artifact-phash.ts` (pattern:
`backfill-artifact-posters.ts`). Per tick: select up to `--limit` (default 3) artifacts where
`availability='available' AND superseded_by IS NULL AND json_extract(metadata_json,'$.phash') IS NULL`,
hash, write `metadata.phash` (+ `metadata.phashCoverHex` when a `<id>-cover.png` exists beside the
file) by RE-READING the row inside `withRenderArtifactTransaction` and merging only the phash keys
onto the fresh copy — never from the stale pre-hash snapshot (the up-to-60s hash window races the
reconciler/maintenance/QA writers; a stale whole-row upsert would resurrect availability,
superseded_by, and gate fields). The write is skipped when the fresh row is no longer
available/unsuperseded. ffmpeg/stat failure → skip, log, and bump `metadata.phashAttempts`
(+`phashLastError`) through the same guarded merge; the candidate predicate excludes rows with
`phashAttempts >= 3`, so a persistently corrupt mp4 cannot tax every tick with the 30s ffmpeg
timeout forever or starve the backlog out of the newest-first LIMIT slots (clear the key to
re-enroll). Never mark missing (the reconciler owns that). No new table — the NULL-phash predicate
makes it naturally idempotent and resumable. Wired as one more `ExecStartPost` in `parkourforge-render-scheduler.service` guarded by
the env flag (same pattern as `artifacts:cover-jobs -- --limit 1`); tiny per-tick limit respects the
documented I/O-saturation incident in `process-cover-jobs.ts`.

**Propagation to Supabase:** `buildFeatureRow` (`forgeFeatureSync.ts`) copies
`metadata.phash`/`metadata.phashCoverHex` into `features` after validating the canonical 16-char
lowercase hex shape (malformed jsonb values are dropped, not exported), and emits
`features.artifact_created_at` (the local registry render-registration time) alongside `phash` for
the matcher's temporal gate — only alongside phash, so pre-sweep rows stay byte-identical.
`buildFeatureRow` also propagates `metadata.autoAttribution` (the matcher's accepted-match audit
stamp) into `features.autoAttribution` so the audit key reaches Supabase on every sync.
`upsertRenderArtifact` bumps `updated_at`, so the existing `updated_at >=` cursor re-exports the
row on the next scheduled sync — no backfill flag needed.

**Supabase write path (post-review):** ALL writes into `forge_artifact_features` go through two
service-role RPCs defined in `docs/selfimprove/forge-rpc.sql` — PostgREST
`Prefer: resolution=merge-duplicates` REPLACED the `features` jsonb wholesale, so concurrent
writers destroyed each other's keys. `forge_upsert_artifact_features(rows jsonb)` does the batch
`INSERT .. ON CONFLICT (artifact_filename) DO UPDATE` with scalar columns replaced and
`features = coalesce(old,'{}') || coalesce(new,'{}')` merged DB-side (atomic);
`forge_merge_features(p_filename, p_patch)` is the single-key patcher used by the phash sweep
(immediate `{phash, phashCoverHex, artifact_created_at}` push after the local stamp, warn-only)
and by the matcher (`{autoAttribution}` stamp). Every script probes its RPC at startup
(side-effect-free no-op call; PostgREST 404 = not installed) and exits 0 with
`RPC not installed — run docs/selfimprove/forge-rpc.sql` pre-installation, so the tick chain
never breaks. HTTP outcomes are classified (`classifyHttpStatus`): 400/409/422 = permanent row
error (skip + count, cursor may advance); 401/403/408/429 + all 5xx/network = TRANSIENT (sets
`transientFailure`, the sync cursor freezes via `shouldAdvanceSyncCursor`); the per-row fallback
bails after a ~60s global deadline or 3 consecutive transient failures instead of stalling the
tick chain. `features` keys are consequently add/overwrite-only (a locally deleted key persists in
Supabase until removed manually).

## 3. Matcher — flag `PARKOURFORGE_AUTO_ATTRIBUTION=1`, VPS timer

New `apps/web/scripts/match-post-attribution.ts` (npm: `forge:match-attribution`), run every 30 min
via a systemd timer unit (own unit,
NOT in the render-scheduler tick chain — network I/O must never delay render ticks). Supabase access
via `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` REST.

**Candidate posts:** `GET enterprise_social_posts?original_video_filename=is.null&thumbnail_url=not.is.null`
`&posted_at=gte.<now - N days>` with `N = PARKOURFORGE_ATTRIBUTION_WINDOW_DAYS` (default 14),
capped at 25 posts per run. `raw_payload` duration is ignored (unreliable per contract).

**Thumbnails:** download to scratchpad temp dir; 5 MB size cap, 10 s timeout, non-2xx/oversize →
skip post this run. Hash the thumbnail bytes directly with the same sharp dHash (no ffmpeg).

**Artifact hash set:** pull `forge_artifact_features` rows where `features.phash` is set (page
through once per run, cache in memory). Workspace scoping: derive the post's workspace from
`account_id` via a small static map in the script (`ACCOUNT_WORKSPACE_MAP`, env-overridable JSON:
account_id → `dapital`|`cluely`); when derivable, candidates are ONLY strict workspace matches —
rows with no workspace signal are EXCLUDED (post-review: an unlabeled artifact of the other brand
matching a mapped post would write a permanent cross-brand attribution; the unlabeled row re-enters
scope once the exporter syncs its company_id). Workspace-null rows stay candidates only when the
account is not derivable, where matching runs against all rows. Compare against both `phash` and
`phashCoverHex` per artifact; take the better distance.

**Accept rule (all four required):** best hamming distance <= T (default 10, env
`PARKOURFORGE_ATTRIBUTION_MAX_DISTANCE`); at least TWO distinct artifact basenames with finite
distances (a lone candidate carries zero disambiguation evidence — during partial sweep coverage
accepting it wires the post to whichever similar artifact was hashed first, permanently, because
the column is immutable-once-set); `second_best - best >= 6` (margin, distinct artifact basenames
only); temporal gate FAILS CLOSED (post-review): BOTH a parseable `posted_at` AND a parseable
artifact age signal are REQUIRED with `posted_at >= artifact created_at`, using
`features.artifact_created_at` (render-registration time, exported alongside phash) and falling
back to the feature row's `created_at` with 48h slack — the row `created_at` is the SYNC export
time, which routinely trails a same-day post by a day+; a missing/unparseable timestamp on either
side rejects (`temporal_signal_missing`). Anything else → no write, logged as ambiguous.

**Known structural limit — cover-hash attribution for exclusive posts:** covers are POOL picks
(one per brand legacy; 4-6 per brand under diversification), so many artifacts share a
byte-identical cover and therefore an identical `phashCoverHex`. A post whose thumbnail is the
cover matches every same-pool artifact at distance ~0, the margin ties, and the matcher correctly
rejects as ambiguous. This FAILS SAFE (no wrong writes) but means cover-only exclusive posts are
not auto-attributable at production volume; `phashCoverHex` still serves as a brand-level signal
and as future-proofing. Closing this requires per-variant cover composites or caption/variant
metadata matching — open follow-up, out of scope here. `phash` (t=0.2s, the actual opening
composition) remains the discriminating signal wherever the platform thumbnails a real frame.

**Thumbnail fetch hardening:** `thumbnail_url` is ingested platform data and the matcher runs on
the VPS holding the service-role key, so the download treats it as hostile: http(s) only, no
credentialed URLs, DNS-resolved private/link-local/loopback targets rejected, redirects followed
manually (max 3) with every hop re-validated, `image/*` content-type required, and the body is
stream-read with an incremental byte cap so an absent/falsified content-length cannot buffer
unbounded bytes.

**Negative cache:** a post whose scan ended in a non-attributed terminal decision
(ambiguous/skipped) is not re-fetched until `PARKOURFORGE_ATTRIBUTION_RETRY_COOLDOWN_MINUTES`
(default 360) elapses; state lives in a small local JSON
(`PARKOURFORGE_ATTRIBUTION_STATE_PATH`, pruned to the attribution window). The posts query
overscans (4x the per-run cap, max 200) so cooled-down newest posts stop monopolizing the
newest-first slots and the older backlog actually gets scanned.

**Write:** `PATCH enterprise_social_posts?id=eq.<id>&original_video_filename=is.null` with
`{original_video_filename: <artifact_filename>}`. The `is.null` predicate makes the write
idempotent and race-safe against the immutable-once-set column; the existing DB trigger handles
variant tagging. 0 rows updated → someone else attributed it; fine.

**Audit trail (decided):** append-only local JSONL at `logs/auto-attribution.jsonl` next to the
script's other logs — one line per decision (post id, platform, best/second distances, matched
filename or reject reason, run timestamp). Chosen over artifact `features` jsonb because rejects
and ambiguous cases have no single artifact to annotate, and `features` is rebuilt from artifact
metadata by the sync (a direct write would be clobbered). Accepted matches additionally stamp
`metadata.autoAttribution = {postId, platform, distance, matchedAt}` on the winning artifact via
`upsertRenderArtifact`, which flows into `features` on the next sync for queryability.

**Never blocks production:** separate timer unit, per-run caps, network timeouts, read-only against
the artifact store except the two idempotent metadata writes, and every failure path is skip+log.

## 4. Implementation status (2026-07-29, worktree `exclusive-worker-queue`, uncommitted)

All three components are implemented per the sections above, post-review-fixes. Everything is
env-flagged, default OFF, and verified byte-identical when unset.

| Component | Flag (default off) | Code | Tests |
|---|---|---|---|
| §1 Opening diversification (exclusive) | `PARKOURFORGE_DIVERSIFY_OPENING` | `lib/openingDiversification.ts`, `lib/openingFrame.ts`, `lib/renderOneExclusiveVideo.ts`, `lib/brandPlaybook.ts` (`openingFramePinned`), `lib/backgroundSelection.ts`, `remotion/MainComposition.tsx` + `CharacterLayer.tsx`; env read in `lib/exclusiveWorkerConfig.ts`, `app/api/generate/route.ts`, `scripts/cli-render-batch.ts` | `tests/opening-diversification.test.ts` (incl. cross-language truthy-grammar parity vs `variant_visual_profile.py`) |
| §1 Opening diversification (remix) | same flag | `services/video-worker/app/variant_visual_profile.py`, `app/pipeline.py` (jitter seed, hue term, first-chunk exemption) | `tests/test_opening_diversification.py`, `test_variant_visual_profile.py` |
| §2 pHash sweep | `PARKOURFORGE_PHASH_SWEEP=1` | `scripts/sweep-artifact-phash.ts` (npm `artifacts:phash-sweep`; transactional fresh-row merge, `phashAttempts` poison cap 3), `lib/perceptualHash.ts`, `lib/forgeFeatureSync.ts` (`features.phash`/`phashCoverHex`/`artifact_created_at`, all phash-gated) | `tests/perceptual-hash.test.ts`, `tests/forge-feature-sync.test.ts` |
| §3 Matcher | `PARKOURFORGE_AUTO_ATTRIBUTION=1` | `scripts/match-post-attribution.ts` (npm `forge:match-attribution`), `lib/postAttribution.ts` (accept rule incl. `single_candidate` reject, SSRF-hardened fetch, negative-cache state file, JSONL audit) | `tests/post-attribution.test.ts` |

**Deviations from the original draft, decided during review:** matcher script is
`match-post-attribution.ts` (not `match-social-posts.ts`); the playbook `openingFrameFile` is a pool
member, pinnable only via `openingFramePinned: true` or a pre-existing props value (resume);
truthy grammar widened to `{1,true,yes,on}` case-insensitive on both sides (sweep/matcher
entrypoint flags remain strict `"1"`); lone-candidate matches reject; cover-hash cannot attribute
pool-cover exclusive posts (fails safe — documented limit in §3).

**External-review fixes (2026-07-29, this worktree):** (1) workspace scoping is STRICT for mapped
accounts — workspace-null rows are candidates only for unmapped accounts; (2) the temporal gate
fails CLOSED — both timestamps must parse or the match rejects (`temporal_signal_missing`);
(3) all `forge_artifact_features` writes moved to the DB-side atomic jsonb-merge RPCs in
`docs/selfimprove/forge-rpc.sql` (exporter batch RPC; sweep + matcher single-key patch RPC), each
script probing at startup and exiting 0 with "RPC not installed — run
docs/selfimprove/forge-rpc.sql" pre-installation; (4) HTTP outcomes classified 400/409/422
permanent vs 401/403/408/429/5xx/network transient — transient freezes the sync cursor and the
per-row fallback bails on a ~60s deadline / 3 consecutive transient failures; (5) `buildFeatureRow`
propagates `metadata.autoAttribution` into `features`.

**Not in this diff (deploy follow-ups):** applying `docs/selfimprove/forge-rpc.sql` to Supabase
(until then all three scripts warn "RPC not installed" and exit 0); the `ExecStartPost` sweep hook
in `parkourforge-render-scheduler.service` (use the `-` prefix so a sweep failure never fails the
tick) and the matcher systemd timer unit; `OPENING_FRAME_FILES_BY_COMPANY` pools are still
1-file per brand, so flag-on output is unchanged until the extra PNGs ship.

**Verification (this worktree):** full `apps/web` `tsc --noEmit` clean; eslint clean on all
changed files; full web suite 1024/1025 (single failure = pre-existing `frontend-ux.test.ts`
line-budget on the untouched `remix-video-panel.tsx`, fails identically on main); python
`compileall` clean; worker suites incl. `test_fix_segments_safety`, `test_hard_ads`,
`test_subtitles`, `test_variant_packaging`, `test_opening_diversification`,
`test_variant_visual_profile` — 84/84. Flag-off neutrality grep-audited: every evaluation path
goes through `isOpeningDiversificationEnabled` (TS) / `diversify_opening_enabled` (py), unset ⇒
legacy branch (`else` playbook fill, `opening_jitter_seed=None`, `motionFingerprint=undefined`,
`seeded_mild=is_variant`); sweep/matcher are standalone scripts that exit at startup unless their
flag is `"1"`.
