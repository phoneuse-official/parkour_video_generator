# Script Writing SOP

Version: `0.1`

Parent SOP: `docs/video-production-sop.md`

Machine sources:

- `brand_playbooks/interviewcoder.yaml`
- `brand_playbooks/cluely.yaml`
- `brand_playbooks/levelsfyi.yaml`
- `/Volumes/Mac SSD/ParkourForge/research/interviewpeter-instagram/analysis/interviewpeter-10k-soft-ad-sop-extraction.md`
- `/Volumes/Mac SSD/ParkourForge/research/tech-peter-instagram-30k/analysis/tech-peter-30k-sop-extraction.md`

## 1. Goal

Write short product-soft-ad scripts that are useful content first and product bridge second.

The script writer must not start from the sponsor. It must start from a brand-approved hook territory, then build proof/context, tension, and a late product bridge.

## 2. Inputs

Required:

```yaml
script_request:
  brand_id: string
  target_user_id: string
  script_mode: soft_ad_short | fix_tutorial | technical_explainer | tool_or_resource
  hook_type: news | pain | resource | misconception | data | scenario | tool_list
  content_territory_id: string
  brief: string
```

Optional:

```yaml
source_context:
  sources:
    - title: string
      url: string
      source_type: article | official_page | repo | data | job_post | video | social | screenshot | other
      claim_supported: string
  required_claims: [string]
  banned_claims: [string]
```

## 3. Required Output

```yaml
script_plan:
  brand_id: string
  target_user_id: string
  script_mode: soft_ad_short | fix_tutorial | technical_explainer | tool_or_resource
  hook_type: string
  content_territory_id: string
  lines:
    - id: l1
      speaker: Peter | Stewie | string
      label: hook | reaction | proof | value | misconception | tension | pressure_scenario | product_bridge | product_mechanism | cta
      text: string
      claim_type: sourced | official | opinion | no_claim
      source_required: boolean
  script_structure:
    hook_line_ids: [string]
    proof_line_ids: [string]
    value_line_ids: [string]
    tension_line_ids: [string]
    product_bridge_line_ids: [string]
    cta_line_ids: [string]
  product_placement:
    first_product_line_index: number
    total_lines: number
    first_product_timeline_pct: number
  cta:
    keyword: string
    promise: string
    offer_code: string
  qa:
    status: pass | needs_review | fail
    issues: [string]
```

## 4. Script Structure

Default script length for product soft ads:

- 8-10 lines for normal production.
- 11-12 lines only when proof or product mechanism needs extra clarity.
- One idea per line.
- Dialogue should be direct and caption-friendly.

The 8-10 line rule is a semantic planning rule, not a hard spoken-caption limit. The 30k+ reference scrape shows that high-performing videos often render one semantic beat as multiple short caption lines. Do not over-compress technical explanation or step-by-step instructions just to hit 10 rendered lines.

Default 8-line shape:

```text
1. Hook
2. Reaction / stakes
3. Proof or specific example
4. Value
5. Tension
6. Pressure scenario
7. Product bridge
8. CTA
```

Default 10-line shape:

```text
1. Hook
2. Reaction
3. Proof source
4. Practical value
5. Misconception or mistake
6. Tension
7. Pressure scenario
8. Product bridge
9. Product mechanism
10. CTA
```

## 4.1 Script Modes

Choose `script_mode` before writing lines. The mode controls script length, proof burden, B-roll density, and product placement.

| Mode | Use when | Semantic beats | Rendered spoken lines | Product placement |
| --- | --- | ---: | ---: | --- |
| `soft_ad_short` | Product soft ad, career/interview/workplace pressure, resource lead magnet. | 8-10 | 8-12 | 65%-80% |
| `fix_tutorial` | The video teaches a real setting, app workflow, configuration, or before/after fix. | 7-9 | 12-18 | Optional, or 70%-85% |
| `technical_explainer` | The hook is "how does X work?" or a system/design/algorithm mechanism. | 8-12 | 20-33 | Only if natural, usually 75%-90% |
| `tool_or_resource` | The hook is a tool, repo, open-source alternative, site list, or "stop paying for X" claim. | 8-10 | 10-18 | 65%-80% |

Mode rules:

- `soft_ad_short` keeps the original hook -> proof -> tension -> product -> CTA shape.
- `fix_tutorial` must include a concrete failure state, cause, exact fix path, result, and save/follow/comment CTA.
- `technical_explainer` uses curiosity tension instead of product tension. Do not force a product bridge unless the brand naturally solves the mechanism being explained.
- `tool_or_resource` must prove that the tool/resource exists before making a value claim.
- Any mode can be dialogue, but each line must remain caption-friendly and visually plannable.

## 5. Hook Rules

Allowed hook types:

- `news`: real company, policy, market, hiring, AI, compensation, or workplace event.
- `pain`: user pressure or failure mode.
- `resource`: useful list, repo, site, template, course, or checklist.
- `misconception`: common advice is incomplete or misleading.
- `data`: sourced number, salary, comp, hiring, ranking, or market movement.
- `scenario`: concrete live moment.
- `tool_list`: credible set of tools or websites.

Hook must:

- Match a brand playbook `hook_territories.id`.
- Be specific in the first 5 seconds.
- Be understandable without product context.
- Avoid starting with the sponsor name unless direct-ad brief is explicit.
- Name a concrete failure, mechanism, tool, resource, or change when using `fix_tutorial`, `technical_explainer`, or `tool_or_resource`.

Hook must not:

- Invent news, numbers, company claims, or scandal.
- Open with product logo/company HQ/pricing.
- Use random meme logic unrelated to the target user.

## 6. Proof and Claim Rules

Use `claim_type` per line:

- `sourced`: external factual claim; source required.
- `official`: product/brand claim authorized by playbook.
- `opinion`: subjective framing or comedic interpretation.
- `no_claim`: reaction, transition, CTA, or scenario with no factual claim.

Proof is required for:

- Exact numbers.
- Named news, company policy, salary, offer, layoff, hiring, repo, tool, site, course, or report.
- Product comparison or competitor claim.
- "Free", "open-source", "unlimited", "stop paying", "ditch X", or tool-replacement claims.
- Any real settings/workflow instruction that could harm usability if wrong.

Proof is not required for:

- Personal pressure scenario.
- General comedic reaction.
- Clearly framed opinion.

## 7. Tension Rules

Every soft-ad script needs tension before product.

Good tension connects:

```text
content hook -> user failure mode -> product bridge
```

Examples:

- "The resource gets you interviews, but the live round is where people freeze."
- "The template helps until the call goes off-script."
- "The offer only sounds good until you know the real range."
- "Your internet is not slow; your settings are stealing bandwidth."
- "Knowing the diagram is not enough if you cannot explain the tradeoff in plain English."

Fail if product appears before the first tension line, unless the request is explicitly direct product education.

Mode-specific tension:

- `fix_tutorial`: tension is the hidden cause before the fix.
- `technical_explainer`: tension is the curiosity gap or misconception.
- `tool_or_resource`: tension is why the old tool, expensive tool, or common workflow fails.
- `soft_ad_short`: tension is the user's pressure moment that the product can naturally solve.

## 8. Product Bridge Rules

Default product placement:

- 8 lines: line 6-7.
- 10 lines: line 7-8.
- 12 lines: line 8-10.
- Target timeline: 65%-80%.

The product bridge must:

- Solve the specific tension.
- Use brand-authorized claims only.
- Avoid claiming to solve the whole career/business/life problem.
- Avoid wrong-brand language.

Product bridge is optional for `technical_explainer` and `fix_tutorial` when the brief is pure education. If included, it must solve the exact mechanism or workflow just explained; otherwise use a follow/save/resource CTA instead.

## 9. CTA Rules

CTA must come from the brand playbook `cta_library`.

CTA must match:

- Hook territory.
- Lead magnet or promised asset.
- Product bridge.
- Brand code/keyword.

Fail if:

- InterviewCoder script uses Cluely `CALL` framing without an interview-call reason.
- Cluely script uses InterviewCoder `DSA` framing without coding-interview context.
- Levels.fyi script uses non-compensation CTA.
- CTA promises guaranteed job, pass, sale, raise, or offer.

## 10. QA

Script fails when:

- Hook is product-first without direct-ad brief.
- Hook territory is not approved for the brand.
- Required proof is missing.
- No tension appears before product.
- Product placement is before 60% without reason.
- Product bridge uses unsupported claims.
- CTA is wrong-brand or mismatched.

Script needs review when:

- Hook is specific but territory fit is adjacent.
- Source is planned but not attached yet.
- Product placement is after 85% and feels bolted on.
- CTA is valid but weak.
- A `technical_explainer` is compressed below the point where the mechanism is understandable.
- A `fix_tutorial` gives steps without naming the exact UI, setting, source, or result.
- A `tool_or_resource` uses "free", "open-source", "unlimited", or "ditch X" language without a source plan.

Script passes when:

- The video is useful without the sponsor line.
- The proof/tension/product chain is clear.
- Product appears late and naturally.
- CTA matches the topic and brand.
