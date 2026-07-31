# Remix B-roll recovery

The extraction pipeline uses a bounded recovery state machine instead of
turning every dirty crop into a permanently blocked job.

## Delivery path

1. Render and audit the v4 candidate.
2. When QA provides executable region repairs, render and audit one v5 repair
   candidate.
3. Score v4 and v5 independently. A later candidate is not selected merely
   because it is newer.
4. For unresolved non-fatal extraction issues, render one deterministic v6
   safe fallback:
   - `background_leak` and `undertrimmed` become intentional framed source
     cards when the retained area is reasonably sized; near-full-frame regions
     are omitted instead of hiding Minecraft behind a giant card.
   - `subtitle_leak`, `character_leak`, `missing_material`, and material
     `overtrimmed` spans are omitted with 80 ms boundary padding.
5. Re-run final visual QA on the rendered v6 video. The timestamp bookkeeping
   is provenance only and can no longer mark v6 clean by itself. The review is
   reconciled with the rendered plan: `missing_material` fully contained in a
   `safe_fallback: "omit"` interval describes the intended absence and is not
   blocking. Missing material outside those intervals, subtitle/character
   residue, wrong-region output, and other visible defects remain blocking.
6. Creator-identity contamination, risky QA timeouts, and `wrong_region`
   remain blocking.

If omission removes every remaining keep region, v6 is the terminal
no-B-roll delivery: the narration, characters, subtitles, Minecraft
background, and hard ad remain, while contaminated source panels are absent.
The report records this explicitly as
`gate_result.terminal_no_broll_delivery=true`; no further B-roll repair loop
is started.

The state machine is bounded to one model-directed repair candidate, at most
12 fallback transformations, and one deterministic fallback render. If QA
produces more repairable spans, the overflow is collapsed into one conservative
omission interval instead of creating an unbounded plan or blocking delivery.
The overflow is recorded as `safe_fallback_overflow`, not incorrectly labeled
as missing source material.

Source subtitles have zero-tolerance treatment. Negative-profile subtitle
bands are no longer auto-authorized as QA passthrough windows. A legacy
passthrough window is converted to an omission, its karaoke-suppression
sidecar is removed, and final QA evaluates subtitles everywhere. Deterministic
green-screen QA scans both the bottom caption band and conservative large,
centered subtitle rows in the middle of a kept panel.

## Traceability

The precise report records:

- `candidate_selection.candidates`: score and issue counts for v4/v5.
- `candidate_selection.selected_version`: chosen candidate or
  `v6_safe_fallback`.
- `safe_fallback.events`: affected spans, issue types, strategy, and changed
  plan units.
- `gate_result.recovery_budget_exhausted`: confirms the bounded repair budget
  was consumed before fallback delivery.

Source-card regions carry `presentation: "source_card"` in the plan. The
compositor renders them with a shadow and outline, and the cutout-residue
detector excludes them because their rectangular source background is
intentional rather than an extraction leak.

Source cards are presentation-only. They always retain the selected source
region's original pixel dimensions, aspect ratio, and position. Creative
variant scale and offset settings are ignored for this fallback, so the
recovery path can never enlarge the B-roll or push content outside its
originally adapted frame.

The same exact-size invariant applies to ordinary B-roll rendering.
`source_scale` remains a compatible input but is always normalized to `1.0`;
neither CLI input nor a persisted variation can enlarge or shrink the adapted
source region.
