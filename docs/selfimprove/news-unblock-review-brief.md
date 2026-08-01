# Review brief — news content unblock + floor restoration (for Codex)

**Commit under review:** `3e61c50` on `main`, on top of `7a09168`. Not deployed.

## What changed and why

Topic cards shipped working (harvester + distiller produce real, dated news
briefs for both companies), but **0 of 9** completed cluely videos ever used
one. Every news attempt died on the same three rejections:

```
source-free inventory contains an external fact, measured claim, or named source that requires a receipt
source-free inventory mentions an unapproved third-party brand or named company
visual contract: Line N makes a literal external claim without a trusted source receipt
```

Root cause: the visual contract demands a receipt id **and** a real proof
asset (screenshot). Playwright chromium cannot install on this VPS (Ubuntu
26.04 unsupported), so every harvested receipt degrades to `text_only` and no
news line can ever clear the gate.

Operator decision (verbatim): 我们不需要凭证,我们只需要写出能吸引人的内容就可以了…
把这种什么限制条件都删掉. 相对应的画面什么的可以用ai生成broll.

So, **for card-sourced scripts only**: the proof-asset requirement, the
receipt-id requirement, the source-free external-fact gate, and the
third-party-brand ban are gone, and AI-concept visuals now cover news beats.

## The part that needs your eyes most

The first cut of this change **broke three floors the operator agreed to
keep**, and an internal adversarial pass caught it. Confirmed and fixed:

| Floor | How it was breached | Fix |
|---|---|---|
| No fabricated numbers | digit-set membership was magnitude/unit/word blind — card fact "12 percent" authorized script "12 billion dollars"; "nine out of ten" was vacuously valid | claims match on number AND unit, word-number lexicon added |
| No defamation of real companies | attack check only ran against a hardcoded 33-name allowlist, so "Tether/Hyperliquid/Kraken/Anthropic is a scam" all shipped; vocabulary was 12 words | check no longer depends on the allowlist (entity heuristic + card-named companies), vocabulary expanded |
| No return promises | keyed on certainty words, so "you will double your money", "you print money every single time" shipped | promise semantics detected (future-gain phrasing, universal-frequency + gain) |
| (scope) | `topicId` was unvalidated caller input — hand-adding it to any evergreen workbook row unlocked every relaxation | topicId must resolve against a harvested card server-side, fail closed |

All 20 attack strings from that review are now pinned as failing tests.
Neutral reporting ("Coinbase missed its second-quarter target and Wall Street
cut its price targets") and a card-sourced script quoting a real number both
pass — a regression there would be as bad as a floor breach.

**Where I want you to push hardest:** try to get a fabricated number, a
defamatory accusation, or a return promise through the post-fix gates via
paraphrase, possessives, inserted adverbs, unit swaps, or numbers spelled in
words. The internal pass tried ~23 paraphrases; assume it missed a class.

Second priority: confirm the relaxations cannot reach a **non**-card script
through any path (workbook import at `exclusiveBatchWorkbook.ts:88-90`,
`/api/generate` body contract at `route.ts:1135-1148`, segment repair, the
render-quality rebuild), and that AI visuals still cannot reach product/CTA
slots.

## Known-open, don't re-flag

One residual, reported and deliberately not patched: when a number carries a
magnitude token, the noun-misattachment prong is inert — card fact "12 percent
of listed tokens" also authorizes "12 percent of all lawsuits". Tightening it
trades a narrow fabrication window for false blocks on legitimate paraphrase.
Say so if you disagree.

Screenshot-grade receipts remain unavailable on this host (Playwright/Ubuntu
26.04). AI broll covers news visuals instead — that is the intended design
now, not a gap.

## Verification already done

`tsc --noEmit` clean; eslint clean; **1179/1179** web tests; every review
attack replayed against the real validators (not mocks) with a PASS/FAIL
table; end-to-end pass for a card-sourced script through inventory, facts,
batch quality, visual contract, binding, and row checks.
