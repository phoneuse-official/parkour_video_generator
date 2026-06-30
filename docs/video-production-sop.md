# Product Video Production SOP

Version: `0.1`

Role: creative strategy source of truth.

This document defines the cross-brand creative rules for product-soft-ad short videos: content first, proof/context, tension, late product bridge, and topic-matched CTA. It is not the full pipeline execution manual.

Execution-level SOPs live in:

- `docs/sops/script-writing-sop.md`
- `docs/sops/broll-planning-and-acquisition-sop.md`
- `docs/sops/pipeline-execution-sop.md`

Brand-specific machine rules live in:

- `brand_playbooks/interviewcoder.yaml`
- `brand_playbooks/cluely.yaml`
- `brand_playbooks/levelsfyi.yaml`
- `brand_playbooks/dapital.yaml`

Source study:

- `/Volumes/Mac SSD/ParkourForge/research/interviewpeter-instagram/analysis/interviewpeter-10k-soft-ad-sop-extraction.md`
- `/Volumes/Mac SSD/ParkourForge/research/interviewpeter-instagram/metadata/videos-over-10k.tsv`
- `/Volumes/Mac SSD/ParkourForge/research/interviewpeter-instagram/analysis/contact-sheets-51`

## 1. Operating Principle

Every sponsored short must be content first and product second.

The viewer should feel the video is about a problem, opportunity, resource, news event, or social pressure they already care about. The product appears only after the script has created a specific tension that the product can credibly solve.

Default rule:

- Hook with audience-native content.
- Prove or contextualize the hook.
- Build a real pressure moment.
- Bridge to the product late.
- Use a CTA that matches the topic.

Do not write videos as direct product ads unless the brief explicitly asks for a direct ad.

## 2. Target Output Contract

The SOP should eventually drive these system outputs:

- Script outline
- 8-10 dialogue lines
- Per-line B-roll slot plan
- Source/proof attachment requests
- Hook AI graphic prompts
- Product bridge selection
- CTA generation
- QA gate results

Every generated video plan should be representable as:

```yaml
video_plan:
  brand_id: string
  target_user: string
  hook_type: news | pain | resource | misconception | data | scenario | tool_list
  content_territory: string
  script_structure:
    hook_line_ids: [string]
    proof_line_ids: [string]
    value_line_ids: [string]
    tension_line_ids: [string]
    product_bridge_line_ids: [string]
    cta_line_ids: [string]
  product_placement:
    first_product_line_index: number
    first_product_timeline_pct: number
  broll_slots:
    - line_id: string
      slot_type: hook_graphic | proof_source | concept_visual | reaction_meme | product_bridge | cta_card | none
      asset_intent: source_screenshot | source_video | screen_recording | social_video | brand_asset | product_ui | generated_image | search_image | gif | local_asset | none
      source_required: boolean
      readable_text_allowed: boolean
      generated_text_allowed: false
      anchor_phrase: string
      search_query: string
      source_url: string
      generation_prompt: string
      visual_reason: string
      risk_metadata:
        source_origin: official | public_web | social | generated | local | unknown
        publish_risk: low | medium | high | unknown
        rights_status: approved | public_candidate | generated | unknown
        brand_safety: pass | needs_review | fail
  cta:
    keyword: string
    promise: string
    offer_code: string
  qa:
    status: pass | needs_review | fail
    issues: [string]
```

## 3. Video Structure

### 3.1 Hook

The hook should not default to the sponsor or product.

Approved hook types:

- `news`: Google, OpenAI, Meta, H1B, AI tools, layoffs, hiring changes, market shifts.
- `pain`: unemployed, rejected resume, interview freeze, negotiation panic, live-call blanking.
- `resource`: remote job sites, internship lists, GitHub repos, free courses, templates, checklists.
- `misconception`: the popular advice is incomplete, the obvious platform is overcrowded, knowing theory is not enough.
- `data`: salary range, hiring rate, job market movement, compensation gap, company comparison.
- `scenario`: a specific live moment where the user gets stuck.
- `tool_list`: a credible list of tools or sites the target user can use.

Hard bans:

- Opening with "`{product}` is the best..."
- Opening with "You must use `{product}`..."
- Opening on the sponsor logo, company HQ, pricing page, or generic product card.
- Fake news, fake leaks, fake scandal, fake exposed thumbnails.
- Random meme hooks unrelated to the product's target user.
- Claims that cannot be supported by sources or approved brand facts.

Hook quality bar:

- The first 5 seconds must name a specific event, resource, pain, number, platform, or scenario.
- The hook should be understandable without knowing the product.
- The hook should map to one allowed brand hook territory.

### 3.2 Proof / Context

Every video needs at least one reason to believe the hook.

Preferred proof assets, in order:

1. Real source screenshot.
2. Official website, app page, repo, article, public report, job post, or salary data screenshot.
3. User workflow screenshot or UI reference.
4. Source-enhanced AI hook graphic for hook slots when grounded in a real source.
5. Concept visual only when the line is not making a factual claim.

Proof requirements:

- Any named company, repo, tool, job site, policy, salary claim, or market claim should have a proof plan.
- Proof does not need to fill the screen; small/medium overlays are valid.
- Captions carry the words; proof visuals support credibility.

### 3.3 Value

After proof, explain why the audience should care.

Allowed value frames:

- Gets you an interview.
- Saves time.
- Reduces competition.
- Shows the real market.
- Makes a hidden option visible.
- Helps avoid a common failure.
- Turns vague advice into a specific action.

Avoid generic value lines:

- "This is crazy."
- "This changes everything."
- "Nobody is talking about this."

These can appear only if followed immediately by specifics.

### 3.4 Tension

Before the product appears, the script must include at least one tension line.

Approved tension patterns:

- "But knowing this still is not enough."
- "The problem is, the real interview is where people freeze."
- "Resources get you started, but pressure is where most people break."
- "This sounds easy until someone is watching you live."
- "You are not missing information. You are missing live execution."
- "The list gets you the opportunity. The call is still the trap."

Tension requirements:

- The tension must connect the content hook to the product use case.
- The tension must describe a real user failure mode.
- The product should not appear before the tension unless the brief explicitly asks for direct product education.

### 3.5 Product Bridge

Default placement:

- First product mention should appear at 65%-80% of script progress.
- For 8 lines, target lines 6-7.
- For 10 lines, target lines 7-8.
- For 12 lines, target lines 8-10.

Product bridge rules:

- The product solves the tension, not the entire hook.
- The bridge should be one concrete use moment.
- The line should not overclaim beyond official brand facts.
- The product should not hijack the video topic.

Bad bridge:

```text
InterviewCoder is the best AI interview tool and everyone should use it.
```

Good bridge:

```text
The repo teaches the concept, but the live round is where people freeze. That is where InterviewCoder keeps the approach, edge cases, and complexity on screen while you talk.
```

### 3.6 CTA

The CTA must match the video's content territory.

Approved CTA patterns:

- "Comment JOBS and I will send the list."
- "Comment INTERVIEW and I will send the checklist."
- "Comment SALARY for the negotiation template."
- "Comment CALL for the live-call checklist."
- "Use code `{code}` for `{offer}`."

CTA requirements:

- Use the brand playbook's keyword library.
- Do not reuse another brand's discount code, keyword, or product promise.
- The promise must match the hook. A salary hook should not end with an unrelated interview checklist.

## 4. Script SOP

### 4.1 Script Shape

Default short dialogue format:

- 8-10 dialogue lines.
- Peter/Stewie or equivalent character anchor.
- One idea per line.
- Product appears after the tension.
- CTA is the final or penultimate line.

Recommended outline:

```text
Line 1: Hook
Line 2: Reframe / audience implication
Line 3: Proof / source / named resource
Line 4: Value / why it matters
Line 5: Tension / why this still fails
Line 6: Pressure scenario
Line 7: Product bridge
Line 8: CTA
```

Expanded outline:

```text
Line 1: Hook
Line 2: Reaction / stakes
Line 3: Proof source
Line 4: Practical value
Line 5: Common mistake
Line 6: Tension
Line 7: Live pressure scenario
Line 8: Product bridge
Line 9: Product mechanism
Line 10: CTA
```

### 4.2 Line Labels

Each script line should be labeled with one primary function:

- `hook`
- `reaction`
- `proof`
- `value`
- `misconception`
- `tension`
- `pressure_scenario`
- `product_bridge`
- `product_mechanism`
- `cta`

This label controls B-roll planning and QA.

### 4.3 Script QA

Before B-roll planning, check:

- The hook is about the user's world, not product self-promotion.
- The first 5 seconds are specific.
- At least one proof/context line exists.
- At least one tension line exists before product bridge.
- The product appears at 65%-80% of script progress by default.
- The CTA matches the hook territory.
- No old brand, wrong code, wrong CTA, or copied sponsor wording leaks into the script.
- Every claim is either sourced, official, or framed as opinion.
- The script can be split into 8-10 short dialogue lines.
- Every line can map to a B-roll slot type or deliberately map to `none`.

## 5. B-Roll SOP

### 5.1 Slot Types

Every visual beat must use one of these slot types:

| Slot type | Purpose | Preferred asset intent | Allowed line labels |
| --- | --- | --- | --- |
| `hook_graphic` | Make the first idea feel urgent and concrete | source screenshot, search image, generated image | `hook`, `reaction` |
| `proof_source` | Support a factual claim | source screenshot, official page, repo, data screenshot | `proof`, `value` |
| `concept_visual` | Visualize an abstract mechanism or pressure | generated image, search image, local asset | `value`, `misconception`, `pressure_scenario` |
| `reaction_meme` | Punchline, shock, confusion, rejection, panic | gif, local meme asset, approved reaction image | `reaction`, `misconception`, `pressure_scenario` |
| `product_bridge` | Show approved product/logo/UI/reference | brand asset, product screenshot, homepage screenshot | `product_bridge`, `product_mechanism` |
| `cta_card` | Show comment, DM, checklist, code, or offer action | generated card, brand asset, UI notification style | `cta` |
| `none` | No visual needed | none | any weak/filler/transition line |

### 5.2 Visual Type Mapping

Current code uses several B-roll visual types. Map SOP slot types to implementation types as follows:

| SOP slot type | Current implementation visual types |
| --- | --- |
| `hook_graphic` | `company_visual`, `person_visual`, `data_visual`, `generated`, `reaction_meme` |
| `proof_source` | `screenshot`, `source_receipt`, `company_visual`, `data_visual` |
| `concept_visual` | `generated`, `playbook_visual`, `person_visual` |
| `reaction_meme` | `reaction_meme` |
| `product_bridge` | `company_visual`, `screenshot` |
| `cta_card` | `generated`, `screenshot`, `company_visual` |
| `none` | `none` |

Future code should preserve the higher-level SOP slot type even if the resolver uses existing visual types.

### 5.3 Hook B-Roll

Default mix:

- 80% strong hook graphic, proof-style visual, or source-like visual.
- 20% approved meme only when the hook itself is a reaction hook.

Hook B-roll should not be:

- Sponsor logo first.
- Fake company HQ.
- Fake scandal thumbnail.
- Random reaction meme with no domain connection.
- Text-only board replacing the caption layer.

### 5.4 Proof B-Roll

Proof priority:

1. Real screenshot or source image.
2. Official website, repo, article, report, job post, or public data screenshot.
3. Product page or workflow screenshot when the line mentions a tool.
4. Source-enhanced AI hook graphic only for hook/concept slots, not as factual proof.
5. Concept image only when no factual proof is needed.

Proof visuals cannot be used to imply facts not in the script or source.

### 5.5 Meme B-Roll

Allowed meme moments:

- Doubt.
- Reversal.
- Embarrassment.
- Panic.
- Shock.
- Rejection.
- Punchline.

Meme caps:

- Do not use memes as evidence.
- Do not fill consecutive proof lines with memes.
- Do not make the whole video a meme montage.
- In an 8-10 line script, default max is 2-3 meme slots unless the creative brief explicitly requests a meme-heavy cut.

### 5.6 Product B-Roll

Product B-roll must come from approved brand references:

- Logo.
- Homepage screenshot.
- Product UI screenshot.
- Brand color/tone reference.
- Approved product card.
- Approved example videos or stills.

Hard bans:

- Invented product UI.
- Generated product concept visual on a product bridge line.
- Fake pricing page.
- Fake login page.
- Fake checkout screen.
- Fake sponsor scandal.
- Hacker hoodie visual unless explicitly approved by brand.
- Keeping a generated product fallback next to an approved brand/homepage/product visual.
- Company HQ image unless sourced and contextually relevant.

### 5.7 AI Graphic Generation

Generated B-roll should be used for:

- Hook concepts where no screenshot exists.
- Pressure scenarios.
- Conceptual comparisons.
- Human reaction moments when a GIF/search asset is weak.

Generated B-roll should not contain:

- Readable text.
- Fake logos.
- Fake UI.
- Fake product screens.
- Fake charts with numbers.
- Watermarks.
- Dialogue text.

Prompt requirements:

- Describe the physical scene/action/emotion.
- Do not quote the script line.
- Keep it grounded, phone-first, editorial, or clean cartoon depending on brand.
- Avoid psychedelic, horror, extreme, red/orange-dominated, or unusable abstract visuals.

## 6. Auto Attach SOP

Auto attach should resolve B-roll in this order:

1. Manual approved brand assets.
2. Local curated proof/source assets.
3. Fresh source screenshot from official page or credible public source.
4. Image search result from credible source.
5. Approved GIF/reaction library.
6. Generated image.
7. `none` if all options would violate visual rules.

Attachment rules:

- Brand/product slots must prefer local approved brand assets.
- Proof slots must prefer source screenshots over generated images.
- Generated images cannot satisfy factual proof.
- If an asset fails decode/preflight, retry with the next valid candidate.
- If all B-roll candidates fail, the script should still render with Minecraft/gameplay base layer and character/caption anchors.

## 7. Brand Playbook Layer

Each brand must have a playbook under `docs/brand-playbooks/`.

Required files:

- `docs/brand-playbooks/_template.md`
- `docs/brand-playbooks/interviewcoder.md`
- `docs/brand-playbooks/cluely.md`
- `docs/brand-playbooks/levelsfyi.md`

Each brand playbook must define:

- Product positioning.
- Target user.
- Core pain.
- Desired user outcome.
- What the product must not be described as.
- Hook territories.
- Product bridge patterns.
- Visual references.
- Banned visuals.
- CTA library.
- Claim guardrails.
- Machine-readable field mapping.

## 8. Machine Field Mapping

Brand playbook fields should map to or extend existing code fields in `apps/web/config/brand.ts`.

| Playbook field | Current / future code field |
| --- | --- |
| `brand_id` | `CompanyConfig.id` |
| `brand_name` | `CompanyConfig.name` |
| `aliases` | `CompanyConfig.mentionAliases` |
| `product_positioning` | `CompanyConfig.productDescription` |
| `official_facts` | `CompanyConfig.officialFacts` |
| `authorized_claims` | `CompanyConfig.clientAuthorizedClaims` |
| `claim_guardrails` | `CompanyConfig.scriptGuardrails` |
| `hook_territories` | `CompanyConfig.contentAngles` plus future structured territories |
| `upper_funnel_hook_rules` | `CompanyConfig.upperFunnelHookStrategy` |
| `product_bridge_patterns` | `CompanyConfig.bridgeLines` |
| `product_solution_lines` | `CompanyConfig.productSolutionLines` |
| `broll_rules` | `CompanyConfig.brollStrategy` |
| `cta_library` | `CompanyConfig.engagementStrategy`, `discountCtaText`, future structured CTA fields |
| `visual_references` | future asset manifest under `public/assets/{brand_id}/` |
| `banned_visuals` | future structured visual guardrails |

## 9. QA Gates

### 9.1 Script Gate

Fail if:

- Hook is a direct product pitch without explicit direct-ad brief.
- First 5 seconds are vague.
- No proof/context line exists.
- No tension line exists before product bridge.
- Product appears before 60% of script progress without reason.
- Product appears after 85% and CTA feels detached.
- CTA does not match the hook territory.
- Script mentions the wrong brand, code, CTA, product category, or unsupported claim.

Needs review if:

- Hook is relevant but not specific enough.
- Product bridge is plausible but generic.
- CTA is correct but weak.
- Source is needed but not yet attached.

Pass if:

- Hook, proof, tension, bridge, and CTA form one chain.
- Product solves the tension naturally.
- Script remains useful without the product mention.

### 9.2 B-Roll Gate

Fail if:

- B-roll slot types are missing for planned visual lines.
- Factual claim uses meme/generated image as proof.
- Product slot uses fake UI/logo/pricing/page or retains a generated product visual after a safe product bridge has been injected.
- Meme slots dominate the video.
- Asset cannot decode or fails render preflight.
- Directed B-roll cut cannot render.

Needs review if:

- Source screenshot is credible but low quality.
- Generated hook graphic is useful but visually generic.
- B-roll timing is too loose.
- Visual repeats too many times.

Pass if:

- Each planned visual has a slot type, asset intent, anchor phrase, and reason.
- Proof is credible.
- Product references are approved.
- Meme usage is sparse and intentional.
- Render preflight passes.

### 9.3 Brand Gate

Fail if:

- Script falls outside approved hook territories.
- Product is described as something the playbook bans.
- CTA keyword, discount code, or promise belongs to another brand.
- Visuals violate brand banned examples.
- Claims exceed official facts or authorized claims.

Needs review if:

- Territory is adjacent but not explicitly approved.
- Product bridge requires a new authorized claim.
- Visual reference folder is incomplete.

Pass if:

- Brand positioning, target user, bridge, visuals, and CTA all match the playbook.

## 10. Production Checklist

Before script generation:

- Select `brand_id`.
- Select target user and content territory.
- Select hook type.
- Confirm hook territory is allowed by brand playbook.
- Confirm needed proof/source type.

Before B-roll planning:

- Label each script line.
- Confirm product placement percent.
- Confirm tension appears before product.
- Confirm CTA source from brand playbook.

Before auto attach:

- Assign slot type to every visual beat.
- Assign asset intent.
- Confirm source-required slots.
- Confirm product slots use approved brand references.

Before render:

- Decode all attached assets.
- Confirm vertical output format.
- Confirm Minecraft/gameplay base layer is present.
- Confirm character anchor and captions remain legible.
- Confirm directed B-roll cut renders.

Before publishing:

- Re-run script, B-roll, brand, and render QA.
- Confirm no wrong-brand leakage.
- Confirm CTA keyword and code.
- Confirm final video is content-first, not product-first.

## 11. First Implementation Milestones

1. Keep this SOP as the human-readable source of truth.
2. Create brand playbooks for InterviewCoder, Cluely, and Levels.fyi.
3. Add 20 structured hook territories per brand.
4. Build visual reference folders for each brand:
   - `homepage`
   - `logo`
   - `product-ui`
   - `approved-hook-graphics`
   - `banned-examples`
5. Convert playbooks into machine-readable JSON/YAML once the markdown stabilizes.
6. Update script generation to read hook territories, bridge patterns, and CTA libraries from playbooks.
7. Update B-roll planning to preserve SOP slot type separately from implementation visual type.
8. Update auto attach to follow slot-type asset priority.
9. Add QA gates for script structure, product placement, visual proof, and brand leakage.
