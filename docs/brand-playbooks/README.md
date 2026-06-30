# Brand Playbooks

Brand playbooks are the product-specific layer for `docs/video-production-sop.md`.

The SOP defines the universal structure:

- Audience-native hook.
- Proof/context.
- Tension.
- Late product bridge.
- Topic-matched CTA.
- Per-line B-roll slot planning.
- QA gates.

Each brand playbook defines what those rules mean for one product.

## Planned Files

| File | Status | Purpose |
| --- | --- | --- |
| `_template.md` | Created | Canonical structure for every brand playbook. |
| `interviewcoder.md` | Created | Coding interview, DSA, system design, live interview pressure, interview-resource hooks. |
| `cluely.md` | Created | Live calls, meetings, interviews, negotiation, blanking under pressure. |
| `levelsfyi.md` | Created | Salary transparency, compensation comparison, leveling, offer negotiation, pay data hooks. |
| `dapital.md` | Created | Language arbitrage, global alpha, social trading feed, creator monetization, private-market curiosity. |

## First-Pass Authoring Order

1. InterviewCoder
2. Cluely
3. Levels.fyi
4. Dapital

This order follows the current code maturity in `apps/web/config/brand.ts`, the research findings from InterviewPeter, and the current client-brand expansion queue.

## Required Depth Per Brand

Each brand playbook should include:

- 20 hook territories.
- 8-12 product bridge patterns.
- 10-20 CTA entries.
- 10+ preferred visual references.
- Banned visual examples.
- Claim guardrails.
- Machine field mapping.

## Future Machine Files

Initial YAML drafts now exist at:

```text
brand_playbooks/interviewcoder.yaml
brand_playbooks/cluely.yaml
brand_playbooks/levelsfyi.yaml
brand_playbooks/dapital.yaml
```

JSON can be added later if the pipeline prefers it:

```text
brand_playbooks/interviewcoder.json
brand_playbooks/cluely.json
brand_playbooks/levelsfyi.json
brand_playbooks/dapital.json
```

The machine format should preserve the same field names used in the markdown template:

- `brand_id`
- `product_positioning`
- `target_users`
- `hook_territories`
- `product_bridge_patterns`
- `broll_slot_rules`
- `visual_references`
- `cta_library`
- `qa_rules`

Validate the machine playbooks and fixtures with:

```bash
pnpm validate:playbooks
```

## Pipeline Integration Plan

### 1. Script Writer

Inputs:

- `brand_id`
- `target_user`
- `hook_type`
- `content_territory`
- `source_context`

Reads:

- `hook_territories`
- `claim_rules`
- `product_bridge_patterns`
- `cta_library`

Outputs:

- Dialogue script.
- Line labels.
- Product placement percent.
- CTA metadata.

### 2. B-Roll Planner

Inputs:

- Script lines.
- Line labels.
- Brand playbook.
- Source context.

Reads:

- `broll_slot_rules`
- `visual_references`
- `banned_visuals`

Outputs:

- Per-line slot type.
- Asset intent.
- Source requirement.
- Search query.
- Generation prompt.
- Anchor phrase.
- Visual reason.

### 3. Auto Attach

Inputs:

- B-roll slot plan.
- Local brand assets.
- Source screenshots.
- Search/GIF/generated candidates.

Reads:

- Slot type asset priority.
- Visual reference manifest.
- Banned visual rules.

Outputs:

- Attached local media.
- Rejected candidates with reasons.
- Decode/preflight status.

### 4. Hook AI Graphic Generator

Inputs:

- Hook line.
- Hook territory.
- Slot type.
- Brand visual rules.

Reads:

- `approved-hook-graphics`
- `broll_slot_rules.hook_graphic`
- Generated visual bans.

Outputs:

- Picture-only prompt.
- No fake text, UI, logos, charts, or product screens.

### 5. CTA Generator

Inputs:

- Hook territory.
- Product bridge pattern.
- Brand playbook.

Reads:

- `cta_library`
- `discount_codes`
- `dm_promises`

Outputs:

- CTA line.
- CTA keyword.
- Offer code if applicable.
- Promise metadata.

### 6. QA

Inputs:

- Script.
- B-roll plan.
- Attached assets.
- Render preflight.
- Brand playbook.

Reads:

- SOP QA gates.
- Brand QA rules.
- Claim rules.
- Banned visuals.

Outputs:

- `pass`, `needs_review`, or `fail`.
- Issue list.
- Suggested repair action.
