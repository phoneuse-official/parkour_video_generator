# Pipeline Execution SOP

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

Companion SOPs:

- `docs/sops/script-writing-sop.md`
- `docs/sops/broll-planning-and-acquisition-sop.md`

## 1. Goal

Define the end-to-end Create/Studio production flow from brand context to final QA handoff.

This SOP is the orchestration layer. It does not replace script or B-roll rules; it calls them in order.

## 2. Pipeline Inputs

```yaml
production_request:
  brand_id: string
  target_user_id: string
  hook_type: string
  content_territory_id: string
  brief: string
  direct_ad: false
  source_context:
    sources: []
    required_claims: []
  output_mode: script_only | planned_video | render_ready
```

Required machine sources:

- Matching `brand_playbooks/{brand_id}.yaml`.
- Current creative strategy SOP.
- Script Writing SOP.
- B-roll Planning and Acquisition SOP.

## 3. Execution Stages

### Stage 1: Brand and Territory Validation

Validate:

- `brand_id` exists.
- `target_user_id` exists or can be mapped.
- `content_territory_id` exists in brand playbook.
- `hook_type` is allowed for the territory.
- Brief does not request banned claims or banned visuals.

Output:

```yaml
brand_context:
  status: pass | needs_review | fail
  brand_id: string
  territory_id: string
  allowed_claims: []
  banned_claims: []
  allowed_ctas: []
  broll_rules: {}
  issues: []
```

### Stage 2: Script Generation

Use `docs/sops/script-writing-sop.md`.

Output:

- `script_plan`
- Labeled lines.
- Claim/source requirements.
- Product placement percent.
- CTA metadata.
- Script QA.

Gate:

- `fail`: stop and repair script.
- `needs_review`: continue only if issues are non-blocking source or wording issues.
- `pass`: continue.

### Stage 3: B-Roll Planning

Use `docs/sops/broll-planning-and-acquisition-sop.md`.

Output:

- Slot type per strong visual anchor.
- Asset intent.
- Source requirement.
- Readable text policy.
- Search queries.
- Generation prompts.
- Acquisition priority.
- Candidate metadata requirements.

Gate:

- Proof-required lines must plan real proof/source candidates.
- Product slots must plan approved brand assets.
- Generated slots must be text-free.

### Stage 4: Acquisition

Acquire candidates from:

1. Brand asset folder.
2. Local curated source/proof library.
3. Official pages and app/site screen recordings.
4. Public web screenshots or video clips.
5. Public social video candidates.
6. Search images.
7. GIF/reaction library.
8. Source-enhanced AI hook graphic.
9. Generic generated concept visuals.

Required candidate metadata:

```yaml
candidate:
  id: string
  slot_id: string
  asset_intent: string
  file_or_url: string
  source_url: string
  source_origin: official | public_web | social | generated | local | unknown
  rights_status: approved | public_candidate | generated | unknown
  publish_risk: low | medium | high | unknown
  brand_safety: pass | needs_review | fail
  decode_status: pass | fail | not_checked
  preflight_status: pass | fail | not_checked
  rejection_reason: string
```

Policy:

- All-world candidate discovery is allowed.
- Default auto-use is allowed.
- Decode/preflight and obvious brand-safety failures still block use.

### Stage 5: Auto Attach

Attach the best passing candidate for each B-roll slot.

Rules:

- Source-required slots cannot use generated proof.
- Product slots cannot use generated UI.
- Wrong-brand candidates fail.
- If no passing candidate exists, mark slot `needs_review` or `none`.

Output:

```yaml
attached_broll:
  slots:
    - line_id: string
      selected_candidate_id: string
      status: attached | none | needs_review | fail
      issues: []
```

### Stage 6: Render Readiness

Check:

- Audio/script lines exist.
- Captions fit.
- Minecraft/gameplay base layer exists.
- Character anchor exists.
- Attached media decodes.
- Video/image duration and dimensions are usable.
- Directed B-roll cut can render.

Failing media should trigger replacement or slot removal before render.

### Stage 7: Final QA

Run combined gates:

- Brand QA.
- Script QA.
- B-roll QA.
- Source/proof QA.
- Product placement QA.
- CTA QA.
- Render preflight QA.

Output:

```yaml
production_qa:
  status: pass | needs_review | fail
  blocking_issues: []
  warnings: []
  publish_notes: []
```

## 4. Repair Policy

Repair order:

1. Wrong brand, banned claim, or fake source.
2. Missing proof for factual claim.
3. Product too early or bridge not earned.
4. Broken or unsafe B-roll media.
5. CTA mismatch.
6. Weak hook visual.
7. Weak reaction/concept visual.

Do not repair by:

- Moving product earlier.
- Replacing proof with generated image.
- Generating fake product UI.
- Switching to another brand's CTA.
- Adding random memes to hide weak structure.

## 5. Completion Criteria

A planned video is render-ready when:

- Brand and territory validation passes.
- Script QA passes.
- B-roll plan has slot types and asset intents for all strong visual anchors.
- Source-required claims have real source candidates.
- Product B-roll uses approved brand references.
- CTA matches playbook.
- Attached assets pass decode/preflight.
- Final QA is `pass` or only has accepted non-blocking warnings.
