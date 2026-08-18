# Remix run contract

This contract records the operator strategy effective 2026-08-16.

## Required choices per run

Every new Remix run has two independent identity inputs:

1. `Peter asset`: the exact company Peter used by the master and every variant, for example `peter_interviewcoder` or `peter_cluely`.
2. `Hard ad`: either no hard ad or one explicit hard-ad asset ID.

Selecting a company Peter must never imply a hard ad. Selecting a hard ad must never change the Peter asset. A variant top-up inherits only the master contract and must not inherit an unrelated selection from another create form.

Interactive runs default to `peter_interviewcoder` with no hard ad. The operator will explicitly state whether an interactive run should use a hard ad and which company's Peter asset it should use. Existing queued or completed jobs retain their creation-time contract; they are never rewritten in place to follow a later strategy.

New Remix jobs may select only `stewie_clean` or `stewie_nano`. The other historical Stewie rows remain readable so old jobs can render and retry, but they are absent from new-create bootstrap/UI choices and rejected by the create API.

## Daily automatic obligations

The singleton VPS scheduler reconciles eight UTC-day master obligations (520
downstream variants, meeting the internal 500+ daily production floor):

- four InterviewCoder masters with `peter_interviewcoder` and no hard ad;
- four Cluely masters with `peter_cluely`, of which slot 1 uses the reviewed Cluely hard ad and slots 2–4 use no hard ad;
- every master declares exactly 65 downstream variants;
- every master first admits exactly three canary variants; only three successful
  terminal renders release the remaining 62, while any failed/cancelled canary
  blocks that lineage with a stable failure fingerprint;
- Stewie alternates only between `stewie_clean` and `stewie_nano`.

The first enabled tick establishes the activation UTC day; it does not backfill older days. From `eightPackActivatedDay` onward, each later day adds eight new obligations even if earlier work is still queued or paused, so unfinished work accumulates. `COMPLETED`, `QUEUED`, `PROCESSING`, and `PAUSED` each cover one obligation and cannot produce a duplicate. A failed/cancelled master is not replayed: the reconciler selects a fresh source and creates an auditable `:replacement:N` request key. A unique partial database index makes request-key replays atomic.

The state-v1 to state-v2 migration records a separate `eightPackActivatedDay`.
Dates before that day retain their historical 3+3 obligations; the fourth
InterviewCoder and Cluely slots begin only on the upgrade UTC day. Deploying
this contract therefore cannot manufacture a retrospective slot-4 backlog.

The scheduler admits at most two new masters per reconciliation. Master and
Variant capacity are independent: by default no more than two live masters are
admitted while up to 130 live variants (two 65-video waves) provide bounded
pipeline overlap. A full Variant backlog applies backpressure to new masters.
Missing source supply or a missing/unhealthy Cluely hard ad holds only the
affected obligation; it cannot terminate the scheduler tick.

## Controlled performance feedback

`forge:pull-weights` atomically refreshes the local generation-weight cache.
When `PARKOURFORGE_USE_FORGE_WEIGHTS=1`, Remix consumes only the approved
`subtitle_template` and `subtitle_position` dimensions. Weights are clamped to
`0.5..2.0`, choices remain deterministic per master/variant, malformed or
missing caches fall back to the existing cycle, and the selected row plus the
cache SHA-derived Recipe version are persisted for replay and attribution.
The scoring SQL keeps every dimension neutral until it has at least three
posts and at least two distinct values. Promotion remains an explicit env
rollout; the cache cannot modify source admission, Master QA, identity, hard-ad
contracts, fan-out counts, or retry budgets.

## Cluely hard-ad asset

`ad_cluely_v1` is a hash-bound, bundled 9.37-second asset. Its speech is fixed to the reviewed Peter/Stewie exchange and its final card deterministically renders `CLUELYPETER20` and `20% OFF`. It uses official Cluely meeting/product visuals plus the exact coupon card; source URLs and hashes live in the bundled manifest.

The runtime never appends this MP4 unchanged. It extracts three clean panels (meeting demo, transcript UI, coupon card), recomposes them with a job-keyed width/color presentation, and writes a hash-bound proof. The ordinary Remix compositor then supplies Minecraft, selected Peter/Stewie, and subtitles. Variants apply their existing per-variant hard-ad presentation mode on top. Any changed source bytes, stale crop specification, missing audio, wrong coupon, mismatched Peter, or missing proof fails before release/fan-out.

## Library hand-over

Remix inventory remains fungible posting inventory in deterministic packs of 65, but pack membership is partitioned by exact Peter asset before pack boundaries are assigned. InterviewCoder Peter and Cluely Peter videos therefore cannot appear in the same publishing pack. Download receipts continue to remove delivered rows before packing, and source-master lineage remains searchable metadata.

Every newly synchronized Remix artifact records its selected character IDs, exact Peter asset, whether a hard ad was present, and the explicit hard-ad ID when present. Historical artifacts without provable character metadata remain in an `Unclassified Peter` partition rather than being guessed into a company pack.
