# Dapital Brand Playbook

```yaml
brand_id: dapital
brand_name: Dapital
website_url: https://dapital.xyz
social_handle: "@trydapital"
asset_folder: public/assets/dapital
default_cta_keyword: ALPHA
```

## 1. Positioning

Dapital is an invite-only social-first neobrokerage and financial social network for digital assets and stocks. The core story is not "another broker." The core story is that trading signals are already social, global, multilingual, and creator-led, but execution and monetization are split across X, Telegram, Discord, broker apps, and random screenshots.

Use this one-line explanation:

> Dapital is a social-first trading feed where users can discover trade ideas, copy trades, and where rankings are tied to real trading performance instead of pure virality.

Core users:

- Retail crypto, token, derivatives, and stock traders looking for global signal.
- Copy-trading users who want performance context before following ideas.
- Trading creators and KOLs who already post trade ideas and want upside from the activity they generate.
- Private-market-curious users attracted by names like SpaceX, Neuralink, and Anduril.

Do not describe Dapital as:

- Guaranteed profit.
- Investment advice.
- Risk-free trading.
- A leverage recommendation.
- A casino, gambling app, or get-rich-quick app.
- Guaranteed private-market allocation.

## 2. Hook Territories

The strongest default hook is language arbitrage:

- "English Twitter is asleep while Seoul already caught the move."
- "By the time the trade hits your English timeline, the move is usually old."
- "The best trader in the room might not be posting in English."

Approved territories:

1. English Twitter is late.
2. Seoul caught the move first.
3. Tokyo trade signal.
4. Shanghai token chatter.
5. Language arbitrage.
6. Copy trade from feed.
7. Performance-ranked feed.
8. Viral trader noise.
9. Perpetual trade discovery.
10. Multi-chain token feed.
11. Solana-native trading feed.
12. BNB/Base-ready trading context.
13. Creator trade-fee share.
14. Posting trade ideas for free.
15. KOL monetization.
16. SpaceX private-market curiosity.
17. Neuralink private-market curiosity.
18. Anduril private-market curiosity.
19. Wall Street brokerage gap.
20. Invite-only beta signal.

## 3. Product Bridge Patterns

Product appears late by default, after the viewer understands the information gap.

Approved bridge patterns:

- Late timeline -> global feed.
- Noisy creator -> performance ranking.
- Free trade posts -> creator fee share.
- Regional signal -> feed-native execution.
- Private-market curiosity -> source-verified product context.

Example:

```text
Stewie: The move can start in Seoul before your English group chat wakes up.
Peter: So I am not bad at trading, I am just geographically late?
Stewie: You are many things, Peter. But yes, the signal is global.
Peter: So where do I see traders by performance instead of yelling volume?
Stewie: Dapital is building that social-first trading feed.
```

## 4. B-Roll Rules

Strongest visuals:

- Split-screen global timelines: English feed asleep versus Korean/Japanese/Chinese/global feed moving.
- Real Dapital homepage or product screenshots.
- Public X/source posts about Dapital, YZi Labs, invite beta, or product capabilities.
- Feed scroll/screen recording if approved.
- Creator revenue proof only when sourced or approved.
- Private-market names only as source-backed curiosity, not guaranteed access.

Generated AI visuals may be used for:

- Language-arbitrage concept graphic.
- Global market signal split-screen.
- Timeline noise.
- Creator monetization concept.
- Private-market curiosity graphic.

Generated AI visuals must not include:

- Fake PnL.
- Fake broker UI.
- Fake trade tickets.
- Fake chart numbers.
- Fake leaderboards.
- Fake private-market allocations.
- Fake logo or fake regulatory badges.

Meme use:

- Good: being late, timeline panic, missed move, noisy trader disbelief.
- Good: Fed/market "good afternoon" reactions, buy/hold/sell timing jokes, trading-stress memes, FOMO after a move, funny market direction GIFs.
- Bad: memes as proof, casino memes, guaranteed-profit jokes, random unrelated reaction filler.

Authority speaker B-roll:

- Jerome Powell, Jamie Dimon, Ken Griffin, Larry Fink, Ray Dalio, Bill Ackman, and similar market-moving figures can appear as strong hook B-roll or proof/source B-roll.
- For the first 3 seconds, recognizable market figures or recognizable market memes should usually outrank generic market visuals because they increase topic recognition and stop-scroll curiosity.
- Prefer original no-subtitle footage from official pages, CNBC/Facebook/LinkedIn embeds, Federal Reserve pages, or clean interview/speech clips.
- Peter/Stewie should explain the clip for the viewer, instead of relying on burned-in captions.
- Hardcoded subtitle reposts are acceptable for research and manual review, but should be replaced by clean source footage for production when possible.

## 5. CTA Library

Primary CTAs:

- `ALPHA`: global-alpha watchlist.
- `FEED`: social trading feed checklist.
- `CREATOR`: creator trade-post checklist.
- `PRIVATE`: private-market explainer checklist.

CTA must not promise profit, returns, a winning trade, guaranteed creator income, or guaranteed private-market access.

## 6. Claim Guardrails

Always keep financial safety explicit in the system rules:

- No investment advice.
- No "buy/sell/long/short this" language.
- No guarantee of profit or alpha.
- No invented PnL, balances, leverage, rankings, creator revenue, allocation, or user count.
- If 50x perpetuals are mentioned, frame it as a capability and risk context, never as a suggestion.
- If private-market names are used, keep the language to product-positioning curiosity unless there is a current source.
- Dapital is invite-only beta unless a later approved source changes that.

## 7. QA

Pass if:

- The hook is trading-social, language-arbitrage, creator monetization, or private-market curiosity native.
- Product appears after the information-gap tension.
- Proof/source is real when product capability, market claim, or private-market claim is mentioned.
- CTA matches `ALPHA`, `FEED`, `CREATOR`, or `PRIVATE`.

Fail if:

- Script gives investment advice.
- Script promises returns.
- B-roll uses fake PnL, fake broker UI, fake trade ticket, or fake chart numbers.
- Product appears first as a hard ad.
- CTA uses another brand's language.

## 8. Machine Mapping

```yaml
machine_sources:
  config:
    id: dapital
    productDescription: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.productDescription
    officialFacts: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.officialFacts
    scriptGuardrails: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.scriptGuardrails
    contentAngles: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.contentAngles
    upperFunnelHookStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.upperFunnelHookStrategy
    bridgeLines: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.bridgeLines
    productSolutionLines: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.productSolutionLines
    engagementStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.engagementStrategy
    brollStrategy: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.brollStrategy
    discountCtaText: apps/web/config/brand.ts::COMPANY_CONFIGS.dapital.discountCtaText
  yaml:
    playbook: brand_playbooks/dapital.yaml
    fixture: brand_playbooks/fixtures/dapital.sample.yaml
```
