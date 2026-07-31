# Topic Cards: nutritious-front-content pipeline (design decisions)

Flag: `PARKOURFORGE_TOPIC_CARDS` (unset/`0` = today's behavior byte-identical; every touchpoint below checks it at the entry point). Operator intent 2026-07-31: front content starts from hot news / niche mechanics, brand appears later; every script hits the four hooks (curiosity 0-2s, comedy ON the event, one concrete mechanism, side-taking closer). Hard floor unchanged: no named-third-party attacks, no guaranteed outcomes, no fabricated stats.

## 1. Harvester — `apps/web/scripts/harvest-topic-cards.ts` (new, standalone; never imported by legacy code)

**Sources (exact endpoints):**
- dapital: `https://api.coingecko.com/api/v3/search/trending`; `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&price_change_percentage=24h` (derive top-5 gainers/losers); `https://www.coindesk.com/arc/outboundfeeds/rss/`; `https://www.theblock.co/rss.xml`; `https://api.alternative.me/fng/?limit=2` (today + yesterday for delta).
- cluely: `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30`; `https://techcrunch.com/category/artificial-intelligence/feed/`; `https://www.theverge.com/rss/ai-artificial-intelligence/index.xml`. Frame through interviews/jobs/AI-tools at distill time.

**Fetch discipline:** native `fetch`, `AbortSignal.timeout(10_000)` per request, 1 retry, total wall budget 90s. UA: `ParkourForgeHarvester/1.0 (+abdullaszu@gmail.com)`. Any single-source failure → `console.warn` and continue; zero sources succeed → warn + **exit 0** (never fail the scheduler tick; pf-scheduler treats this script as best-effort).

**Freshness windows (ingest filter):** dapital market data 24h, dapital RSS 48h; cluely all sources 48h. Items outside window are dropped before distillation.

**Per-fact receipts (the 7/13 rail):** every fact carries `{fact_id, claim, source_name, source_url, excerpt, retrieved_at}` — excerpt is a ≤280-char **verbatim** quote from the fetched payload (title+snippet for RSS/HN, JSON field render for APIs). The harvester never paraphrases into a receipt; a fact the distiller cannot pin to a receipt is dropped by a deterministic post-check (schema validation, not LLM trust).

**Proof assets:** for each distilled winner, capture a screenshot of `source_url` via Playwright chromium (15s nav timeout), ingest through the existing asset intake as intent `source_screenshot`, `allowedUse=production`, `qaStatus=pass` only when both checks succeed: PNG >50KB / ≥1000px wide **and** rendered title/body text overlaps the exact headline/claim/excerpt (including a matching numeric token when the fact has one). A Cloudflare/cookie/error page therefore degrades to `receipt_grade:"text_only"`, never proof. Generated manifests are registered in each brand playbook's `proof_source` lane.

The long-lived B-roll library cache fingerprints each generated topic-proof manifest (inode/size/mtime/ctime) on lookup. A harvester atomic rewrite invalidates only that company's library snapshot, so newly harvested proof becomes visible without restarting the exclusive worker; unchanged static manifests retain the normal process cache.

**Output:** atomic write (tmp+rename) to `/data/parkourforge/runtime/topic-cards/<company>-<UTC yyyy-mm-dd>.json`:
```json
{ "schema": 1, "companyId": "dapital", "harvestedAt": "ISO", "topics": [ {
  "topic_id": "dapital-2026-07-31-01", "headline": "...", "score": 0.82,
  "curiosity_seed": "concrete number/paradox for 0-2s", "comedy_axis": "Peter/Stewie conflict ON this event",
  "mechanism": "the one save-trigger explanation, concrete", "closer": "side-taking question, two named sides",
  "niche_frame": "crypto|ai-career framing", "integration_style_weights": {"receipt":0.4,"cameo":0.25,"punchline":0.2,"none":0.15},
  "facts": [ { "fact_id":"f1", "claim":"...", "source_name":"CoinDesk", "source_url":"https://...",
    "excerpt":"verbatim ≤280", "retrieved_at":"ISO", "receipt_grade":"screenshot", "proof_asset_id":"asset_..." } ] } ] }
```

## 2. Distiller (same script, second phase, one LLM call per company)

- Transport: the existing writer-model OpenAI transport used by `scriptGeneration.ts` (same client/env/model resolution; structured output like `inventoryDialogueReviewSchema`, `temperature 0.4`, 1 request attempt + 1 retry).
- Deterministic pre-score before the call: `score = freshness * magnitude * nicheFit` — freshness exp-decay half-life 12h (dapital) / 24h (cluely); magnitude = |24h %change| or HN points or feed recency rank; nicheFit = keyword allowlist match. Top 12 candidates go into the prompt; LLM ranks meme-ability + fills the four-hook fields; emit **top N=6** topics/day/company.
- Prompt embeds the hard floor verbatim (no named-third-party attacks, no guaranteed outcomes, no stats absent from `facts`), and every emitted field naming a number must cite a `fact_id` — deterministic post-check drops violators.
- **Topic ledger:** `/data/parkourforge/runtime/topic-cards/ledger.json`, entries `{companyId, topicKey, usedAt}` where topicKey = normalized shingles of headline+primary URL (reuse the hook-ledger shingle util, `scriptGeneration.ts:83-109` pattern, bounded max 500). Dedup window 7 days: candidate whose topicKey similarity >0.6 vs ledger is dropped pre-prompt. Append on card write, idempotent.

## 3. scriptGeneration integration (`apps/web/lib/scriptGeneration.ts`)

- **Single swap point — the assignment producer at :2699-2705.** When flag=1 AND a card exists with `harvestedAt` within 36h: build a mixed assignment list, else 100% golden (silent fallback, one warn). Everything downstream (angle window, Gxx binding :3145-3166, contiguity :3326-3336, preflight :2788) is shape-driven and untouched.
- **Mix ratio:** `PARKOURFORGE_NEWS_RATIO_<COMPANY>` (fallback `PARKOURFORGE_NEWS_RATIO`), default `0.6`. Deterministic by script number: `(number-1) % 10 < round(ratio*10)` → topic slot; else golden. Topic slots round-robin over the card's 6 topics.
- **Shape compatibility:** a topic assignment is still `{number, referenceId, brief}` with `referenceId = G((number-1)%60+1)` — reuses the slot's golden id so `exclusiveGoldenReference()` preflight (:2805-2816) and the `^G\d{2}$` binding regexes pass unchanged. The brief keeps the `Gxx:`-prefixed labeled-line shape (stripped by `formatInventoryAngleAssignment` :431) with lines: `SCRIPT THESIS` (headline+curiosity_seed), `EXPLANATORY ANGLE` (mechanism), `COMEDY AXIS`, `CLOSER`, `PRODUCT ROLE` (from chosen integration_style), `FACTS` (claim + `[receipt:fact_id]` tags).
- **Receipts into the existing gate:** thread exact `{receiptId, proofAssetId, claim}` bindings into `buildExclusiveVisualContract`. Each literal line is matched to its receipt and its candidate pool is reduced to that receipt's exact screenshot; multiple zero-overlap receipts fail closed instead of choosing alphabetically. Topic-bound receipted scripts may neutrally name the reported third party and reproduce only FACTS-backed claims; attacks, speculation, promises and unreceipted numbers remain blocked. A deterministic post-writer rail rejects every numeric token absent from the card's FACTS.
- Golden corpus remains loaded and health-checked (60/60) at all times; any topic-path error inside the loop demotes that script number to its golden brief rather than failing the batch.

## 4. Reviewer four-hook rubric (Luna)

Add flag-gated entries via the existing conditional-spread pattern (`:2114-2116` style) in `inventoryDialogueReviewPrompt`, applied only to scripts flagged topic-bound (pass bound numbers into the review call): (a) first line must contain the concrete number/paradox — a warm-up or generic opener is a material blocker; (b) jokes must be about the stated event/mechanism, generic Peter bits fail; (c) exactly one mechanism explained concretely enough that a viewer could repeat it (the save trigger); (d) final line must take a side or pose a two-sided question; neutral summaries fail; (e) any stat not present in the FACTS block of the brief is a fabrication → FAIL. Flag off or golden-bound → rubric byte-identical to today.

## 5. integration_style

- **Chosen at authoring**, per script: weighted draw over `PARKOURFORGE_INTEGRATION_STYLE_WEIGHTS_<COMPANY>` (default `receipt:0.35,cameo:0.25,punchline:0.25,none:0.15`), card weights override env when present; seeded by `sha1(companyId+scriptNumber+batch_day_key)` so queued jobs keep the same style across UTC midnight. Golden-bound scripts under the flag also draw a style; flag off → no field written anywhere.
- **Persisted:** stamped into `scriptProvenance` and the quality contract at accept time (:3315-3321) as `integrationStyle`, plus `hookFamily` (free win — `forgeFeatureSync.ts:131` key scan is pre-wired and starts flowing with zero sync changes). Carried in the persisted script_json.
- **Natural placement, no forced hard-ad append:** `receipt`, `cameo`, and `punchline` control how the fixed canonical brand line lands inside the story; they never auto-append a hard-ad clip. Guidance is brand-specific: a Dapital receipt is a market-post/source-comparison workflow, while Cluely is explicitly **not** the news source and appears only as live-conversation context. `none` is a true editorial script: exactly 12 turns, zero brand/product mentions, zero download/comment CTA, with the recovered turns spent on mechanism, event-specific comedy, and a side-taking closer. Writer schema, reviewer, script gates, visual contract, render revalidation and batch quality all preserve this exception explicitly.
- **Attribution export:** `forgeFeatureSync.ts` emits `features.integration_style`, `topic_id`, `topic_niche_frame`, and `topic_score`; all keys remain absent for pre-flag rows.

## 6. Stability / degradation ladder

- **L0** flag unset/0: harvester never runs from any legacy path; no new fields written; prompts, gates, rubric, requests byte-identical.
- **L1** flag on, no card / stale (>36h) / schema-invalid card: 100% golden briefs, one warn log per batch. Card JSON is schema-validated on read; invalid = missing.
- **L2** card with `text_only` receipts (screenshot capture failed): topic briefs used but their FACTS render as narrative-grade (writer told: paraphrase, no on-screen literal claims), `sourceReceiptIds` NOT passed, claims gate stays fully strict for those scripts.
- **L3** full card with proof assets: literal on-screen source claims allowed via the receipt path (§3).
- Harvester/distiller failures never block rendering: warn + exit 0; a partial card (some sources) is valid. LLM distill failure after retry → no card (L1). Per-script topic-path exceptions demote to golden (§3). Reviewer unavailability keeps today's behavior (review only runs when `EXCLUSIVE_SCRIPT_REVIEW_MODEL` is set).
- A dedicated systemd timer runs at 00:35 and 12:35 UTC with a randomized delay. It is a best-effort oneshot with a 15-minute cap; deploy/rollback snapshots, writer quiescence and smoke checks include both the service and timer. Topic experiment knobs deliberately do **not** live in the later-loaded tracked runtime env: unset is off, and `/opt/parkourforge/.env.local` can actually control the master flag, ratios, model and style weights. Thus harvest can run in shadow mode while cards remain inert.
- Rollout: run harvester manually 2 days (cards written, flag off), then flag=1 on one company (cluely) at NEWS_RATIO 0.3, then 0.6 both companies. Kill switch = unset the flag; cards on disk are inert.
