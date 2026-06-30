# Cluely Brand Playbook

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

## 1. Identity

```yaml
brand_id: cluely
brand_name: Cluely
aliases:
  - Cluely
website_url:
asset_folder: public/assets/cluely
default_discount_code: cluelypeter20
```

## 2. Product Positioning

### One-Line Explanation

Cluely is a real-time AI overlay for calls, interviews, meetings, negotiations, and screen-based work that helps users understand context and respond better while the moment is happening.

### Core User

People who face high-pressure live conversations: job seekers, sales reps, founders, employees in meetings, candidates in interviews, and professionals who freeze when they need to answer quickly.

### Core Pain

The user has context before the call, but the live moment creates pressure: they forget details, miss cues, ramble, fail to negotiate, or cannot turn thoughts into a clear answer while others wait.

### Desired Outcome

The user wants to stay composed, understand what is being asked, and respond with relevant, structured answers in real time.

### Must Not Be Described As

- A guaranteed job, sale, raise, or negotiation win.
- Spyware, a hack, a leak, or a surveillance tool.
- A fake cybersecurity exploit.
- A replacement for knowing the topic.
- A generic note-taking app if the line needs real-time response support.
- A coding-interview-only tool.
- A salary-data product.

## 3. Claim Rules

### Official Facts

- Cluely can be framed as real-time help for calls, interviews, meetings, and screen-based work.
- Cluely helps users understand context and respond with better prompts or answers during live moments.
- Cluely is strongest when bridged from live pressure, blanking, meetings, interviews, negotiations, or communication stakes.

### Authorized Claims

- Helps users answer under live call pressure.
- Helps keep context visible during calls and interviews.
- Helps with interviews, meetings, negotiations, and work conversations.
- Helps when the user's brain freezes while others are waiting.

### Banned Claims

- Guarantees a sale, job, offer, or raise.
- Claims to secretly record, spy, hack, bypass, or break platform rules.
- Claims exact performance outcomes without source.
- Claims employer, platform, or customer endorsement without source.
- Claims it replaces preparation or subject knowledge entirely.

### Source Requirements

Require proof/source for:

- Job-market claims, salary claims, sales statistics, productivity statistics, or exact market numbers.
- Named company policies, AI meeting tool news, or workplace trend claims.
- Specific resources, templates, scripts, or tool lists.

## 4. Target Users

```yaml
target_users:
  - id: job_candidate
    description: Candidate handling recruiter screens, behavioral interviews, technical interviews, or hiring manager calls.
    pains: [blanking, rambling, forgetting resume details, weak answers]
    desired_results: [clear answers, confidence, better follow-up responses]
    likely_hooks: [interview_questions, recruiter_call_panic, behavioral_story_frameworks]
  - id: sales_rep
    description: Sales or customer-facing professional handling discovery, objection, demo, and negotiation calls.
    pains: [objections, pricing pressure, missed context, awkward pauses]
    desired_results: [sharper responses, better discovery, cleaner follow-up]
    likely_hooks: [sales_objections, client_call_pressure, pricing_negotiation]
  - id: meeting_worker
    description: Employee or founder who needs to speak clearly in meetings, reviews, pitches, and performance conversations.
    pains: [meeting brain freeze, forgotten context, difficult questions]
    desired_results: [structured answers, better presence, less panic]
    likely_hooks: [meeting_panic, performance_review, founder_pitch]
```

## 5. Hook Territories

```yaml
hook_territories:
  - id: live_call_brain_freeze
    label: Live call brain freeze
    hook_types: [pain, scenario]
    audience_pain: User blanks when everyone waits for an answer.
    proof_assets: [generated_image, workflow_screenshot]
    sample_hooks: ["The worst meeting moment is when everyone stops talking and your brain buffers."]
    product_bridge_fit: Bridge to real-time context and response support.
    banned_angles: [spyware, guaranteed_outcome]
  - id: recruiter_call_panic
    label: Recruiter call panic
    hook_types: [pain, scenario]
    audience_pain: Candidate forgets resume details or gives weak answers.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks: ["The recruiter call sounds easy until they ask why you left your last role."]
    product_bridge_fit: Bridge to live interview answer prompts.
    banned_angles: [fake_recruiter_claims]
  - id: behavioral_interview_answers
    label: Behavioral interview answers
    hook_types: [resource, misconception, scenario]
    audience_pain: Candidate cannot structure STAR stories under pressure.
    proof_assets: [source_screenshot, workflow_screenshot]
    sample_hooks: ["Knowing the STAR method does not help if you forget the story mid-answer."]
    product_bridge_fit: Bridge to keeping answer structure visible.
    banned_angles: [guaranteed_job]
  - id: salary_negotiation_call
    label: Salary negotiation call
    hook_types: [pain, scenario]
    audience_pain: User folds when compensation conversation gets uncomfortable.
    proof_assets: [source_screenshot, generated_image]
    sample_hooks: ["Salary negotiation is easy until the recruiter says, 'What number were you thinking?'"]
    product_bridge_fit: Bridge to response support, not salary-data proof.
    banned_angles: [guaranteed_raise, fake_salary_numbers]
  - id: sales_objection_handling
    label: Sales objection handling
    hook_types: [scenario, pain]
    audience_pain: Sales rep loses the thread when a prospect objects.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks: ["The hardest sales call is not the pitch. It is the first objection after the pitch."]
    product_bridge_fit: Bridge to live response prompts.
    banned_angles: [guaranteed_sale]
  - id: client_call_context_loss
    label: Client call context loss
    hook_types: [pain, scenario]
    audience_pain: User forgets prior context or next step during a call.
    proof_assets: [workflow_screenshot]
    sample_hooks: ["Client calls go sideways when you forget the one detail they already told you."]
    product_bridge_fit: Bridge to real-time context support.
    banned_angles: [surveillance_claims]
  - id: performance_review_questions
    label: Performance review questions
    hook_types: [scenario, pain]
    audience_pain: Employee cannot answer impact, growth, or compensation questions clearly.
    proof_assets: [generated_image, source_screenshot]
    sample_hooks: ["Performance reviews are just job interviews with someone who already knows your mistakes."]
    product_bridge_fit: Bridge to structured live answers.
    banned_angles: [guaranteed_promotion]
  - id: founder_pitch_qna
    label: Founder pitch Q&A
    hook_types: [scenario, pain]
    audience_pain: Founder handles investor/customer questions under pressure.
    proof_assets: [generated_image]
    sample_hooks: ["The pitch deck is easy. The Q&A is where founders start freestyle tap dancing."]
    product_bridge_fit: Bridge to keeping answer context visible.
    banned_angles: [guaranteed_funding]
  - id: meeting_notes_are_not_enough
    label: Meeting notes are not enough
    hook_types: [misconception]
    audience_pain: Notes help after the call, not during the pressure moment.
    proof_assets: [workflow_screenshot, concept_visual]
    sample_hooks: ["Meeting notes are useful after the meeting. They do not save you when the question hits live."]
    product_bridge_fit: Bridge to real-time overlay support.
    banned_angles: [note_taker_confusion]
  - id: remote_work_miscommunication
    label: Remote work miscommunication
    hook_types: [pain, scenario]
    audience_pain: User misses context in remote calls and async discussions.
    proof_assets: [source_screenshot, generated_image]
    sample_hooks: ["Remote work did not remove meetings. It just made every misunderstanding happen on camera."]
    product_bridge_fit: Bridge to live context and response clarity.
    banned_angles: [fake_remote_work_stats]
  - id: difficult_customer_question
    label: Difficult customer question
    hook_types: [scenario, pain]
    audience_pain: Support or success rep gets a hard question live.
    proof_assets: [workflow_screenshot]
    sample_hooks: ["Customer calls get real when they ask the one question your help doc forgot."]
    product_bridge_fit: Bridge to context-aware response support.
    banned_angles: [guaranteed_retention]
  - id: interview_question_lists
    label: Interview question lists
    hook_types: [resource, tool_list]
    audience_pain: Candidate saves questions but cannot answer live.
    proof_assets: [source_screenshot, official_page]
    sample_hooks: ["These interview questions are worth saving, but the list will not answer for you live."]
    product_bridge_fit: Resource gets preparation; Cluely supports live answer.
    banned_angles: [unsourced_list]
  - id: meeting_ai_news
    label: Meeting AI news
    hook_types: [news]
    audience_pain: User sees AI meeting tools changing work calls.
    proof_assets: [article, source_screenshot]
    sample_hooks: ["AI is entering meetings, but humans are still the ones freezing when asked a direct question."]
    product_bridge_fit: Bridge from trend to real-time call support.
    banned_angles: [fake_news]
  - id: negotiation_script_templates
    label: Negotiation scripts
    hook_types: [resource, scenario]
    audience_pain: User has template but cannot adapt when pushed back.
    proof_assets: [source_screenshot, workflow_screenshot]
    sample_hooks: ["Negotiation templates are helpful until the other person goes off-script."]
    product_bridge_fit: Bridge to adapting responses live.
    banned_angles: [guaranteed_raise]
  - id: answering_under_pressure
    label: Answering under pressure
    hook_types: [pain, misconception]
    audience_pain: User knows answer but cannot say it clearly.
    proof_assets: [generated_image]
    sample_hooks: ["You are not bad at your job. You are bad at answering while your pulse is in a group chat."]
    product_bridge_fit: Bridge to response structure in live moments.
    banned_angles: [shaming]
  - id: sales_discovery_questions
    label: Sales discovery questions
    hook_types: [resource, scenario]
    audience_pain: Rep misses good follow-up questions.
    proof_assets: [source_screenshot, workflow_screenshot]
    sample_hooks: ["The best sales reps do not pitch faster. They ask better follow-up questions."]
    product_bridge_fit: Bridge to live prompt support.
    banned_angles: [guaranteed_sale]
  - id: job_offer_call
    label: Job offer call
    hook_types: [scenario, pain]
    audience_pain: Candidate gets offer call and loses leverage.
    proof_assets: [generated_image, source_screenshot]
    sample_hooks: ["The offer call is where people accept too fast because silence feels illegal."]
    product_bridge_fit: Bridge to live negotiation prompts.
    banned_angles: [fake_offer_numbers]
  - id: presentation_qna
    label: Presentation Q&A
    hook_types: [scenario, pain]
    audience_pain: Presenter handles unexpected questions.
    proof_assets: [generated_image]
    sample_hooks: ["Presentations do not end on the last slide. They end when someone asks the question you avoided."]
    product_bridge_fit: Bridge to real-time response support.
    banned_angles: [guaranteed_promotion]
  - id: customer_demo_call
    label: Customer demo call
    hook_types: [scenario, pain]
    audience_pain: Rep/founder loses flow during product demo questions.
    proof_assets: [workflow_screenshot]
    sample_hooks: ["Product demos collapse when the customer asks about the one workflow you skipped."]
    product_bridge_fit: Bridge to context-aware prompts.
    banned_angles: [fake_customer_claims]
  - id: awkward_pause
    label: Awkward pause
    hook_types: [pain, scenario]
    audience_pain: User fills silence with weak rambling.
    proof_assets: [reaction_meme, generated_image]
    sample_hooks: ["An awkward pause can make a normal answer turn into a hostage video."]
    product_bridge_fit: Bridge to keeping next answer visible.
    banned_angles: [meme_only_video]
```

## 6. Product Bridge Patterns

```yaml
product_bridge_patterns:
  - id: prep_to_live_call
    use_when: Hook is a list, template, script, or prep resource.
    tension_line: "The resource helps before the call, but it does not adapt when the conversation changes."
    bridge_line: "Cluely helps keep context and response prompts visible while the call is happening."
    product_mechanism_line: "It is the real-time layer for the moment your brain starts buffering."
    forbidden_when: The script implies Cluely replaces preparation.
  - id: blanking_to_answer
    use_when: Hook is brain freeze, awkward silence, or direct question panic.
    tension_line: "The problem is not that you know nothing. It is that the answer disappears live."
    bridge_line: "Cluely helps you understand the question and respond in real time."
    product_mechanism_line: "It keeps the next useful answer close while everyone is waiting."
    forbidden_when: The script frames Cluely as secret surveillance.
  - id: negotiation_support
    use_when: Hook is salary, offer, pricing, sales, or negotiation pressure.
    tension_line: "Templates break the second the other person pushes back."
    bridge_line: "Cluely helps with the live response when the negotiation stops following the script."
    product_mechanism_line: "It keeps context and talking points in the moment."
    forbidden_when: The script guarantees a raise or sale.
  - id: meeting_context
    use_when: Hook is meeting, client call, customer call, or performance review.
    tension_line: "Notes help later, but the pressure is happening right now."
    bridge_line: "Cluely is the real-time call layer for context and answers."
    product_mechanism_line: "It helps turn the question into something you can answer clearly."
    forbidden_when: The line positions it as only a note taker.
```

## 7. Script Patterns

Use the parent SOP 8-line or 10-line format.

Brand voice:

- Fast, mischievous, practical, and call-focused.
- The pressure moment should happen before the product appears.
- Jokes should target awkward call dynamics, not the user's intelligence.
- Avoid cybersecurity, spyware, hack, or fake scandal language.

## 8. B-Roll Rules

Preferred visuals:

- Video-call UI, meeting room, calendar invite, recruiter call, sales call, customer demo, performance review, negotiation table.
- Phone/laptop live-call scenes with abstract UI.
- Checklist/template/resource screenshots when the hook uses a list.
- Approved Cluely logo, homepage, UI, or product reference after tension.
- Reaction memes only for panic, awkward silence, shock, or confusion.

Banned visuals:

- Spyware, hacking, surveillance camera, cybercrime, fake leak, fake HQ.
- Fake Cluely UI, fake pricing, fake login, fake checkout.
- Opening with Cluely logo unless direct ad is requested.
- Coding-only visuals unless the script is about an interview call.
- Salary charts as proof unless source is provided and the hook is negotiation-specific.

```yaml
broll_slot_rules:
  hook_graphic:
    preferred_asset_intents: [generated_image, source_screenshot, search_image]
    banned_asset_intents: [brand_asset_first, fake_hq, spyware_visual]
    notes: Start from the call pressure or resource, not the product.
  proof_source:
    preferred_asset_intents: [source_screenshot, official_page, workflow_screenshot]
    banned_asset_intents: [gif, unsourced_generated_image]
    notes: Required for stats, named tools, templates, or news.
  concept_visual:
    preferred_asset_intents: [generated_image, search_image]
    banned_asset_intents: [spyware_visual, fake_ui]
    notes: Use abstract call UI blocks and human pressure scenes.
  reaction_meme:
    preferred_asset_intents: [gif, local_asset, generated_image]
    banned_asset_intents: [proof_replacement]
    notes: Use for awkward pauses, blanking, confusion, and punchlines.
  product_bridge:
    preferred_asset_intents: [brand_asset, product_ui, homepage_screenshot]
    banned_asset_intents: [generated_product_ui, fake_pricing]
    notes: Product appears after live-call tension.
  cta_card:
    preferred_asset_intents: [brand_asset, local_asset, generated_image]
    banned_asset_intents: [wrong_brand_code]
    notes: CTA should usually be CALL, INTERVIEW, NEGOTIATE, or MEETING.
```

## 9. Visual References

Required folder shape:

```text
public/assets/cluely/
  logo/
  homepage/
  product-ui/
  approved-hook-graphics/
  approved-reaction/
  banned-examples/
  manifest.json
```

## 10. CTA Library

```yaml
cta_library:
  comment_keywords:
    - keyword: CALL
      use_when: General live-call, meeting, sales, or blanking hook.
      promise: live-call checklist
      example_line: "Comment CALL and I will send the live-call checklist."
    - keyword: INTERVIEW
      use_when: Recruiter, behavioral, or job-interview call hook.
      promise: interview answer checklist
      example_line: "Comment INTERVIEW and I will send the answer checklist."
    - keyword: MEETING
      use_when: Meeting, performance review, presentation, or client-call hook.
      promise: meeting response checklist
      example_line: "Comment MEETING and I will send the response checklist."
    - keyword: NEGOTIATE
      use_when: Salary, offer, pricing, or sales negotiation hook.
      promise: negotiation response template
      example_line: "Comment NEGOTIATE and I will send the response template."
  discount_codes:
    - code: cluelypeter20
      offer: Cluely discount
      use_when: Direct try-product CTA after live-call pressure.
      example_line: "Try Cluely before your next high-pressure call with code cluelypeter20."
  banned_ctas:
    - "Comment DSA" unless the video is specifically an interview-coding bridge.
    - "Comment SALARY" when the promise should be a live negotiation script, not salary data.
    - Any CTA promising a guaranteed job, sale, raise, or promotion.
```

## 11. QA Rules

Script fail conditions:

- Hook opens with a direct Cluely pitch without a direct-ad brief.
- Product appears before live-call tension.
- Script uses spyware, hack, leak, or surveillance framing.
- CTA uses another brand's code or promise.
- Claim guarantees a job, sale, raise, or promotion.

B-roll fail conditions:

- Product UI/logo appears as the first visual.
- Generated visual shows fake Cluely UI or readable fake call text.
- Proof line uses a meme as evidence.
- Visual implies spying or unauthorized recording.

Brand pass condition:

- The hook is about a live pressure moment, resource, or communication problem; Cluely appears late as the real-time answer/context layer; CTA matches the call scenario.

## 12. Machine Mapping

```yaml
machine_mapping:
  existing_company_config:
    id: cluely
    name: Cluely
    productDescription: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.productDescription
    contentAngles: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.contentAngles
    upperFunnelHookStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.upperFunnelHookStrategy
    bridgeLines: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.bridgeLines
    productSolutionLines: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.productSolutionLines
    engagementStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.engagementStrategy
    brollStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.brollStrategy
    discountCtaText: apps/web/config/brand.ts::COMPANY_CONFIGS.cluely.discountCtaText
  future_fields:
    hook_territories: docs/brand-playbooks/cluely.md::5
    product_bridge_patterns: docs/brand-playbooks/cluely.md::6
    broll_slot_rules: docs/brand-playbooks/cluely.md::8
    cta_library: docs/brand-playbooks/cluely.md::10
    qa_rules: docs/brand-playbooks/cluely.md::11
```

## 13. Open Questions

- Confirm official Cluely homepage and approved UI screenshots.
- Confirm if `cluelypeter20` is active and where it should appear.
- Confirm whether product visuals should show UI directly or only brand/homepage.
