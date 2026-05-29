# New Company Onboarding

Use this checklist when adding a new client beside InterviewCoder, Cluely, and Luel.

## Inputs Needed From User

- Company id: lowercase slug, for example `newclient`
- Company name and aliases
- Website URL
- Product description in 2-5 factual sentences
- Official facts and claims that scripts may use
- Guardrails: banned claims, sensitive topics, compliance risks
- Content angles: 6-12 topics the videos should target
- Search topics: Reddit, web, X, LinkedIn keywords and handles
- CTA keyword pool and default CTA wording
- DM template requirements
- B-roll style direction and forbidden visual styles
- Peter image with transparent background, ideally PNG
- Optional Stewie image if this client needs a custom Stewie
- Optional product screenshots or brand assets

## Files To Update

- `config/brand.ts`
  - Add the company id to `CompanyId`.
  - Add a `COMPANY_CONFIGS[companyId]` entry.
  - Fill `officialFacts`, `scriptGuardrails`, `engagementStrategy`, and `brollStrategy`.
- `config/discoverySources.ts`
  - Add Reddit subreddits, web search queries, X handles/searches, LinkedIn targets.
- `public/assets/<companyId>/`
  - Add `peter.png`.
  - Add optional brand/product/B-roll assets.
- `config/characters.ts`
  - Only update if the new client needs a different global character config.
  - Most client-specific Peter swaps should stay asset-folder based.
- `scripts/auto-produce.ts`
  - No company-specific edit should be needed; it now validates against `isCompanyId()`.
- `lib/autoProduceClient.ts`
  - No local company union edit should be needed; it imports `CompanyId`.
- `scripts/production-worker.ts`
  - No local company union edit should be needed; it imports `CompanyId`.

## Implementation Notes

- Keep prompts in English.
- Do not reuse InterviewCoder discount or Luel DM language unless the new company explicitly wants it.
- Do not invent product facts. If a claim is not in official facts or source material, scripts cannot use it.
- If the client is sensitive, default to quality over volume and require source-grounded scripts.
- If B-roll should avoid generated images, say that in `brollStrategy`.
- If the client has compliance/legal risk, add explicit `scriptGuardrails`.

## Quick Verification

- `npm run lint`
- `npx tsc --noEmit --incremental false`
- `npm run build`
- Generate one manual preview for the new company.
- Confirm dropdown shows the company.
- Confirm Peter asset loads from `/assets/<companyId>/peter.png`.
- Confirm scripts do not mention other client names.
- Confirm caption, DM, and output filenames use the new company context.
