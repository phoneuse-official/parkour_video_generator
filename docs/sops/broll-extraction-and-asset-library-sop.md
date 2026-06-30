# B-Roll Extraction and Asset Library SOP

Version: `0.1`

Parent SOPs:

- `docs/video-production-sop.md`
- `docs/sops/broll-planning-and-acquisition-sop.md`

Machine sources:

- `broll_library/schema.yaml`
- `/Volumes/Mac SSD/ParkourForge/broll/manifests/library.yaml`
- `/Volumes/Mac SSD/ParkourForge/broll/manifests/sources.yaml`
- `/Volumes/Mac SSD/ParkourForge/broll/manifests/clips.yaml`

## 1. Goal

Build an automatic B-roll acquisition layer so Create/Studio does not depend on a human manually providing B-roll for every video.

The system should be able to:

1. Discover or receive source videos from X, YouTube, Instagram, TikTok, web pages, and local files.
2. Download the source media to the SSD.
3. Preserve source metadata, page URL, creator handle, platform, and original file.
4. Understand the source video timeline.
5. Extract clip-level candidates.
6. Tag each candidate by visual role, semantic topic, quality, and risk.
7. Store candidates in a searchable asset library.
8. Let B-roll planning and auto attach retrieve the best candidate for each script line.

The library is not just a folder of videos. It is a clip-level index with enough metadata for automation.

## 2. Storage Rule

Large media must live on the SSD, not in the repo.

Production root:

```text
/Volumes/Mac SSD/ParkourForge/broll
```

Repo files only define rules, schemas, scripts, and documentation.

SSD layout:

```text
/Volumes/Mac SSD/ParkourForge/broll
  manifests/
    library.yaml
    sources.yaml
    clips.yaml
    extraction-runs.yaml
  source-videos/
    youtube/
    instagram/
    tiktok/
    x/
  clips/
    hook_graphic/
    proof_source/
    concept_visual/
    reaction_meme/
    product_bridge/
    cta_card/
    unreviewed/
  source-proof/
  speed-meme-selected/
  speed-meme-candidates/
  contact-sheets/
  transcripts/
  indexes/
  reports/
  quarantine/
  tmp/
```

## 3. Research vs Production

There are two different asset states.

Research assets:

- Used to learn formats, pacing, slot distribution, reactions, hook visuals, source placement, and editing grammar.
- Can be downloaded broadly from public social/video platforms.
- Default `allowed_use` is `research_reference`.
- Can influence SOP and tagging, but should not be auto-attached into a final video without promotion.

Production candidates:

- May be considered by auto attach.
- Must pass decode/preflight.
- Must include source URL, creator/platform, local path, rights metadata, QA metadata, and semantic tags.
- Must not be banned by brand safety, wrong-brand, fake UI, or proof-source rules.

Approved production assets:

- Owned or approved product UI, homepage screenshots, logos, screen recordings, and curated proof/source screenshots.
- Product bridge should prefer this tier.
- Proof/source should prefer official or real source capture from this tier.

## 4. Source Acquisition

Supported source platforms:

- `youtube`
- `instagram`
- `tiktok`
- `x`
- `web`
- `local`

Downloader:

```bash
pnpm broll:extract -- --url "https://..." --platform auto
```

Logged-in platform access:

```bash
pnpm broll:extract -- --url "https://www.instagram.com/..." --platform instagram --cookies-from-browser chrome
```

Default behavior:

- Use `yt-dlp` to download the source video and sidecar metadata.
- Use `ffprobe` to record duration, dimensions, and FPS.
- Use `ffmpeg` to create a contact sheet.
- Write the source entry to `manifests/sources.yaml`.
- Do not auto-promote social clips to production approval.

Optional fixed candidate extraction:

```bash
pnpm broll:extract -- --url "https://..." --extract-fixed-candidates
```

Fixed candidates are marked:

```yaml
qa:
  status: needs_review
rights:
  allowed_use:
    - research_reference
```

They require semantic tagging and publish review before production use.

## 5. Timeline Understanding

Every source video should be indexed at clip level, not only video level.

Target timeline layers:

- shot boundaries
- visible text/OCR moments
- source/proof screenshots
- app or website screen recordings
- product UI moments
- social feed scrolls
- reaction beats
- meme/punchline beats
- creator talking-head moments
- CTA/comment/code moments

Minimum extracted metadata per clip:

```yaml
clip_id: string
source_id: string
source_platform: youtube | instagram | tiktok | x | web | local
source_url: string
creator_handle: string
local_path: string
start_sec: number
end_sec: number
duration_sec: number
slot_types:
  - hook_graphic | proof_source | concept_visual | reaction_meme | product_bridge | cta_card
asset_intents:
  - source_video | screen_recording | social_video | reaction_clip | product_ui | social_feed
semantic_tags:
  - coding_interview
  - salary
  - trading
  - ai_tools
quality:
  decode_ok: boolean
  width: number
  height: number
  fps: number
  motion_score: number
  text_readability: readable | partial | unreadable | none | unknown
  crop_safe_vertical: boolean
  watermark_detected: boolean
rights:
  rights_status: approved | owned | public_candidate | generated | forbidden | unknown_high_risk
  publish_risk: low | medium | high
  allowed_use:
    - research_reference
    - production_candidate
    - approved_production
  provenance: string
analysis:
  slot_confidence: 0.0-1.0
  timestamp_confidence: 0.0-1.0
  candidate_quality: excellent | good | usable | weak | reject
  usable_for_research: boolean
  usable_for_production_candidate: boolean
  production_blockers:
    - copyright_ip
    - wrong_brand
    - unapproved_logo
    - platform_watermark
    - face_or_creator
    - unreadable_text
    - fake_ui
    - low_quality
    - none
qa:
  status: pass | needs_review | fail
  issues: []
```

## 6. Clip Types

`hook_graphic` candidates:

- Strong first-frame visuals.
- News/source screenshots.
- Source-enhanced editorial graphics.
- Fast social feed or app scroll that matches the hook.

`proof_source` candidates:

- Real readable screenshots or screen recordings.
- GitHub repos, official pages, articles, salary tables, job posts, data, product pages, X posts.
- Generated images cannot satisfy proof.

`concept_visual` candidates:

- Pressure, confusion, workflow, abstract mechanism, user situation.
- Can use social clips or generated images.
- Must not imply fake proof.

`reaction_meme` candidates:

- Panic, awkward silence, disbelief, shock, rejection, tension release.
- Must be attached only to reaction or punchline lines.
- Cannot prove a factual claim.

`product_bridge` candidates:

- Approved product UI, homepage, logo, brand reference, or owned screen recording.
- Social clips can be research references, but product bridge production output must use approved brand/product assets.

`cta_card` candidates:

- Comment keyword, DM promise, checklist, template, discount code, download.
- Can be generated card if text is generated by our system and brand-safe.

## 7. Auto Attach Priority

When a script line requests B-roll, auto attach should search in this order:

1. Approved product/brand assets for `product_bridge`.
2. Curated source-proof screenshots for `proof_source`.
3. Indexed production candidates with matching slot type and semantic tags.
4. Public source screenshot or web capture.
5. Search/GIF candidate.
6. Generated image, only for allowed slots.
7. `none`.

Social extracted clips default to `research_reference`. They are not production candidates until promoted by QA or a rule.

## 8. QA Rules

Hard fail:

- File cannot decode.
- Clip path missing.
- Platform watermark blocks the main visual.
- Wrong brand or false endorsement.
- Generated image used as proof.
- Fake UI, fake logo, fake chart, fake screenshot, fake product surface.
- Product bridge uses unapproved product UI.
- Obvious unsafe or irrelevant content.

Needs review:

- Public social clip with unclear rights.
- Face-heavy clip from a creator.
- Meme with unclear context.
- Readable text is partially cropped.
- Source/proof is real but not readable enough.
- Good research reference but not approved for production.

Pass:

- Decode/preflight OK.
- Slot type is correct.
- Semantic tags match the script line.
- Rights and allowed use are sufficient for the intended use.
- Crop is safe for vertical short-form.
- No banned visual pattern.

## 9. Commands

Validate the SSD library:

```bash
pnpm validate:broll-library
```

Dry-run an extraction:

```bash
pnpm broll:extract -- --url "https://www.youtube.com/watch?v=..." --dry-run
```

Download and index:

```bash
pnpm broll:extract -- --url "https://www.youtube.com/watch?v=..." --platform youtube --handle creator
```

Download Instagram with Chrome cookies:

```bash
pnpm broll:extract -- --url "https://www.instagram.com/reel/..." --platform instagram --cookies-from-browser chrome --handle account
```

Download, contact-sheet, and cut fixed research candidates:

```bash
pnpm broll:extract -- --url "https://..." --extract-fixed-candidates
```

Analyze a downloaded source video with Gemini timeline understanding:

```bash
pnpm broll:analyze -- --source-id src_...
```

Analyze a local video without first indexing it:

```bash
pnpm broll:analyze -- --video "/path/to/video.mp4" --platform local --creator-handle local
```

Dry-run the analyzer without calling Gemini:

```bash
pnpm broll:analyze -- --video "/path/to/video.mp4" --dry-run
```

Run deterministic placeholder analysis when the model provider is unavailable:

```bash
pnpm broll:analyze -- --video "/path/to/video.mp4" --no-model
```

Default analyzer model:

```text
primary: gemini-3.5-flash
fallback: gemini-3.1-pro-preview, gemini-3-flash-preview
```

The analyzer uses ffmpeg-sampled frames/contact sheets as model input. It does not depend on direct `/files` video upload because that route can be unavailable on Gemini-compatible providers. Direct File API video analysis can be added later as a separate input mode after provider reliability is proven.

## 10. Next Implementation Stages

Stage 1:

- Validate SSD library structure.
- Download and index source videos.
- Generate contact sheets.
- Cut fixed `needs_review` candidates for research.
- Run first-pass Gemini timeline analysis on sampled frames/contact sheets.

Stage 2:

- Add OCR and transcript extraction.
- Add scene detection and motion scoring.
- Add semantic clip tagging.
- Add searchable `indexes/clips.json`.
- Use `pnpm broll:analyze` to create `manifests/timeline-analyses.yaml` entries from sampled frames/contact sheets.
- Refine the timeline prompt to include per-slot confidence and explicit `research_reference` vs `production_candidate` distinction.

Stage 3:

- Add Studio B-roll workbench browsing over SSD library.
- Add auto attach retrieval from `clips.yaml` and `indexes/clips.json`.
- Keep proof/product gates strict.

Stage 4:

- Promote selected clips to `production_candidate` or `approved_production`.
- Track clip performance after generated videos publish.
- Use performance feedback to rank the library.

## 11. First Real Analyzer Validation

First validation batch:

```text
/Volumes/Mac SSD/ParkourForge/broll/reports/timeline-batches/first-real-gemini-broll-timeline-batch.md
```

Result:

- 5/5 already-downloaded Instagram reels analyzed successfully with `gemini-3.5-flash`.
- The analyzer identified proof/source, concept visuals, reaction/meme, product/logo bridge, CTA card, charts, and screen-recording moments.
- The analyzer correctly treated public social/IP-heavy clips as research references or medium/high risk instead of approved production assets.

Known issues:

- Segment boundaries are still coarse because input is sampled frames/contact sheet, not dense scene detection.
- Third-party logos/product surfaces may be labeled `product_bridge`; auto attach must keep these as research references unless the brand/product asset is approved.
- The next analyzer prompt should require confidence scores and a clearer `usable_for_research` vs `usable_for_production_candidate` field.

Analyzer v0.2 adds those fields:

- `slot_confidence`: confidence that the assigned slot type is correct.
- `timestamp_confidence`: confidence in the returned time boundaries.
- `candidate_quality`: visual usefulness, separate from legal/publish approval.
- `usable_for_research`: true when the clip is useful for format learning.
- `usable_for_production_candidate`: true only when the clip is safe enough to consider for auto attach.
- `production_blockers`: explicit reasons a useful research clip must not be auto-attached.

Auto attach may use `usable_for_production_candidate=true` only as a candidate filter. It still must apply brand playbook rules, proof/product gates, decode/preflight, and asset QA before final attachment.

## 12. Analyzer v0.2 20-video Batch Validation

Batch report:

```text
/Volumes/Mac SSD/ParkourForge/broll/reports/timeline-batches/gemini-broll-timeline-v02-20.md
```

Result:

- 20/20 already-downloaded Instagram reels analyzed successfully with `gemini-3.5-flash`.
- The batch covered `interviewpeter`, `griffins.tech`, `fullstackshrek`, `fullstackpeter`, and `technerdpeter`.
- The analyzer produced 64 timeline segments.
- Average `slot_confidence`: 0.759.
- Average `timestamp_confidence`: 0.707.
- `candidate_quality`: 54 `usable`, 10 `good`.
- `usable_for_research`: 64/64 segments.
- `usable_for_production_candidate`: 0/64 segments.

Interpretation:

- Social video downloads are highly useful for format research, B-roll pattern learning, hook proof planning, and timeline tagging.
- They should not be treated as production-ready B-roll by default because the sampled clips commonly contain third-party IP, creator faces, unapproved logos, or platform-native surfaces.
- The analyzer should keep separating visual usefulness from publish approval. A strong reference can be `good` quality while still blocked for production.

Observed blocker distribution:

- `copyright_ip`: 64 segments.
- `face_or_creator`: 20 segments.
- `unapproved_logo`: 6 segments.
- `platform_watermark`: 3 segments.

Fields that can enter auto-attach retrieval:

- `slot_candidates`
- `asset_intents`
- `semantic_tags`
- `candidate_quality`
- `slot_confidence`
- `timestamp_confidence`
- `usable_for_research`
- `usable_for_production_candidate`
- `production_blockers`
- `publish_risk`
- `text_readability`
- `visual_description`
- `source_id`
- `analysis_id`
- `start_sec`
- `end_sec`

Auto-attach gate:

- Use social-video timeline segments as research candidates by default.
- Promote a segment to production candidate only when `usable_for_production_candidate=true`, `candidate_quality` is `usable` or better, `publish_risk=low`, `production_blockers=[]`, decode/preflight passes, and source rights are owned or approved.
- If a segment has `copyright_ip`, `face_or_creator`, `platform_watermark`, or `unapproved_logo`, it may inform script/B-roll planning but must not be attached to a final render automatically.

Runner implication:

- Batch timing varied enough to justify per-stage timing and targeted retry.
- The next runner upgrade should record frame extraction time, model call time, parse time, manifest write time, and retry reason per video.

## 13. Runner v0.3 Mixed Validation

Runner v0.3 adds:

- Per-stage timing: `ffprobe`, `frame_extraction`, `contact_sheet_generation`, `model_call`, `json_parse`, `output_write`, and `manifest_write`.
- Targeted retry metadata: frame extraction retry events, model fallback events, and JSON repair retry events.
- Source-rights inputs: `source_kind`, `rights_status`, and `allowed_use`.
- Deterministic promotion gate: model analysis can identify candidates, but the system decides whether a segment is `research_reference`, `production_candidate`, or `approved_production`.

Mixed validation report:

```text
/Volumes/Mac SSD/ParkourForge/broll/reports/timeline-batches/gemini-broll-timeline-v03-mixed-40.md
```

Input reports:

```text
/Volumes/Mac SSD/ParkourForge/broll/reports/timeline-batches/gemini-broll-timeline-v03-social-research-20.md
/Volumes/Mac SSD/ParkourForge/broll/reports/timeline-batches/gemini-broll-timeline-v03-approved-seed-20.md
```

Result:

- 40/40 videos analyzed successfully.
- Social research batch: 20 videos, 71 segments, 0 segments promoted to production.
- Approved seed batch: 20 videos, 20 segments, 19 segments promoted to `approved_production`.
- 1 owned seed asset was blocked because Gemini flagged `fake_ui`; rights alone are not enough for production approval.

Average timing:

- Social research batch:
  - `ffprobe`: 0.045s
  - `frame_extraction`: 1.278s
  - `contact_sheet_generation`: 0.070s
  - `model_call`: 15.187s
- Approved seed batch:
  - `ffprobe`: 0.046s
  - `frame_extraction`: 0.161s
  - `contact_sheet_generation`: 0.059s
  - `model_call`: 10.048s

Promotion gate:

- Social/downloaded clips default to `research_reference`.
- Owned/licensed/approved assets can become `production_candidate` or `approved_production`.
- The gate still blocks owned assets when any of these appear:
  - `fake_ui`
  - `wrong_brand`
  - `unapproved_logo`
  - `platform_watermark`
  - `face_or_creator`
  - `copyright_ip`
  - `unreadable_text`

Auto-attach policy:

- Retrieval may use timeline fields such as `slot_candidates`, `asset_intents`, `semantic_tags`, `candidate_quality`, `slot_confidence`, `timestamp_confidence`, `visual_summary`, `source_id`, `analysis_id`, `start_sec`, and `end_sec`.
- Final attachment must require `promotion_status` of `production_candidate` or `approved_production`, source rights approval, decode/preflight pass, brand playbook compatibility, and no material production blockers.
