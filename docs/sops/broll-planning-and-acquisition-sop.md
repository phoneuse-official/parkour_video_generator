# B-Roll Planning and Acquisition SOP

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

Machine sources:

- `brand_playbooks/interviewcoder.yaml`
- `brand_playbooks/cluely.yaml`
- `brand_playbooks/levelsfyi.yaml`
- `/Volumes/Mac SSD/ParkourForge/research/interviewpeter-instagram/analysis/contact-sheets-51`
- `/Volumes/Mac SSD/ParkourForge/research/tech-peter-instagram-30k/analysis/tech-peter-30k-sop-extraction.md`
- `/Volumes/Mac SSD/ParkourForge/research/tech-peter-instagram-30k/*-instagram/analysis/contact-sheets`

## 1. Goal

Plan and acquire B-roll that makes the script more credible, more watchable, and more product-native without turning the video into a hard ad.

B-roll is not filler. Every B-roll slot must justify why it exists.

## 2. Default B-Roll Strategy

- Use strong-anchor-first density.
- Do not force B-roll on every line.
- Prioritize hook, proof, tension, product bridge, and CTA.
- Use video B-roll when it adds motion or workflow clarity.
- Use source-enhanced AI graphics for strong hooks.
- Keep real readable text in real proof screenshots.
- Keep generated images text-free.
- Match B-roll density to `script_mode`; tutorial and tool videos need more real screen/video anchors than generic soft ads.

Default structure for 45-70 seconds:

```text
0-3 sec: strongest hook visual
3-25 sec: proof/source/resource visuals
25-45 sec: value, tension, reaction, pressure visuals
65%-80%: product bridge visual
final beat: CTA visual
```

Recommended distribution for a default 8-10 line product soft-ad:

| Slot type | Target share | Default count |
| --- | ---: | ---: |
| `hook_graphic` | 10-15% | 1 |
| `proof_source` | 15-25% | 1-2 |
| `concept_visual` | 20-30% | 2 |
| `reaction_meme` | 15-25% | 1-2, max 3 |
| `product_bridge` | 10-15% | 1 |
| `cta_card` | 10-15% | 1 |
| `none` | 0-20% | allowed for weak filler |

Distribution is a guardrail, not a mechanical quota. A video can use fewer B-roll slots if the background gameplay carries weak lines better than forced visuals.

Distribution QA is an observe-only quality score, not a pass/fail gate. For normal 8-10 line shorts, the system evaluates absolute expected slot counts first and uses percentages only as explanatory metadata. Distribution drift should lower the B-roll distribution score and add weaknesses such as "proof/source low" or "reaction meme high"; it should not create SOP `issues` or force `needs_review` unless it also triggers a real hard-quality problem such as generated proof, fake product UI, wrong CTA, banned visuals, or a non-reaction meme.

Mode-specific distribution from 30k+ reference analysis:

| Script mode | Hook graphic | Proof/source | Screen recording/UI | Concept/diagram | Meme/reaction | Product/CTA | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `soft_ad_short` | 10-15% | 15-25% | 5-20% | 15-30% | 10-20% | 10-15% | Keep product late unless direct-ad brief. |
| `fix_tutorial` | 8-15% | 20-35% | 25-45% | 5-15% | 0-10% | 0-10% | Use real settings/workflow screens; no fake UI. |
| `technical_explainer` | 8-15% | 5-15% | 0-10% | 35-55% | 5-15% | 0-10% | Diagrams can repeat only when each beat adds meaning. |
| `tool_or_resource` | 10-20% | 20-35% | 15-30% | 10-20% | 5-15% | 10-18% | CTA card/comment visual is required when asking for keyword. |

High-performing references often use one strong visual every 2-4 seconds for `fix_tutorial` and `tool_or_resource` modes. For `technical_explainer`, unique-asset count can be lower, but mechanism visuals must remain visible long enough to teach.

## 3. Required Output

```yaml
broll_plan:
  brand_id: string
  visual_density: strong_anchor_first
  slots:
    - line_id: string
      line_label: string
      slot_type: hook_graphic | proof_source | concept_visual | reaction_meme | product_bridge | cta_card | none
      asset_intent: source_screenshot | source_video | screen_recording | social_video | brand_asset | product_ui | generated_image | search_image | gif | local_asset | none
      script_mode: soft_ad_short | fix_tutorial | technical_explainer | tool_or_resource
      source_required: boolean
      readable_text_allowed: boolean
      generated_text_allowed: false
      anchor_phrase: string
      search_query: string
      source_url: string
      generation_prompt: string
      reuse_reason: same_mechanism_new_step | before_after_comparison | source_reinforcement | none
      acquisition_priority: [string]
      risk_metadata:
        source_origin: official | public_web | social | generated | local | unknown
        publish_risk: low | medium | high | unknown
        rights_status: approved | public_candidate | generated | unknown
        brand_safety: pass | needs_review | fail
      qa:
        status: pass | needs_review | fail
        issues: [string]
```

## 4. Slot Types

| Slot type | Use when | Preferred asset intent |
| --- | --- | --- |
| `hook_graphic` | First visual anchor; news/resource/pain/data/scenario hook, recognizable public figure, or recognizable meme that immediately frames the topic. | `source_screenshot`, `source_video`, `screen_recording`, `authority_speaker_video`, `recognizable_meme`, `generated_image` |
| `proof_source` | Factual claim, named resource, product page, repo, salary, job post, data. | `source_screenshot`, `source_video`, `screen_recording` |
| `concept_visual` | Pressure, misconception, mechanism, abstract failure mode. | `generated_image`, `search_image`, `source_video` |
| `reaction_meme` | Punchline, panic, disbelief, awkward silence, rejection. | `gif`, `social_video`, `local_asset` |
| `product_bridge` | First product mention or product mechanism. | `brand_asset`, `product_ui`, `homepage_screenshot`, `screen_recording` |
| `cta_card` | Comment keyword, DM promise, code, checklist, download. | `brand_asset`, `local_asset`, `generated_image`, `screen_recording` |
| `none` | Weak filler, transition, abstract line with no visual anchor. | `none` |

Authority speaker hook/proof:

- Named public figures in real speeches, interviews, hearings, or press conferences can satisfy `hook_graphic` or `proof_source` when the script line explains who they are and why the clip matters.
- For market/finance products, recognizable authority faces or meme moments can be the strongest first-3s B-roll because they create instant topic recognition and curiosity.
- Prefer clean original/no-subtitle footage. Hardcoded social captions are lower-quality and should default to `needs_review` unless explicitly approved.
- The source audio does not need to be used. Dialogue anchors can translate the implication for viewers, e.g. "Powell says one sentence and markets reprice" or "Dimon is warning about liquidity again."
- Do not use a meme as proof when a factual market claim depends on a person, event, or source.

Mode-specific slot requirements:

- `fix_tutorial`: must include real UI/screen recording for the exact setting, menu path, app workflow, before/after test, or result.
- `technical_explainer`: must include at least one mechanism visual such as a diagram, architecture sketch, code/system view, or clean concept visual.
- `tool_or_resource`: must include a real source page, repo, official page, product UI, or screen recording before a value claim.
- `soft_ad_short`: must include proof before tension when the hook names a fact, resource, tool, company, or number.

## 5. Acquisition Priority

Default global priority:

1. Approved brand assets.
2. Local curated source/proof assets.
3. Official page screenshot or screen recording.
4. Public source screenshot, screen recording, or video clip.
5. Social video candidate.
6. Search image.
7. GIF/reaction library.
8. Source-enhanced AI hook graphic.
9. Generic generated concept visual.
10. `none`.

For hook slots:

- Prefer source-enhanced AI graphic when it can be grounded in a real screenshot, article, repo, data, or public page.
- The generated hook graphic may dramatize the source, but cannot invent readable text, logos, UI, charts, or product screens.

For proof slots:

- Real source wins.
- Readable text is allowed if it comes from a real screenshot, real source video, real page, or real social capture.
- Generated images cannot satisfy factual proof.

For step-by-step proof:

- A real UI screenshot or screen recording can satisfy both `proof_source` and `screen_recording/UI` if it shows the exact step.
- Settings/menu visuals must be readable enough for a reviewer to verify the path.
- Before/after visuals must show a real measured change, source state, or workflow result.

For product slots:

- Use only approved brand assets, homepage screenshot, product UI screenshot, or approved screen recording.
- Never generate product UI, pricing, login, checkout, dashboard, or logo.
- If a product line already has a generated concept visual, do not keep it as a second product visual. Replace or filter it so the product bridge contains only approved brand/homepage/product UI/screen-recording visuals.
- A safe product bridge injection must not coexist with an unsafe generated product plan on the same line; QA treats the remaining generated plan as a product-bridge failure.

## 6. Video B-Roll

Allowed video sources:

- Website or app screen recordings.
- Product or workflow recordings.
- Public videos from web/social platforms.
- Public news clips or public event clips.
- Local approved video assets.

Default policy:

- All-world candidate discovery is allowed.
- Auto use is allowed by default.
- Every candidate still keeps metadata: source URL, origin, publish risk, rights status, brand safety, decode status, and preflight status.
- A candidate that fails decode/preflight or obvious brand-safety checks cannot be used.

Video B-roll is preferred when:

- The line describes a workflow, app/site, scrolling list, product use, live call, compensation table, repo, social clip, or proof moment.
- A still image would feel static or fail to show the action.
- The line teaches a setting path, app workflow, terminal command, search flow, product interaction, or page-to-page comparison.

Video B-roll must not:

- Use irrelevant viral clips as proof.
- Use unrelated people/products/logos that imply false endorsement.
- Show fake UI or fabricated source material.
- Override captions or make text unreadable.

Video B-roll quality floor:

- Prefer captured website/app/product/workflow video over generic stock motion.
- Use motion to reveal a real change: scroll, click path, terminal output, settings toggle, table scan, or product interaction.
- Do not use video purely because it moves; if the motion does not explain or prove the line, use a still proof screenshot or no B-roll.
- If a video candidate is a public/social clip, record `source_url`, `origin`, `rights_status`, `decode_status`, `duration_sec`, and `brand_safety`.

## 7. AI Generation Rules

Generated B-roll is allowed for:

- Source-enhanced hook graphics.
- Concept visuals.
- Pressure scenes.
- Abstract comparison scenes.
- Character reactions when GIF/search is weak.

Generated B-roll must not contain:

- Readable words, letters, numbers, subtitles, captions, labels, signs, speech bubbles, UI copy, chart labels, or watermarks.
- Fake logos.
- Fake product UI.
- Fake screenshots.
- Fake salary tables, job posts, or repos.
- Fake pricing/login/checkout pages.

Generation prompts must:

- Describe physical scene, action, and emotion.
- Avoid quoting dialogue.
- Keep screens blank or abstract.
- Use source context as visual grounding without recreating source text.

## 8. Meme Rules

Use memes only for:

- Panic.
- Confusion.
- Awkward silence.
- Shock.
- Rejection.
- Punchline.
- Disbelief.
- Situation metaphors such as buying the top, holding through pain, selling before a pump, trading stress, FOMO after a move, or funny market direction visuals.

Default cap:

- 8-10 line script: max 2-3 meme slots.
- Meme-heavy creative requires explicit brief.

Memes cannot:

- Prove factual claims.
- Replace source screenshots.
- Replace authority/source clips when the line is making a factual market claim.
- Fill consecutive proof lines.
- Carry product claims.
- Serve as CTA unless the brand playbook explicitly allows that visual family.
- Come from banned random visual families for the brand.

Brand-specific examples:

- Cluely must not use random animal, anime, streamer, podcast, or unrelated viral reaction clips as main B-roll.
- InterviewCoder can use panic/confusion/rejection memes, but not as proof for repos, tools, coding screens, or product claims.
- Levels.fyi can use salary-shock memes, but not investment-advice memes or money clips as proof.

Reference scrape adjustment:

- Meme share should usually be lower for `fix_tutorial`, `technical_explainer`, and `tool_or_resource` modes than for generic soft-ad shorts.
- Meme can punctuate confusion, shock, or punchline, but the main visual engine should be proof/source, real UI, or mechanism visuals.
- Consecutive meme slots are a smell unless the brief is explicitly meme-led.

## 8.1 Visual Quality Gates

B-roll quality fails or needs review even when the slot distribution looks correct.

Hard failures:

- `proof_source` uses generated image, meme, or unrelated concept visual.
- `product_bridge` uses generated product UI, generated product concept visual, fake product screen, fake pricing, fake login, fake dashboard, or wrong brand.
- Generated visual contains readable text, numbers, logos, charts, UI, or fake screenshots.
- Meme comes from a banned brand visual family.
- Meme is used as factual evidence.

Needs review:

- Meme appears on a non-reaction line.
- CTA uses a reaction meme instead of a branded CTA card, comment visual, or approved local asset.
- Product bridge uses a generic visual instead of homepage, product UI, brand asset, or screen recording.
- Slot distribution is outside the recommended range.
- Hook graphic is technically present but visually weak, cropped, incomplete, or not understandable in the first second.
- `fix_tutorial` describes a setting or workflow without a real UI/screen recording candidate.
- `technical_explainer` has no mechanism visual.
- `tool_or_resource` uses free/open-source/unlimited/alternative claims without source proof.
- Reused B-roll has no `reuse_reason`.

Reuse is allowed only when:

- `same_mechanism_new_step`: the same diagram explains a new part of the mechanism.
- `before_after_comparison`: the same source/result visual supports a before/after contrast.
- `source_reinforcement`: the same source screenshot is revisited to remind viewers of the factual basis.

Reuse is not allowed when it is only filling an empty slot.

## 9. Auto Attach Rules

Auto attach must evaluate:

- Slot type.
- Asset intent.
- Source requirement.
- Brand playbook rules.
- Candidate source metadata.
- Decode/preflight status.
- Brand safety.

Auto attach can use the first candidate that:

- Matches the slot type and anchor phrase.
- Does not violate banned visuals.
- Has usable media dimensions/duration.
- Decodes successfully.
- Passes obvious brand-safety checks.

If no candidate passes:

- Use next acquisition priority.
- For proof slots, do not fall back to generated proof.
- For product slots, do not fall back to generated product UI.
- For product slots, do not append a generated fallback next to an approved brand asset; replace unsafe product visuals or mark the extra slot `none`.
- If all safe candidates fail, set slot to `none` or `needs_review`.

## 10. QA

B-roll fails when:

- Source-required slot has no real source.
- Generated image is used as proof.
- Generated image contains readable text or fake UI.
- Product visual is unapproved or fake.
- Candidate fails decode/preflight.
- Wrong brand appears.
- Meme is used as evidence.

B-roll needs review when:

- Public/social video has unknown rights status.
- Source is low resolution but relevant.
- Hook graphic is grounded but visually generic.
- Candidate is relevant but could imply endorsement.

B-roll passes when:

- Every strong visual anchor has slot type, asset intent, source requirement, and QA status.
- Real proof is used for factual claims.
- Generated visuals are text-free and non-fake.
- Product assets are approved.
- Final distribution follows front-strong, middle-proof/tension, late-product structure.
