# Levels.fyi Brand Playbook

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

## 1. Identity

```yaml
brand_id: levelsfyi
brand_name: levels.fyi
aliases:
  - levels.fyi
  - Levels.fyi
  - Levels
  - levels
website_url: https://www.levels.fyi
asset_folder: public/assets/levelsfyi
default_discount_code: LEVELS
```

## 2. Product Positioning

### One-Line Explanation

levels.fyi helps tech workers compare compensation, salary bands, total compensation, leveling, offers, and company pay data so they can evaluate and negotiate offers with better market context.

### Core User

Tech workers, software engineers, candidates, new grads, and experienced employees comparing offers, levels, base salary, equity, bonus, location, and company compensation bands.

### Core Pain

The user has an offer, recruiter conversation, or compensation decision, but does not know whether the level, base, equity, bonus, or total compensation is fair.

### Desired Outcome

The user wants to understand real market ranges, compare offers, avoid being under-leveled or underpaid, and negotiate with better information.

### Must Not Be Described As

- A guaranteed salary increase.
- A job placement service.
- An interview assistant.
- A call assistant.
- A fake leaked salary database.
- A source for invented exact numbers.
- A replacement for legal, tax, immigration, or financial advice.

## 3. Claim Rules

### Official Facts

- levels.fyi publishes compensation and leveling data for technology roles.
- levels.fyi helps compare salary, equity, bonus, and total compensation across companies and levels.
- levels.fyi is commonly used by tech workers to benchmark offers and negotiate compensation.

### Authorized Claims

- Helps users compare total compensation across companies, roles, levels, and locations.
- Helps users understand salary bands before negotiating.
- Helps users benchmark offers using market context.
- Helps users see that base salary is only one part of compensation.

### Banned Claims

- Guarantees a raise, offer, promotion, or negotiation win.
- Invents exact salaries, company pay numbers, or offer details without source.
- Claims exclusive leaked compensation data.
- Claims company endorsement or partnership without source.
- Gives legal, tax, immigration, or financial advice.

### Source Requirements

Require proof/source for:

- Any exact salary, total compensation, equity, bonus, level, or company comparison.
- Any market trend, pay gap, new grad salary claim, or negotiation statistic.
- Any public article, report, or company pay news.

## 4. Target Users

```yaml
target_users:
  - id: new_grad_offer
    description: New grad evaluating first tech offer.
    pains: [unknown_level, base_vs_tc_confusion, fear_of_negotiating]
    desired_results: [understand_offer, compare_market, negotiate_confidently]
    likely_hooks: [new_grad_salary_gap, offer_breakdown, company_comparison]
  - id: experienced_swe
    description: Engineer comparing companies, levels, and total compensation.
    pains: [under_leveling, equity_confusion, competing_offers]
    desired_results: [benchmark_level, compare_tc, negotiate_with_data]
    likely_hooks: [leveling_mismatch, faang_comp, equity_vs_base]
  - id: job_switcher
    description: Candidate switching roles and deciding whether an offer is worth it.
    pains: [recruiter_vague_range, location_adjustment, bonus_equity_confusion]
    desired_results: [know_range, avoid_lowball, evaluate_total_package]
    likely_hooks: [offer_lowball, recruiter_range, location_pay]
```

## 5. Hook Territories

```yaml
hook_territories:
  - id: offer_lowball
    label: Lowball offer
    hook_types: [pain, scenario]
    audience_pain: Candidate receives an offer but does not know if it is low.
    proof_assets: [source_screenshot, data_screenshot]
    sample_hooks: ["The easiest way to accept a lowball offer is not knowing it is lowball."]
    product_bridge_fit: Bridge to checking market bands before accepting.
    banned_angles: [guaranteed_raise, fake_offer]
  - id: total_comp_confusion
    label: Total compensation confusion
    hook_types: [misconception, resource]
    audience_pain: User compares base salary but ignores equity and bonus.
    proof_assets: [data_screenshot, workflow_screenshot]
    sample_hooks: ["Base salary is not the offer. It is one line in the offer."]
    product_bridge_fit: Bridge to comparing base, equity, bonus, and TC.
    banned_angles: [financial_advice]
  - id: equity_vs_base
    label: Equity versus base
    hook_types: [misconception, data]
    audience_pain: User cannot evaluate equity-heavy offers.
    proof_assets: [source_screenshot, data_screenshot]
    sample_hooks: ["A bigger equity number does not always mean a better offer."]
    product_bridge_fit: Bridge to total compensation comparison.
    banned_angles: [tax_advice, investment_advice]
  - id: leveling_mismatch
    label: Leveling mismatch
    hook_types: [pain, scenario]
    audience_pain: Candidate gets a title that does not match pay or responsibility.
    proof_assets: [source_screenshot, data_screenshot]
    sample_hooks: ["The title can sound senior while the level quietly keeps your pay lower."]
    product_bridge_fit: Bridge to checking levels and bands.
    banned_angles: [fake_company_levels]
  - id: recruiter_says_competitive
    label: Recruiter says competitive
    hook_types: [scenario, pain]
    audience_pain: Candidate hears vague pay language without a real range.
    proof_assets: [generated_image, source_screenshot]
    sample_hooks: ["When a recruiter says competitive, your next question should not be based on vibes."]
    product_bridge_fit: Bridge to market data before negotiating.
    banned_angles: [recruiter_attack]
  - id: new_grad_salary_gap
    label: New grad salary gaps
    hook_types: [data, pain]
    audience_pain: New grads do not know how much offers can differ.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["Two new grad offers can sound similar and still be wildly different in total comp."]
    product_bridge_fit: Bridge to comparing levels and TC.
    banned_angles: [invented_numbers]
  - id: senior_staff_gap
    label: Senior versus staff compensation
    hook_types: [data, misconception]
    audience_pain: Experienced engineer does not understand level-based pay jumps.
    proof_assets: [data_screenshot]
    sample_hooks: ["The jump from senior to staff is not just a title change. It can change the entire pay band."]
    product_bridge_fit: Bridge to level comparison.
    banned_angles: [unsourced_exact_claims]
  - id: location_pay_difference
    label: Location pay difference
    hook_types: [data, scenario]
    audience_pain: Candidate compares offers across cities or remote bands.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["Remote offer math gets weird when location bands enter the chat."]
    product_bridge_fit: Bridge to location-aware compensation comparison.
    banned_angles: [tax_advice]
  - id: company_comp_comparison
    label: Company compensation comparison
    hook_types: [data, tool_list]
    audience_pain: User wants to compare companies before accepting or switching.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["A company name can be prestigious and still not be the best pay package for your level."]
    product_bridge_fit: Bridge to company-level comp comparison.
    banned_angles: [fake_company_numbers]
  - id: offer_deadline_pressure
    label: Offer deadline pressure
    hook_types: [pain, scenario]
    audience_pain: Candidate feels rushed before benchmarking.
    proof_assets: [generated_image, workflow_screenshot]
    sample_hooks: ["Offer deadlines make people accept before they even know the range."]
    product_bridge_fit: Bridge to checking data before responding.
    banned_angles: [legal_advice]
  - id: sign_on_bonus
    label: Sign-on bonus comparison
    hook_types: [data, misconception]
    audience_pain: User overweights or misses sign-on bonus impact.
    proof_assets: [data_screenshot]
    sample_hooks: ["A sign-on bonus can make year one look better than the job actually is long term."]
    product_bridge_fit: Bridge to total compensation view.
    banned_angles: [financial_advice]
  - id: bonus_structure
    label: Bonus structure
    hook_types: [data, misconception]
    audience_pain: User ignores target bonus and variability.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["Bonus is not the same as guaranteed cash, and your offer math should know that."]
    product_bridge_fit: Bridge to breaking down compensation components.
    banned_angles: [financial_advice]
  - id: rsu_refreshers
    label: RSU and refresher confusion
    hook_types: [misconception, data]
    audience_pain: User cannot compare equity over time.
    proof_assets: [source_screenshot, data_screenshot]
    sample_hooks: ["Equity sounds simple until refreshers, vesting, and stock movement start doing gymnastics."]
    product_bridge_fit: Bridge to total comp context.
    banned_angles: [investment_advice]
  - id: negotiation_before_number
    label: Negotiating before knowing range
    hook_types: [misconception, scenario]
    audience_pain: Candidate negotiates without market data.
    proof_assets: [workflow_screenshot, generated_image]
    sample_hooks: ["Negotiating without knowing the range is just confidence cosplay."]
    product_bridge_fit: Bridge to checking levels.fyi before the call.
    banned_angles: [guaranteed_raise]
  - id: title_inflation
    label: Title inflation
    hook_types: [misconception, pain]
    audience_pain: User trusts title instead of level and comp band.
    proof_assets: [source_screenshot, data_screenshot]
    sample_hooks: ["A fancy title can hide a lower level if you never check the band."]
    product_bridge_fit: Bridge to level and compensation comparison.
    banned_angles: [fake_company_claims]
  - id: faang_comp_benchmark
    label: FAANG compensation benchmark
    hook_types: [data, resource]
    audience_pain: User wants to understand top tech compensation ranges.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["Big Tech offers are not one number. They are level, base, bonus, and equity stacked together."]
    product_bridge_fit: Bridge to compensation benchmark.
    banned_angles: [unsourced_exact_numbers]
  - id: counteroffer_decision
    label: Counteroffer decision
    hook_types: [scenario, pain]
    audience_pain: User cannot judge whether counteroffer is worth taking.
    proof_assets: [workflow_screenshot, data_screenshot]
    sample_hooks: ["A counteroffer feels flattering until you compare it to the actual market."]
    product_bridge_fit: Bridge to benchmarking alternatives.
    banned_angles: [career_advice_guarantee]
  - id: internal_promotion_pay
    label: Internal promotion pay
    hook_types: [pain, data]
    audience_pain: Employee gets promoted but remains below market.
    proof_assets: [data_screenshot, source_screenshot]
    sample_hooks: ["Promotion pay can still be below market if the band never gets checked."]
    product_bridge_fit: Bridge to salary band comparison.
    banned_angles: [employment_legal_advice]
  - id: startup_offer_math
    label: Startup offer math
    hook_types: [misconception, scenario]
    audience_pain: Candidate cannot compare startup equity to larger-company TC.
    proof_assets: [source_screenshot, generated_image]
    sample_hooks: ["Startup offers can sound huge when the equity number is doing all the emotional labor."]
    product_bridge_fit: Bridge to comparing offer components with context.
    banned_angles: [investment_advice]
  - id: pay_transparency_news
    label: Pay transparency news
    hook_types: [news, data]
    audience_pain: User sees public pay ranges but cannot interpret them.
    proof_assets: [article, source_screenshot, data_screenshot]
    sample_hooks: ["Pay transparency laws made ranges visible, but they did not make offers easier to understand."]
    product_bridge_fit: Bridge to comparing real compensation data.
    banned_angles: [fake_law_claims]
```

## 6. Product Bridge Patterns

```yaml
product_bridge_patterns:
  - id: offer_to_market_data
    use_when: Hook is offer shock, lowball, deadline, or recruiter pressure.
    tension_line: "The offer only sounds good until you know the market range."
    bridge_line: "levels.fyi helps you compare compensation by company, role, and level before you respond."
    product_mechanism_line: "It gives you market context for base, equity, bonus, and total compensation."
    forbidden_when: The script claims guaranteed negotiation outcome.
  - id: base_to_total_comp
    use_when: Hook is base salary, equity, bonus, or sign-on confusion.
    tension_line: "Base salary is not the whole offer."
    bridge_line: "levels.fyi helps break the offer into total compensation instead of vibes."
    product_mechanism_line: "You can compare base, equity, bonus, level, and location together."
    forbidden_when: The script gives tax or investment advice.
  - id: title_to_level
    use_when: Hook is title inflation, senior/staff gap, or leveling mismatch.
    tension_line: "The title is not enough if the level and band tell a different story."
    bridge_line: "levels.fyi helps check how levels map to compensation."
    product_mechanism_line: "It turns the offer into something you can compare."
    forbidden_when: The script invents company level data.
  - id: negotiation_receipt
    use_when: Hook is negotiation, recruiter range, or counteroffer.
    tension_line: "Negotiating without data turns the conversation into a confidence contest."
    bridge_line: "levels.fyi is the receipt before the negotiation starts."
    product_mechanism_line: "It gives you compensation benchmarks instead of guessing."
    forbidden_when: The script guarantees a raise.
```

## 7. Script Patterns

Use parent SOP 8-line or 10-line format.

Brand voice:

- Blunt, practical, salary-data focused, and compensation-aware.
- Hook with offer shock, salary gap, leveling mismatch, or negotiation pressure.
- Proof should be concrete whenever exact numbers are mentioned.
- Avoid generic motivation and avoid legal/tax/financial advice.

## 8. B-Roll Rules

Preferred visuals:

- Salary table, compensation chart, total compensation breakdown, offer comparison, recruiter email, salary range, leveling table, equity/base/bonus diagram.
- levels.fyi homepage, salary page, company page, or approved product UI.
- Offer letter with sensitive details obscured.
- Reaction meme only for lowball, offer shock, underpaid, or negotiation panic.

Banned visuals:

- Fake salary numbers or fake offer letters.
- Fake leaked salary scandal.
- Guaranteed raise thumbnails.
- Generic money pile without context.
- InterviewCoder or Cluely product visuals.
- Hacker hoodie or cybercrime framing.
- Financial/tax/investment advice framing.

```yaml
broll_slot_rules:
  hook_graphic:
    preferred_asset_intents: [data_screenshot, source_screenshot, generated_image]
    banned_asset_intents: [brand_asset_first, fake_salary_table]
    notes: Hook visual should show offer/pay context, not product logo first.
  proof_source:
    preferred_asset_intents: [data_screenshot, source_screenshot, official_page]
    banned_asset_intents: [gif, unsourced_generated_image]
    notes: Required for exact compensation, level, or company claims.
  concept_visual:
    preferred_asset_intents: [generated_image, search_image]
    banned_asset_intents: [fake_chart_with_numbers, investment_advice_visual]
    notes: Use for negotiation pressure or offer-deadline scenes.
  reaction_meme:
    preferred_asset_intents: [gif, local_asset]
    banned_asset_intents: [proof_replacement]
    notes: Use for underpaid, lowball, or offer shock beats.
  product_bridge:
    preferred_asset_intents: [brand_asset, homepage_screenshot, product_ui]
    banned_asset_intents: [generated_product_ui, fake_salary_numbers]
    notes: Product appears after compensation tension.
  cta_card:
    preferred_asset_intents: [brand_asset, local_asset, generated_image]
    banned_asset_intents: [wrong_brand_code, guaranteed_raise]
    notes: CTA should usually be LEVELS, SALARY, OFFER, or NEGOTIATE.
```

## 9. Visual References

Required folder shape:

```text
public/assets/levelsfyi/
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
    - keyword: LEVELS
      use_when: General levels.fyi, leveling, or compensation benchmark hook.
      promise: offer negotiation checklist
      example_line: "Comment LEVELS and I will send the offer negotiation checklist."
    - keyword: SALARY
      use_when: Salary band, pay gap, new-grad salary, or company comp hook.
      promise: salary comparison checklist
      example_line: "Comment SALARY and I will send the salary comparison checklist."
    - keyword: OFFER
      use_when: Offer review, lowball, deadline, or counteroffer hook.
      promise: offer review checklist
      example_line: "Comment OFFER and I will send the offer review checklist."
    - keyword: NEGOTIATE
      use_when: Negotiation or recruiter range hook.
      promise: negotiation prep template
      example_line: "Comment NEGOTIATE and I will send the negotiation prep template."
  discount_codes:
    - code: LEVELS
      offer: levels.fyi offer or campaign code when approved.
      use_when: Direct code CTA after compensation benchmark script.
      example_line: "Use code LEVELS when the campaign calls for a direct offer."
  banned_ctas:
    - "Comment DSA"
    - "Comment CALL" unless script is explicitly about salary negotiation calls and Cluely is not mentioned.
    - Any CTA promising a guaranteed raise, offer, or negotiation win.
```

## 11. QA Rules

Script fail conditions:

- Exact compensation numbers appear without source context.
- Product appears before the compensation tension.
- Script promises guaranteed salary increase or negotiation success.
- CTA uses InterviewCoder or Cluely language.
- Script gives legal, tax, immigration, or investment advice.

B-roll fail conditions:

- Fake salary table or fake offer letter appears as proof.
- Product bridge uses generated fake levels.fyi UI.
- Proof line uses meme or concept art instead of data/source.
- Visual includes made-up readable compensation numbers.

Brand pass condition:

- Hook is compensation-native, proof is credible when needed, levels.fyi appears late as the market-context tool, and CTA matches salary/offer/leveling territory.

## 12. Machine Mapping

```yaml
machine_mapping:
  existing_company_config:
    id: levelsfyi
    name: levels.fyi
    productDescription: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.productDescription
    officialFacts: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.officialFacts
    scriptGuardrails: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.scriptGuardrails
    contentAngles: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.contentAngles
    upperFunnelHookStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.upperFunnelHookStrategy
    bridgeLines: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.bridgeLines
    productSolutionLines: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.productSolutionLines
    engagementStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.engagementStrategy
    brollStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.brollStrategy
    discountCtaText: apps/web/config/brand.ts::COMPANY_CONFIGS.levelsfyi.discountCtaText
  future_fields:
    hook_territories: docs/brand-playbooks/levelsfyi.md::5
    product_bridge_patterns: docs/brand-playbooks/levelsfyi.md::6
    broll_slot_rules: docs/brand-playbooks/levelsfyi.md::8
    cta_library: docs/brand-playbooks/levelsfyi.md::10
    qa_rules: docs/brand-playbooks/levelsfyi.md::11
```

## 13. Open Questions

- Confirm which levels.fyi screenshots are approved for product B-roll.
- Confirm whether `LEVELS` is a discount code, campaign code, or just a comment keyword.
- Confirm whether exact compensation examples should come only from user-selected sources.
