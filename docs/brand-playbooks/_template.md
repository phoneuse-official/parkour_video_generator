# Brand Playbook Template

Use this template for every product that can be used in Create/Studio production.

The playbook is a brand-specific layer on top of `docs/video-production-sop.md`. It should be specific enough for a model or pipeline to choose hook territories, product bridge lines, B-roll assets, CTA wording, and QA rules without relying on prompt intuition.

## 1. Identity

```yaml
brand_id:
brand_name:
aliases: []
website_url:
asset_folder:
```

## 2. Product Positioning

### One-Line Explanation

Write one factual sentence explaining what the product is.

### Core User

Describe the primary user.

### Core Pain

Describe the painful moment that makes the product relevant.

### Desired Outcome

Describe what the user wants after using the product.

### Must Not Be Described As

List descriptions, categories, claims, or implications that are not allowed.

## 3. Claim Rules

### Official Facts

- Fact 1.
- Fact 2.
- Fact 3.

### Authorized Claims

- Claim 1.
- Claim 2.
- Claim 3.

### Banned Claims

- Banned claim 1.
- Banned claim 2.
- Banned claim 3.

### Source Requirements

List claims that require proof screenshots, public sources, or explicit user-provided evidence.

## 4. Target Users

```yaml
target_users:
  - id:
    description:
    pains: []
    desired_results: []
    likely_hooks: []
```

## 5. Hook Territories

Each brand should maintain at least 20 hook territories.

```yaml
hook_territories:
  - id:
    label:
    hook_types:
      - news
      - pain
      - resource
      - misconception
      - data
      - scenario
      - tool_list
    audience_pain:
    proof_assets:
      - source_screenshot
      - official_page
      - repo
      - data_screenshot
      - workflow_screenshot
    sample_hooks:
      - ""
    product_bridge_fit:
    banned_angles:
      - ""
```

Hook territory rules:

- Territory must be audience-native.
- Territory must connect to the product through a real pressure moment.
- Territory must not require fake news, fake data, or fake scandal framing.

## 6. Product Bridge Patterns

```yaml
product_bridge_patterns:
  - id:
    use_when:
    tension_line:
    bridge_line:
    product_mechanism_line:
    forbidden_when:
```

Bridge rules:

- The product appears after the script has earned the need.
- Bridge should solve the tension, not the whole hook.
- Use official product language where possible.

## 7. Script Patterns

### Default 8-Line Pattern

```text
Line 1: Hook
Line 2: Reaction / stakes
Line 3: Proof source
Line 4: Value
Line 5: Tension
Line 6: Pressure scenario
Line 7: Product bridge
Line 8: CTA
```

### Default 10-Line Pattern

```text
Line 1: Hook
Line 2: Reaction
Line 3: Proof source
Line 4: Value
Line 5: Mistake / misconception
Line 6: Tension
Line 7: Pressure scenario
Line 8: Product bridge
Line 9: Product mechanism
Line 10: CTA
```

### Brand Voice Rules

- Rule 1.
- Rule 2.
- Rule 3.

## 8. B-Roll Rules

### Preferred Visuals

- Visual type 1.
- Visual type 2.
- Visual type 3.

### Banned Visuals

- Banned visual 1.
- Banned visual 2.
- Banned visual 3.

### Slot Rules

```yaml
broll_slot_rules:
  hook_graphic:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
  proof_source:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
  concept_visual:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
  reaction_meme:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
  product_bridge:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
  cta_card:
    preferred_asset_intents: []
    banned_asset_intents: []
    notes:
```

## 9. Visual References

Required folder shape:

```text
public/assets/{brand_id}/
  logo/
  homepage/
  product-ui/
  approved-hook-graphics/
  approved-reaction/
  banned-examples/
  manifest.json
```

Required manifest concept:

```yaml
visual_references:
  logo: []
  homepage: []
  product_ui: []
  approved_hook_graphics: []
  approved_reactions: []
  banned_examples: []
```

## 10. CTA Library

```yaml
cta_library:
  comment_keywords:
    - keyword:
      use_when:
      promise:
      example_line:
  discount_codes:
    - code:
      offer:
      use_when:
      example_line:
  dm_promises:
    - id:
      promise:
      use_when:
      example_line:
  banned_ctas:
    - ""
```

CTA rules:

- CTA must match the hook territory.
- CTA keyword must be brand-approved.
- CTA promise must be deliverable.
- Do not reuse another brand's CTA.

## 11. QA Rules

### Script QA

- Required hook territories:
- Required proof:
- Required tension:
- Product placement:
- Banned script patterns:

### B-Roll QA

- Required proof visuals:
- Required product visuals:
- Meme cap:
- Banned visual patterns:

### Brand QA

- Wrong-brand leakage checks:
- Claim checks:
- CTA checks:
- Asset checks:

## 12. Machine Mapping

```yaml
machine_mapping:
  existing_company_config:
    id:
    name:
    mentionAliases:
    productDescription:
    officialFacts:
    clientAuthorizedClaims:
    scriptGuardrails:
    contentAngles:
    upperFunnelHookStrategy:
    bridgeLines:
    productSolutionLines:
    engagementStrategy:
    brollStrategy:
    discountCtaText:
  future_fields:
    hook_territories:
    broll_slot_rules:
    cta_library:
    visual_references:
    banned_visuals:
    qa_rules:
```

## 13. Open Questions

- Question 1.
- Question 2.
- Question 3.
