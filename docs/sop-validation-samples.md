# SOP Validation Samples

Version: `0.1`

Purpose: test whether `docs/video-production-sop.md` and brand playbooks can drive script writing, B-roll planning, auto attach, CTA generation, and QA without relying on prompt intuition.

Current sample set:

- Brand: `interviewcoder`
- Playbook: `docs/brand-playbooks/interviewcoder.md`
- Sample count: 3

## Sample 1: GitHub Interview Repo Hook

```yaml
video_plan:
  brand_id: interviewcoder
  target_user: new_grad_swe
  hook_type: resource
  content_territory: github_interview_repo
  source_context:
    required: true
    source_needed: Public GitHub repo or curated interview-prep repo screenshot.
  script:
    - id: l1
      speaker: Stewie
      label: hook
      text: "This GitHub repo can teach you the coding patterns recruiters keep testing."
    - id: l2
      speaker: Peter
      label: reaction
      text: "Wonderful. Free homework with stars on it."
    - id: l3
      speaker: Stewie
      label: proof
      text: "It breaks problems into arrays, graphs, dynamic programming, and system design prep."
    - id: l4
      speaker: Peter
      label: value
      text: "So it gets me unstuck before I pay another course?"
    - id: l5
      speaker: Stewie
      label: tension
      text: "Yes, but reading the pattern is not the same as explaining it while someone watches."
    - id: l6
      speaker: Peter
      label: pressure_scenario
      text: "That is when my brain opens a blank Google Doc."
    - id: l7
      speaker: Stewie
      label: product_bridge
      text: "That is where InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk."
    - id: l8
      speaker: Peter
      label: cta
      text: "Comment DSA and I will send the repo plus the live-round checklist."
  script_structure:
    hook_line_ids: [l1]
    proof_line_ids: [l3]
    value_line_ids: [l4]
    tension_line_ids: [l5, l6]
    product_bridge_line_ids: [l7]
    cta_line_ids: [l8]
  product_placement:
    first_product_line_index: 7
    total_lines: 8
    first_product_timeline_pct: 75
  broll_slots:
    - line_id: l1
      slot_type: hook_graphic
      asset_intent: source_screenshot
      source_required: true
      anchor_phrase: "GitHub repo"
      search_query: "coding interview patterns GitHub repo"
      generation_prompt: ""
      visual_reason: "The hook names a resource, so the visual should look like the actual repo or a source-like repo screenshot."
    - line_id: l2
      slot_type: reaction_meme
      asset_intent: gif
      source_required: false
      anchor_phrase: "Free homework"
      search_query: ""
      generation_prompt: ""
      visual_reason: "Punchline beat; meme is allowed because it is not proof."
    - line_id: l3
      slot_type: proof_source
      asset_intent: source_screenshot
      source_required: true
      anchor_phrase: "arrays, graphs, dynamic programming"
      search_query: "coding interview GitHub repo arrays graphs dynamic programming"
      generation_prompt: ""
      visual_reason: "Proof line should show the repo sections or README."
    - line_id: l5
      slot_type: concept_visual
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "explaining it while someone watches"
      search_query: ""
      generation_prompt: "A tense live coding interview scene with a laptop, a video-call window shown as abstract blocks, and a candidate trying to explain code under pressure, no readable text"
      visual_reason: "Tension shifts from resource to live pressure."
    - line_id: l7
      slot_type: product_bridge
      asset_intent: brand_asset
      source_required: false
      anchor_phrase: "InterviewCoder"
      search_query: ""
      generation_prompt: ""
      visual_reason: "First product visual must use approved InterviewCoder brand or UI asset."
    - line_id: l8
      slot_type: cta_card
      asset_intent: local_asset
      source_required: false
      anchor_phrase: "Comment DSA"
      search_query: ""
      generation_prompt: "A phone comment notification moment with abstract UI blocks and a coding checklist vibe, no readable text"
      visual_reason: "CTA is tied to DSA repo/checklist."
  broll_plan:
    slots_ref: broll_slots
    density: strong_anchor_first
    hook_graphic_mode: source_enhanced_ai
    proof_readable_text_allowed: true
    generated_text_allowed: false
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, asset_intent: source_screenshot, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l3, asset_intent: source_screenshot, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l7, asset_intent: brand_asset, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta:
    keyword: DSA
    promise: repo plus live-round checklist
    offer_code: ""
  qa:
    status: pass
    issues: []
```

## Sample 2: Live Coding Freeze Pain Hook

```yaml
video_plan:
  brand_id: interviewcoder
  target_user: career_switcher
  hook_type: pain
  content_territory: leetcode_brain_freeze
  source_context:
    required: false
    source_needed: Optional LeetCode-style workflow screenshot; no factual market claim.
  script:
    - id: l1
      speaker: Peter
      label: hook
      text: "You can solve the problem alone and still fail when the interviewer watches."
    - id: l2
      speaker: Stewie
      label: reaction
      text: "Correct. Practice mode does not include eye contact and judgment."
    - id: l3
      speaker: Peter
      label: pressure_scenario
      text: "My mouse starts moving like it has student loans."
    - id: l4
      speaker: Stewie
      label: misconception
      text: "Because the test is not just code. It is explaining the plan, edge cases, and complexity out loud."
    - id: l5
      speaker: Peter
      label: tension
      text: "So knowing the answer still does not mean I can say it under pressure."
    - id: l6
      speaker: Stewie
      label: pressure_scenario
      text: "Exactly. The clock starts, the interviewer goes silent, and your structure disappears."
    - id: l7
      speaker: Peter
      label: product_bridge
      text: "So InterviewCoder is the backup layer for the part where my brain goes quiet?"
    - id: l8
      speaker: Stewie
      label: product_mechanism
      text: "It helps keep the approach, tradeoffs, edge cases, and complexity moving while you talk."
    - id: l9
      speaker: Peter
      label: cta
      text: "Try InterviewCoder before your next live coding round with code interviewpeter20."
  script_structure:
    hook_line_ids: [l1]
    proof_line_ids: []
    value_line_ids: [l4]
    tension_line_ids: [l5, l6]
    product_bridge_line_ids: [l7, l8]
    cta_line_ids: [l9]
  product_placement:
    first_product_line_index: 7
    total_lines: 9
    first_product_timeline_pct: 67
  broll_slots:
    - line_id: l1
      slot_type: hook_graphic
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "interviewer watches"
      search_query: ""
      generation_prompt: "A live coding interview from the candidate perspective, laptop on desk, silent video-call panel as abstract shapes, tense but clean editorial style, no readable text"
      visual_reason: "Pain hook does not need factual proof but needs a concrete live-interview visual."
    - line_id: l3
      slot_type: reaction_meme
      asset_intent: gif
      source_required: false
      anchor_phrase: "mouse starts moving"
      search_query: ""
      generation_prompt: ""
      visual_reason: "Punchline about panic; allowed meme slot."
    - line_id: l4
      slot_type: concept_visual
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "explaining the plan"
      search_query: ""
      generation_prompt: "A clean coding interview desk with abstract code blocks, a small edge-case checklist shape, and a complexity diagram made of non-readable symbols, no text"
      visual_reason: "Concept visual supports the mechanism without fake UI."
    - line_id: l6
      slot_type: concept_visual
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "interviewer goes silent"
      search_query: ""
      generation_prompt: "A candidate frozen at a laptop during a quiet technical interview, timer implied by a simple blank circular icon, no readable text"
      visual_reason: "Pressure scenario before product bridge."
    - line_id: l7
      slot_type: product_bridge
      asset_intent: brand_asset
      source_required: false
      anchor_phrase: "InterviewCoder"
      search_query: ""
      generation_prompt: ""
      visual_reason: "First product mention at 67%; use approved brand asset."
    - line_id: l9
      slot_type: cta_card
      asset_intent: brand_asset
      source_required: false
      anchor_phrase: "interviewpeter20"
      search_query: ""
      generation_prompt: ""
      visual_reason: "Direct offer CTA should use approved code and brand visual."
  broll_plan:
    slots_ref: broll_slots
    density: strong_anchor_first
    hook_graphic_mode: source_enhanced_ai
    proof_readable_text_allowed: true
    generated_text_allowed: false
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, asset_intent: generated_image, source_origin: generated, rights_status: generated, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
      - { slot_line_id: l3, asset_intent: gif, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l7, asset_intent: brand_asset, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta:
    keyword: ""
    promise: Try before next live coding round.
    offer_code: interviewpeter20
  qa:
    status: needs_review
    issues:
      - "No proof/source line is required for the personal pain hook, but pipeline should not force a proof screenshot for this sample."
```

## Sample 3: System Design Misconception Hook

```yaml
video_plan:
  brand_id: interviewcoder
  target_user: experienced_swe
  hook_type: misconception
  content_territory: system_design_pressure
  source_context:
    required: false
    source_needed: Optional system design prep screenshot or official course/resource if named.
  script:
    - id: l1
      speaker: Stewie
      label: hook
      text: "System design interviews are not testing if you memorized the word cache."
    - id: l2
      speaker: Peter
      label: reaction
      text: "Great, because I was about to say Redis and pray."
    - id: l3
      speaker: Stewie
      label: misconception
      text: "They are testing whether you can structure requirements, bottlenecks, tradeoffs, and failure modes live."
    - id: l4
      speaker: Peter
      label: value
      text: "So the answer is less vocabulary and more not sounding lost?"
    - id: l5
      speaker: Stewie
      label: tension
      text: "Exactly. Knowing the concepts is not enough when the interviewer keeps changing constraints."
    - id: l6
      speaker: Peter
      label: pressure_scenario
      text: "That is when my architecture becomes a haunted whiteboard."
    - id: l7
      speaker: Stewie
      label: product_bridge
      text: "InterviewCoder helps keep the structure and tradeoffs in front of you while you explain."
    - id: l8
      speaker: Peter
      label: product_mechanism
      text: "So I can move through requirements, bottlenecks, and edge cases without spiraling."
    - id: l9
      speaker: Stewie
      label: cta
      text: "Comment SYSTEM and I will send the system design interview checklist."
  script_structure:
    hook_line_ids: [l1]
    proof_line_ids: []
    value_line_ids: [l3, l4]
    tension_line_ids: [l5, l6]
    product_bridge_line_ids: [l7, l8]
    cta_line_ids: [l9]
  product_placement:
    first_product_line_index: 7
    total_lines: 9
    first_product_timeline_pct: 67
  broll_slots:
    - line_id: l1
      slot_type: hook_graphic
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "System design interviews"
      search_query: ""
      generation_prompt: "A clean system design interview scene with a whiteboard full of abstract architecture boxes and arrows, no readable labels, professional but tense"
      visual_reason: "Misconception hook needs visual context, not proof."
    - line_id: l2
      slot_type: reaction_meme
      asset_intent: gif
      source_required: false
      anchor_phrase: "say Redis and pray"
      search_query: ""
      generation_prompt: ""
      visual_reason: "Punchline beat."
    - line_id: l3
      slot_type: concept_visual
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "requirements, bottlenecks, tradeoffs"
      search_query: ""
      generation_prompt: "A structured architecture planning table with abstract blocks, arrows, server icons, bottleneck symbols, and no readable text"
      visual_reason: "Shows mechanism without fake source claims."
    - line_id: l5
      slot_type: concept_visual
      asset_intent: generated_image
      source_required: false
      anchor_phrase: "changing constraints"
      search_query: ""
      generation_prompt: "A technical interview whiteboard where blocks are being rearranged under pressure, with no readable words or labels"
      visual_reason: "Visualizes the tension before product."
    - line_id: l7
      slot_type: product_bridge
      asset_intent: brand_asset
      source_required: false
      anchor_phrase: "InterviewCoder"
      search_query: ""
      generation_prompt: ""
      visual_reason: "First product visual at 67%; use approved brand/reference asset."
    - line_id: l9
      slot_type: cta_card
      asset_intent: local_asset
      source_required: false
      anchor_phrase: "Comment SYSTEM"
      search_query: ""
      generation_prompt: "A phone comment action and abstract system design checklist moment, no readable text"
      visual_reason: "CTA promise matches system design territory."
  broll_plan:
    slots_ref: broll_slots
    density: strong_anchor_first
    hook_graphic_mode: source_enhanced_ai
    proof_readable_text_allowed: true
    generated_text_allowed: false
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, asset_intent: generated_image, source_origin: generated, rights_status: generated, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
      - { slot_line_id: l2, asset_intent: gif, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l7, asset_intent: brand_asset, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta:
    keyword: SYSTEM
    promise: system design interview checklist
    offer_code: ""
  qa:
    status: pass
    issues: []
```

## Validation Notes

- All three samples keep the first product mention at 67%-75% of script progress.
- The resource sample requires proof/source screenshots.
- The pain and misconception samples allow generated hook/concept visuals because they do not make specific factual claims.
- Product visuals are restricted to approved InterviewCoder assets.
- CTA keywords map back to the InterviewCoder CTA library: `DSA`, direct code, and `SYSTEM`.
- The samples expose one system nuance: the QA gate should require proof when factual claims are made, but should not force proof for personal pain/scenario hooks with no external claim.

## Brand Coverage Samples

These compact samples verify that every first-party brand has at least one script, B-roll plan, acquisition plan, and QA result under the new machine-rule layer.

### Coverage Sample A: InterviewCoder Resource-to-Live-Round

```yaml
video_plan:
  brand_id: interviewcoder
  target_user: new_grad_swe
  hook_type: resource
  content_territory: github_interview_repo
  script:
    - { id: l1, speaker: Stewie, label: hook, text: "This interview prep repo is useful, but it will not talk for you live.", source_required: true }
    - { id: l2, speaker: Peter, label: reaction, text: "Great. The repo has courage and I have sweat.", source_required: false }
    - { id: l3, speaker: Stewie, label: proof, text: "Use it for patterns, edge cases, and system design refreshers.", source_required: true }
    - { id: l4, speaker: Peter, label: tension, text: "But the live round is where I forget how arrays work.", source_required: false }
    - { id: l5, speaker: Stewie, label: product_bridge, text: "InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk.", source_required: false }
    - { id: l6, speaker: Peter, label: cta, text: "Comment DSA and I will send the repo plus the live-round checklist.", source_required: false }
  product_placement: { first_product_line_index: 5, total_lines: 6, first_product_timeline_pct: 67 }
  broll_plan:
    slots:
      - { line_id: l1, slot_type: hook_graphic, asset_intent: generated_image, source_required: true, readable_text_allowed: false, generated_text_allowed: false, anchor_phrase: "interview prep repo" }
      - { line_id: l3, slot_type: proof_source, asset_intent: source_screenshot, source_required: true, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "patterns, edge cases" }
      - { line_id: l4, slot_type: concept_visual, asset_intent: generated_image, source_required: false, readable_text_allowed: false, generated_text_allowed: false, anchor_phrase: "live round" }
      - { line_id: l5, slot_type: product_bridge, asset_intent: brand_asset, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "InterviewCoder" }
      - { line_id: l6, slot_type: cta_card, asset_intent: brand_asset, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "Comment DSA" }
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, source_origin: generated, rights_status: generated, publish_risk: low, brand_safety: pass, source_basis: "real repo screenshot", required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l3, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l5, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta: { keyword: DSA, promise: "repo plus live-round checklist", offer_code: "" }
  qa:
    status: pass
    issues: []
```

### Coverage Sample B: Cluely Live Call Pressure

```yaml
video_plan:
  brand_id: cluely
  target_user: job_candidate
  hook_type: scenario
  content_territory: recruiter_call_panic
  script:
    - { id: l1, speaker: Peter, label: hook, text: "The recruiter call sounds easy until they ask why you left your last role.", source_required: false }
    - { id: l2, speaker: Stewie, label: reaction, text: "That is when your brain opens airplane mode.", source_required: false }
    - { id: l3, speaker: Peter, label: value, text: "I had the answer before the call. It vanished when they waited.", source_required: false }
    - { id: l4, speaker: Stewie, label: tension, text: "Preparation helps, but live pressure is where people start rambling.", source_required: false }
    - { id: l5, speaker: Peter, label: product_bridge, text: "So Cluely keeps context and response prompts visible while the call is happening?", source_required: false }
    - { id: l6, speaker: Stewie, label: cta, text: "Comment INTERVIEW and I will send the recruiter-call answer checklist.", source_required: false }
  product_placement: { first_product_line_index: 5, total_lines: 6, first_product_timeline_pct: 67 }
  broll_plan:
    slots:
      - { line_id: l1, slot_type: hook_graphic, asset_intent: source_video, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "recruiter call" }
      - { line_id: l2, slot_type: reaction_meme, asset_intent: gif, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "airplane mode" }
      - { line_id: l4, slot_type: concept_visual, asset_intent: generated_image, source_required: false, readable_text_allowed: false, generated_text_allowed: false, anchor_phrase: "live pressure" }
      - { line_id: l5, slot_type: product_bridge, asset_intent: brand_asset, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "Cluely" }
      - { line_id: l6, slot_type: cta_card, asset_intent: brand_asset, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "Comment INTERVIEW" }
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, source_origin: social, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l2, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l5, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta: { keyword: INTERVIEW, promise: "recruiter-call answer checklist", offer_code: "" }
  qa:
    status: pass
    issues: []
```

### Coverage Sample C: Levels.fyi Offer Benchmark

```yaml
video_plan:
  brand_id: levelsfyi
  target_user: job_switcher
  hook_type: scenario
  content_territory: recruiter_says_competitive
  script:
    - { id: l1, speaker: Stewie, label: hook, text: "When a recruiter says the offer is competitive, ask competitive with what.", source_required: false }
    - { id: l2, speaker: Peter, label: reaction, text: "Competitive with my rent would be a strong start.", source_required: false }
    - { id: l3, speaker: Stewie, label: misconception, text: "Base salary is only one piece. Level, equity, bonus, and location change the real number.", source_required: false }
    - { id: l4, speaker: Peter, label: tension, text: "So negotiating without the range is just confidence cosplay.", source_required: false }
    - { id: l5, speaker: Stewie, label: product_bridge, text: "levels.fyi helps compare compensation by company, role, and level before you respond.", source_required: false }
    - { id: l6, speaker: Peter, label: cta, text: "Comment OFFER and I will send the offer review checklist.", source_required: false }
  product_placement: { first_product_line_index: 5, total_lines: 6, first_product_timeline_pct: 67 }
  broll_plan:
    slots:
      - { line_id: l1, slot_type: hook_graphic, asset_intent: generated_image, source_required: false, readable_text_allowed: false, generated_text_allowed: false, anchor_phrase: "competitive" }
      - { line_id: l3, slot_type: concept_visual, asset_intent: source_screenshot, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "base salary" }
      - { line_id: l4, slot_type: reaction_meme, asset_intent: gif, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "confidence cosplay" }
      - { line_id: l5, slot_type: product_bridge, asset_intent: product_ui, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "levels.fyi" }
      - { line_id: l6, slot_type: cta_card, asset_intent: brand_asset, source_required: false, readable_text_allowed: true, generated_text_allowed: false, anchor_phrase: "Comment OFFER" }
  acquisition_plan:
    discovery_scope: all_web
    default_auto_use: true
    candidates:
      - { slot_line_id: l1, source_origin: generated, rights_status: generated, publish_risk: low, brand_safety: pass, source_basis: "offer negotiation scenario", required_metadata: [decode_status, preflight_status] }
      - { slot_line_id: l3, source_origin: public_web, rights_status: public_candidate, publish_risk: medium, brand_safety: pass, required_metadata: [source_url, decode_status, preflight_status] }
      - { slot_line_id: l5, source_origin: local, rights_status: approved, publish_risk: low, brand_safety: pass, required_metadata: [decode_status, preflight_status] }
  cta: { keyword: OFFER, promise: "offer review checklist", offer_code: "" }
  qa:
    status: pass
    issues: []
```
