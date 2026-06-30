# InterviewCoder Brand Playbook

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

## 1. Identity

```yaml
brand_id: interviewcoder
brand_name: InterviewCoder
aliases:
  - InterviewCoder
  - Interview Coder
website_url:
asset_folder: public/assets/interviewcoder
default_discount_code: interviewpeter20
```

## 2. Product Positioning

### One-Line Explanation

InterviewCoder is an AI interview assistant for coding interviews that helps candidates with approach, edge cases, complexity, tradeoffs, and answer structure during high-pressure technical rounds.

### Core User

Software engineering candidates preparing for or entering live technical interviews, especially candidates who understand concepts in practice mode but freeze, ramble, miss edge cases, or struggle to explain under pressure.

### Core Pain

The candidate can study resources, grind problems, and get interviews, but the live coding round adds time pressure, screen-share anxiety, interviewer silence, edge-case scrutiny, and explanation pressure.

### Desired Outcome

The user wants to stay composed in a real interview, structure the solution, explain tradeoffs clearly, catch edge cases, and avoid going blank while someone watches them code.

### Must Not Be Described As

- A guaranteed job offer.
- A guaranteed interview pass.
- A replacement for learning how to code.
- A fake Big Tech insider leak.
- A resume-writing product.
- A salary negotiation product.
- A generic chatbot with no interview context.
- A fake company scandal or "exposed" story.

## 3. Claim Rules

### Official Facts

- InterviewCoder helps with coding interview pressure.
- InterviewCoder can be framed around real-time help during live coding rounds.
- InterviewCoder helps candidates structure approaches, edge cases, complexity, and tradeoff explanations.
- InterviewCoder is used as a backup layer for moments where candidates freeze or ramble under interview pressure.

### Authorized Claims

- Helps with approach, edge cases, tradeoffs, and complexity while the candidate talks.
- Helps candidates avoid blanking during live coding pressure.
- Helps turn coding interview panic into a more structured explanation.
- Helps with DSA and system design interview moments when framed as interview support.
- Works best as the bridge after resources, job sites, GitHub repos, interview news, or hiring-market hooks.

### Banned Claims

- Guarantees a job, offer, callback, salary increase, or interview pass.
- Claims exact acceptance rates, pass rates, salary gains, or placement outcomes without a provided source.
- Claims specific company approval, endorsement, partnership, or use unless provided by source.
- Claims it hacks, leaks, bypasses, or breaks into interview systems.
- Claims it replaces preparation entirely.
- Claims any exact feature that is not in approved product facts.

### Source Requirements

These claims require proof assets or explicit source context:

- Any exact hiring statistic, layoff number, salary number, acceptance rate, or job-market claim.
- Any specific company policy, interview change, or AI hiring news.
- Any named GitHub repo, course, job board, tool, internship list, or resource.
- Any comparison against another product or platform.

## 4. Target Users

```yaml
target_users:
  - id: new_grad_swe
    description: New-grad software engineers competing for internships and entry-level roles.
    pains:
      - crowded applications
      - resume rejection
      - LeetCode panic
      - first live technical interview
    desired_results:
      - get interviews
      - explain solutions clearly
      - survive live coding pressure
    likely_hooks:
      - internship_sites
      - new_grad_hiring_news
      - resume_filtering
      - leetcode_freeze
  - id: career_switcher
    description: Candidates who learned coding through bootcamps, self-study, or adjacent technical roles.
    pains:
      - confidence gap
      - algorithm fundamentals under pressure
      - explaining thought process
    desired_results:
      - convert practice into interview performance
      - answer without freezing
    likely_hooks:
      - free_courses
      - coding_roadmaps
      - interview_misconceptions
      - live_round_pressure
  - id: experienced_swe
    description: Working engineers interviewing for better roles or Big Tech-style interviews.
    pains:
      - rusty DSA
      - system design ambiguity
      - tradeoff explanation
      - edge-case misses
    desired_results:
      - explain senior-level reasoning
      - avoid rambling
      - handle follow-up questions
    likely_hooks:
      - system_design_mistakes
      - big_tech_interview_news
      - compensation_motivated_job_switch
      - interviewer_followups
```

## 5. Hook Territories

Each territory is allowed only when the script can bridge to live coding, system design, interview explanation, or pressure under evaluation.

```yaml
hook_territories:
  - id: leetcode_brain_freeze
    label: LeetCode brain freeze
    hook_types: [pain, scenario, misconception]
    audience_pain: Candidate solves in practice but blanks when watched live.
    proof_assets: [workflow_screenshot, source_screenshot]
    sample_hooks:
      - "You can solve 200 LeetCode problems and still freeze on the first live round."
    product_bridge_fit: Bridge from practice knowledge to live explanation support.
    banned_angles: [guaranteed_pass, product_first_pitch]
  - id: system_design_pressure
    label: System design pressure
    hook_types: [pain, scenario, misconception]
    audience_pain: Candidate knows concepts but cannot structure tradeoffs live.
    proof_assets: [workflow_screenshot, concept_visual]
    sample_hooks:
      - "System design interviews are not testing if you know databases. They are testing if you can explain tradeoffs while stressed."
    product_bridge_fit: Bridge to real-time structure and tradeoff reminders.
    banned_angles: [fake_architecture_claims, guaranteed_senior_offer]
  - id: edge_case_misses
    label: Missed edge cases
    hook_types: [pain, scenario]
    audience_pain: Candidate gets the main solution but loses signal on edge cases.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks:
      - "Most coding interview failures happen after the solution looks done."
    product_bridge_fit: Bridge to catching edge cases before interviewer follow-up.
    banned_angles: [invented_stats]
  - id: interviewer_silence
    label: Interviewer silence panic
    hook_types: [pain, scenario]
    audience_pain: Candidate panics when the interviewer goes quiet.
    proof_assets: [generated_image, reaction_meme]
    sample_hooks:
      - "The scariest coding interview sound is the interviewer saying nothing."
    product_bridge_fit: Bridge to keeping the answer flow organized.
    banned_angles: [meme_only_video]
  - id: resume_gets_you_in
    label: Resume gets you in, interview filters you out
    hook_types: [misconception, pain]
    audience_pain: Candidate optimizes resume but fails the technical screen.
    proof_assets: [source_screenshot, workflow_screenshot]
    sample_hooks:
      - "Your resume can get you the call, but it cannot explain two pointers for you."
    product_bridge_fit: Bridge from application success to live interview support.
    banned_angles: [resume_product_confusion]
  - id: underrated_job_sites
    label: Underrated job sites
    hook_types: [resource, tool_list]
    audience_pain: Candidate is stuck on crowded mainstream job boards.
    proof_assets: [official_page, source_screenshot]
    sample_hooks:
      - "Stop applying only on LinkedIn. These smaller job boards can still get you interviews."
    product_bridge_fit: Resource gets interviews; InterviewCoder helps in live round.
    banned_angles: [fake_job_site, unsourced_list]
  - id: internship_sites
    label: Internship sites and lists
    hook_types: [resource, tool_list]
    audience_pain: Student cannot find fresh internship openings.
    proof_assets: [official_page, source_screenshot]
    sample_hooks:
      - "If you are hunting internships, save these sites before everyone else finds them."
    product_bridge_fit: Internship list creates opportunity; technical round creates pressure.
    banned_angles: [fake_openings]
  - id: github_interview_repo
    label: GitHub interview repo
    hook_types: [resource, proof]
    audience_pain: Candidate wants free prep material but still needs live execution.
    proof_assets: [repo, source_screenshot]
    sample_hooks:
      - "This GitHub repo can teach you the pattern, but it will not talk for you in the interview."
    product_bridge_fit: Repo teaches; product helps execute under pressure.
    banned_angles: [fake_repo, copied_private_content]
  - id: free_coding_courses
    label: Free coding courses
    hook_types: [resource, tool_list]
    audience_pain: Candidate needs low-cost prep path.
    proof_assets: [official_page, source_screenshot]
    sample_hooks:
      - "These free courses are useful, but most people still fail when the timer starts."
    product_bridge_fit: Course builds knowledge; bridge to live interview structure.
    banned_angles: [course_endorsement_without_source]
  - id: hiring_market_shift
    label: Hiring market shift
    hook_types: [news, data]
    audience_pain: Candidate faces more competition and fewer callbacks.
    proof_assets: [article, data_screenshot, source_screenshot]
    sample_hooks:
      - "The hiring market got tighter, which means every technical screen matters more."
    product_bridge_fit: Scarcer interviews make live performance more important.
    banned_angles: [fake_layoff_news, invented_numbers]
  - id: ai_hiring_tools
    label: AI hiring tools
    hook_types: [news, tool_list, misconception]
    audience_pain: Candidate feels screened by AI before and during interviews.
    proof_assets: [article, official_page, source_screenshot]
    sample_hooks:
      - "Companies are adding AI to hiring, but candidates are still freezing on human interviews."
    product_bridge_fit: Bridge to candidate-side real-time interview support.
    banned_angles: [spyware_claims, fake_ai_policy]
  - id: big_tech_interview_story
    label: Big Tech interview story
    hook_types: [news, scenario]
    audience_pain: Candidate wants to understand high-pressure interview expectations.
    proof_assets: [article, source_screenshot]
    sample_hooks:
      - "Big Tech interviews are not hard because the questions are magic. They are hard because every follow-up tests your thinking."
    product_bridge_fit: Bridge to structuring follow-up reasoning.
    banned_angles: [fake_company_claim, fake_leak]
  - id: dsa_pattern_misconception
    label: DSA pattern misconception
    hook_types: [misconception, resource]
    audience_pain: Candidate memorizes patterns but cannot adapt live.
    proof_assets: [workflow_screenshot, concept_visual]
    sample_hooks:
      - "Memorizing DSA patterns feels safe until the interviewer changes one condition."
    product_bridge_fit: Bridge to adapting solution explanation and tradeoffs.
    banned_angles: [anti_learning_claim]
  - id: mock_interview_gap
    label: Mock interview gap
    hook_types: [misconception, pain]
    audience_pain: Candidate practices alone but lacks live pressure.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks:
      - "Practicing alone does not recreate someone silently judging your code."
    product_bridge_fit: Bridge to live pressure support layer.
    banned_angles: [mock_interview_replacement_claim]
  - id: recruiter_screen_to_technical
    label: Recruiter screen to technical round
    hook_types: [scenario, pain]
    audience_pain: Candidate celebrates callback but is not ready for technical screen.
    proof_assets: [workflow_screenshot, source_screenshot]
    sample_hooks:
      - "The recruiter call is the easy part. The technical screen is where the panic starts."
    product_bridge_fit: Bridge from opportunity to technical execution.
    banned_angles: [recruiter_attack]
  - id: coding_assessment_timeout
    label: Coding assessment timeout
    hook_types: [pain, scenario]
    audience_pain: Candidate runs out of time or gets stuck on hidden tests.
    proof_assets: [workflow_screenshot, concept_visual]
    sample_hooks:
      - "The worst part of a coding assessment is watching one hidden test case ruin your confidence."
    product_bridge_fit: Bridge to edge-case thinking and structured debugging.
    banned_angles: [cheating_platform_claims]
  - id: explain_complexity
    label: Complexity explanation
    hook_types: [pain, misconception]
    audience_pain: Candidate codes but cannot explain Big O clearly.
    proof_assets: [workflow_screenshot, concept_visual]
    sample_hooks:
      - "Writing the code is one test. Explaining why it is O(n) is the second one."
    product_bridge_fit: Bridge to complexity explanation support.
    banned_angles: [fake_math_visuals]
  - id: follow_up_questions
    label: Interview follow-up questions
    hook_types: [scenario, pain]
    audience_pain: Candidate handles the base problem but collapses on follow-ups.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks:
      - "The first solution does not end the interview. The follow-up is where they find out if you understand it."
    product_bridge_fit: Bridge to tradeoff and edge-case support.
    banned_angles: [guaranteed_answer]
  - id: job_search_to_live_round
    label: Job search to live round
    hook_types: [resource, misconception]
    audience_pain: Candidate focuses on applications but underprepares for the round.
    proof_assets: [source_screenshot, official_page]
    sample_hooks:
      - "Job search resources get you interviews. They do not save you when the interviewer asks for a better solution."
    product_bridge_fit: Bridge from resource list to InterviewCoder as live-round support.
    banned_angles: [resource_only_without_bridge]
  - id: interview_red_flags
    label: Candidate interview red flags
    hook_types: [misconception, pain, tool_list]
    audience_pain: Candidate does not know what behavior makes them look weak.
    proof_assets: [source_screenshot, concept_visual]
    sample_hooks:
      - "The fastest way to look unprepared is not silence. It is rambling without a plan."
    product_bridge_fit: Bridge to structured answer flow.
    banned_angles: [shaming, unsourced_stats]
```

## 6. Product Bridge Patterns

```yaml
product_bridge_patterns:
  - id: resource_to_live_round
    use_when: Hook is a job site, repo, course, roadmap, checklist, or free resource.
    tension_line: "The resource can get you closer, but the live round is where people freeze."
    bridge_line: "That is where InterviewCoder helps keep the approach, edge cases, and complexity organized while you talk."
    product_mechanism_line: "It turns the question into a structure you can actually explain under pressure."
    forbidden_when: The script has not yet named a real resource or interview pressure.
  - id: practice_to_pressure
    use_when: Hook is LeetCode, DSA practice, mock prep, or pattern memorization.
    tension_line: "Practice mode is not the same as explaining while someone watches."
    bridge_line: "InterviewCoder is the backup layer for the part where pressure makes your brain go quiet."
    product_mechanism_line: "It helps with approach, tradeoffs, edge cases, and complexity in the moment."
    forbidden_when: The script implies no preparation is needed.
  - id: edge_case_rescue
    use_when: Hook involves hidden tests, failed follow-ups, or missed edge cases.
    tension_line: "The main solution is not enough if the interviewer catches the case you missed."
    bridge_line: "InterviewCoder helps surface edge cases before the follow-up destroys your confidence."
    product_mechanism_line: "It keeps the reasoning flow visible while you explain."
    forbidden_when: The script claims InterviewCoder guarantees correctness.
  - id: system_design_structure
    use_when: Hook involves system design, senior interviews, architecture, or tradeoffs.
    tension_line: "Knowing the words is not the same as structuring the answer live."
    bridge_line: "InterviewCoder helps keep the tradeoffs and answer structure in front of you."
    product_mechanism_line: "It gives you a cleaner path through requirements, bottlenecks, and choices."
    forbidden_when: The script invents architecture claims or company-specific interview rubrics.
  - id: interviewer_silence
    use_when: Hook is panic, blanking, interviewer silence, or rambling.
    tension_line: "When the interviewer goes quiet, most people start narrating panic."
    bridge_line: "InterviewCoder helps turn that panic into a structured answer flow."
    product_mechanism_line: "It keeps the next step, edge case, and explanation moving."
    forbidden_when: The line mocks the user instead of the situation.
  - id: scarce_opportunity
    use_when: Hook is hiring market, layoffs, competition, or fewer callbacks.
    tension_line: "When interviews are harder to get, wasting the live round hurts more."
    bridge_line: "InterviewCoder is the safety net for the technical screen you cannot afford to waste."
    product_mechanism_line: "It helps you explain the solution instead of freezing under the clock."
    forbidden_when: The script uses fake market statistics.
  - id: follow_up_defense
    use_when: Hook is interviewer follow-ups, optimization, complexity, or tradeoff questions.
    tension_line: "The follow-up is where memorized solutions start falling apart."
    bridge_line: "InterviewCoder helps you reason through tradeoffs instead of just reciting a pattern."
    product_mechanism_line: "It keeps the explanation grounded in approach, complexity, and edge cases."
    forbidden_when: The script presents the product as a magic answer bank.
  - id: cta_direct_try
    use_when: Final CTA after a live-round pressure script.
    tension_line: "If that is where you freeze, do not wait until the next interview to find out."
    bridge_line: "Try InterviewCoder before your next live coding round."
    product_mechanism_line: "Use interviewpeter20 when the CTA needs the offer code."
    forbidden_when: The hook promised a list or checklist that the CTA should deliver instead.
```

## 7. Script Patterns

### Default 8-Line Pattern

```text
Line 1: Hook about resource, pain, news, misconception, data, or scenario.
Line 2: Peter reaction that raises stakes.
Line 3: Proof source or specific example.
Line 4: Why this helps or matters.
Line 5: Tension: the resource/news/pain still fails in live interview pressure.
Line 6: Pressure scenario: timer, interviewer silence, edge cases, follow-up, screen share.
Line 7: Product bridge: InterviewCoder solves this exact pressure moment.
Line 8: CTA: comment keyword, checklist, or try-before-next-live-round line.
```

### Default 10-Line Pattern

```text
Line 1: Specific hook.
Line 2: Reaction / stakes.
Line 3: Proof source.
Line 4: Practical value.
Line 5: Common mistake / misconception.
Line 6: Tension before product.
Line 7: Live pressure scenario.
Line 8: Product bridge.
Line 9: Product mechanism.
Line 10: Topic-matched CTA.
```

### Brand Voice Rules

- Practical, blunt, tactical, and slightly chaotic.
- The joke should punch up at the hiring process or pressure moment, not at the candidate's intelligence.
- Scripts should feel like useful career/interview content with a late sponsor bridge.
- Avoid calm product walkthrough tone unless the brief asks for direct product education.
- Keep lines short enough to support fast captions and 2-second B-roll beats.

## 8. B-Roll Rules

### Preferred Visuals

- Coding interview UI or editor screenshot.
- LeetCode-style problem page or coding challenge visual.
- GitHub repo page for resource hooks.
- Job board, internship site, roadmap, or free-course screenshot.
- Video call / technical screen scene.
- DSA diagram, code, terminal, whiteboard, or system design visual.
- Recruiter email, calendar invite, or application portal screenshot when sourced.
- Peter/Stewie reaction or approved meme only for panic/punchline beats.
- InterviewCoder logo, homepage, product UI, or approved brand card for product bridge.

### Banned Visuals

- Fake InterviewCoder UI.
- Fake pricing page.
- Fake login or checkout page.
- Fake Big Tech interview leak.
- Fake company HQ.
- Hacker hoodie or cybercrime imagery.
- Product logo as the opening hook.
- Random meme as factual proof.
- Text-only cards that duplicate captions.
- Generated images with readable fake text, fake code, fake logos, or fake charts.

### Slot Rules

```yaml
broll_slot_rules:
  hook_graphic:
    preferred_asset_intents: [source_screenshot, search_image, generated_image]
    banned_asset_intents: [brand_asset_first, fake_logo, fake_hq]
    notes: Use resource/news/proof-style visual unless the hook is explicitly a reaction beat.
  proof_source:
    preferred_asset_intents: [source_screenshot, official_page, repo, workflow_screenshot]
    banned_asset_intents: [gif, unsourced_generated_image]
    notes: Proof must support the named claim or resource.
  concept_visual:
    preferred_asset_intents: [generated_image, search_image, local_asset]
    banned_asset_intents: [fake_ui, fake_chart, fake_logo]
    notes: Use for pressure, complexity, tradeoffs, edge cases, and interview room scenes.
  reaction_meme:
    preferred_asset_intents: [gif, local_asset, generated_image]
    banned_asset_intents: [source_screenshot_as_joke]
    notes: Cap at 2-3 slots per 8-10 line script unless intentionally meme-heavy.
  product_bridge:
    preferred_asset_intents: [brand_asset, product_ui, homepage_screenshot, logo]
    banned_asset_intents: [generated_product_ui, fake_pricing, fake_checkout]
    notes: Product visuals appear after tension, usually 65%-80% of script progress.
  cta_card:
    preferred_asset_intents: [brand_asset, generated_image, local_asset]
    banned_asset_intents: [wrong_brand_code, unrelated_keyword]
    notes: CTA must match topic: jobs list, interview checklist, repo, or try-before-live-round offer.
```

## 9. Visual References

Required folder shape:

```text
public/assets/interviewcoder/
  logo/
  homepage/
  product-ui/
  approved-hook-graphics/
  approved-reaction/
  banned-examples/
  manifest.json
```

Reference requirements:

- `logo`: transparent logo and square social-safe mark.
- `homepage`: current homepage screenshot.
- `product-ui`: approved UI screenshots only; no generated UI.
- `approved-hook-graphics`: coding interview, LeetCode, GitHub, job-board, and live-call proof examples.
- `approved-reaction`: Peter/Stewie and general meme reactions approved for panic, rejection, and confusion.
- `banned-examples`: hacker hoodie, fake scandal thumbnail, fake HQ, fake UI, random meme proof.

## 10. CTA Library

```yaml
cta_library:
  comment_keywords:
    - keyword: INTERVIEW
      use_when: Live coding, DSA, system design, or interview-freeze hook.
      promise: interview checklist
      example_line: "Comment INTERVIEW and I will send the live-round checklist."
    - keyword: JOBS
      use_when: Job site, internship, remote-job, or application resource hook.
      promise: job/resource list
      example_line: "Comment JOBS and I will send the list."
    - keyword: TECH
      use_when: Tech resource, GitHub repo, tool list, or career roadmap hook.
      promise: tech resource list
      example_line: "Comment TECH and I will send the resources."
    - keyword: DSA
      use_when: LeetCode, patterns, algorithms, edge cases, or complexity hook.
      promise: DSA checklist
      example_line: "Comment DSA and I will send the pattern checklist."
    - keyword: SYSTEM
      use_when: System design, architecture, senior interview, or tradeoff hook.
      promise: system design checklist
      example_line: "Comment SYSTEM and I will send the system design checklist."
  discount_codes:
    - code: interviewpeter20
      offer: InterviewCoder discount
      use_when: Direct try-product CTA after a pressure/live-round script.
      example_line: "Try InterviewCoder before your next live coding round with code interviewpeter20."
  dm_promises:
    - id: live_round_checklist
      promise: Live coding interview checklist.
      use_when: Interview freeze, DSA, system design, or follow-up hooks.
      example_line: "Comment INTERVIEW and I will DM the live-round checklist."
    - id: resource_list
      promise: Resource list from the video.
      use_when: Job sites, repos, courses, or tool lists.
      example_line: "Comment JOBS and I will DM the full list."
  banned_ctas:
    - "Comment CALL" unless the video is intentionally mapped to Cluely.
    - "Comment SALARY" unless the video is about compensation and not InterviewCoder.
    - Any CTA promising guaranteed interviews, guaranteed offers, or guaranteed pass.
```

## 11. QA Rules

### Script QA

Fail if:

- The first line is a direct InterviewCoder pitch.
- InterviewCoder appears before a tension line.
- The product appears before 60% of script progress without a direct-ad brief.
- The hook is outside interview, coding, career, job-search, hiring, or technical interview territory.
- The CTA uses another brand's keyword or code.
- The script implies guaranteed passing, cheating, hacking, or employer endorsement.

Needs review if:

- Product bridge is relevant but generic.
- Hook is career-adjacent but does not clearly lead to a technical interview.
- Proof/source is needed but not attached.
- Product placement is after 85% and feels bolted on.

Pass if:

- The script is useful without the product.
- The tension clearly leads to a live interview failure mode.
- InterviewCoder solves the pressure moment, not the whole career problem.
- CTA matches the territory.

### B-Roll QA

Fail if:

- Hook B-roll opens with InterviewCoder logo or product UI.
- Proof line uses a meme or generated image as factual proof.
- Product bridge uses fake product UI or fake pricing.
- More than 3 meme slots appear in a normal 8-10 line script.
- Directed B-roll has no source/proof slot for named resources.

Needs review if:

- Generated hook graphic is visually strong but too generic.
- Proof screenshot is credible but low resolution.
- Product visual is approved but appears too early.

Pass if:

- Hook visual is content-first.
- Proof visuals support claims.
- Product visual appears late and uses approved assets.
- Meme usage is sparse and intentional.

### Brand QA

Wrong-brand leakage checks:

- No Cluely CTA, call-assistant language, or meeting-specific promise unless the script is intentionally cross-brand.
- No Levels.fyi salary CTA, compensation benchmark promise, or negotiation checklist unless the hook is explicitly a job-offer bridge and approved.
- No Luel data marketplace language.

Claim checks:

- No guarantee claims.
- No invented exact statistics.
- No invented company endorsements.
- No fake scandal or leak.

Asset checks:

- Product visuals must come from `public/assets/interviewcoder/` or another approved source.
- Generated images cannot include fake UI, readable text, logos, or charts.

## 12. Machine Mapping

```yaml
machine_mapping:
  existing_company_config:
    id: interviewcoder
    name: InterviewCoder
    mentionAliases:
      - InterviewCoder
      - Interview Coder
    productDescription: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.productDescription
    officialFacts: future structured field from this playbook
    clientAuthorizedClaims: future structured field from this playbook
    scriptGuardrails: future structured field from this playbook
    contentAngles: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.contentAngles
    upperFunnelHookStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.upperFunnelHookStrategy
    bridgeLines: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.bridgeLines
    productSolutionLines: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.productSolutionLines
    engagementStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.engagementStrategy
    brollStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.brollStrategy
    discountCtaText: apps/web/config/brand.ts::COMPANY_CONFIGS.interviewcoder.discountCtaText
  future_fields:
    hook_territories: docs/brand-playbooks/interviewcoder.md::5
    product_bridge_patterns: docs/brand-playbooks/interviewcoder.md::6
    broll_slot_rules: docs/brand-playbooks/interviewcoder.md::8
    cta_library: docs/brand-playbooks/interviewcoder.md::10
    visual_references: docs/brand-playbooks/interviewcoder.md::9
    qa_rules: docs/brand-playbooks/interviewcoder.md::11
```

## 13. Open Questions

- Confirm the current official homepage URL and approved screenshots for `public/assets/interviewcoder/`.
- Confirm whether `interviewpeter20` is the only active code or one CTA option.
- Confirm if claims around "undetectable" should be used, softened, or banned in future scripts.
- Confirm whether product UI can be shown directly or should be abstracted to logo/homepage only.
