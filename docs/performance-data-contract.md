# Performance Data Contract (enterprise system ↔ ParkourForge)

Purpose: join real platform performance with what each video was made of, so
hook/meme/slot scoring can be tuned by data instead of taste.

## What ParkourForge provides (already automated)

Every produced video ships with a sidecar next to the mp4:

```
<company>-<variantId>.mp4
<company>-<variantId>.mp4.composition.json
```

`composition.json` fields:

| field | meaning |
|---|---|
| `videoId` | stable join key: `<companyId>-<variantId>` (also the mp4 basename) |
| `companyId`, `variantId` | brand + script/variant identity |
| `renderedAt` | ISO timestamp |
| `durationSec`, `fileBytes` | container facts |
| `firstBrandSec` | when brand content first appears (null = never) |
| `brollCounts` | `{ai, official, meme, stock, brand_reference}` counts |
| `brolls[]` | per-broll `{atSec, holdSec, kind, source, title}` |

Twelve Labs gate verdicts live in `<variantId>.twelvelabs-qa.json`
(publishScore, decision, issues) when the gate ran.

## What the enterprise system should provide per published video

One row per (videoId, platform, account), any format (CSV/JSON/DB export):

| field | required | notes |
|---|---|---|
| `videoId` | ✅ | copy from the mp4 filename at publish time — this is the whole join |
| `platform` | ✅ | tiktok / instagram / youtube / ... |
| `accountHandle` | ✅ | which account posted it |
| `publishedAt` | ✅ | ISO timestamp |
| `views` | ✅ | at a consistent age (e.g. 72h) or with a snapshot timestamp |
| `avgWatchSec` or `avgWatchPct` | ✅ | the single most predictive retention number |
| `completionRate` | ◻ | if available |
| `likes`, `comments`, `shares`, `saves` | ◻ | engagement |
| `profileVisits`, `linkClicks` | ◻ | mid-funnel |
| `conversions` | ◻ | promo-code redemptions attributed to the video/account |
| `retentionCurve` | ◻ | array of (sec, pctViewing) if exportable — unlocks per-beat analysis |

Multiple snapshots per video are welcome (add `snapshotAt`); we key on the
latest per (videoId, platform, account) unless doing decay analysis.

## First iteration (manual)

Export whatever subset exists to a CSV and hand it over; the analysis join is
`videoId ⟷ composition.json`. First deliverable back: which hook kinds
(meme vs AI thumbnail vs stock), first-brand timing buckets, and hold lengths
correlate with avgWatch/views — per company.
