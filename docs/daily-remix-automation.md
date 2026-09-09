# Daily Remix automation operations

The daily reconciler runs inside the existing singleton `parkourforge-render-scheduler` tick. It does not create a second timer or a second queue owner.

## Contract

Each UTC day contributes eight master goals: four InterviewCoder without hard ads and four Cluely, with exactly one Cluely hard-ad master. Each master declares 65 variants and releases them as three canaries followed by the remaining 62 only after all three canaries succeed. New work uses only Stewie Clean/Nano and the brand-matched Peter.

State is durable at `GENERATED_DIR/history/daily-remix-automation.json`; a sibling lock prevents overlapping ticks. The additive `eightPackActivatedDay` field remains in the version-1 envelope, so the immediately previous release can read and preserve it after a rollback. The reconciler also accepts the unshipped version-2 envelope and rewrites it as rollback-safe version 1. Missing files initialize once; malformed JSON, invalid dates, and unsupported schemas fail closed and never reset accumulated debt to today. `REMIX_DAILY_AUTOMATION_START_DATE` may define the first UTC day before the first enabled tick. Once state exists, changing that environment value does not silently rewrite history.

Runtime controls:

- `REMIX_DAILY_AUTOMATION_ENABLED=1`
- `REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC=300`
- `REMIX_DAILY_MAX_ACTIVE_MASTERS=2`
- `REMIX_DAILY_MAX_ACTIVE_VARIANTS=130`
- `REMIX_DAILY_MAX_CREATES_PER_RUN=2`

Every numeric control is parsed as a canonical finite positive integer. Empty, fractional, exponential, non-finite, zero, and negative values hold the reconciler with an explicit error instead of disabling a bound through `NaN` arithmetic.

The scheduler uses only worker HTTP APIs. It never writes the job database directly. Every created master stores `request_key`, `company_id`, and `batch_day_key`; the unique Remix request-key index prevents a double debit/source claim if a tick or API caller races. Admission reserves a full 65-variant capacity token for every unfinished declared master. With the default 130-variant limit, no more than two daily lineages can be outstanding. Fan-out backstop calls are made one at a time and `/api/bootstrap` is reread after every response, including transport or logical failure, before another lineage is considered.

`GET /api/remix/sources` is cache-only. When that catalog is empty or stale, the reconciler explicitly calls `POST /api/remix/sources/refresh`; the worker's persistent cooldown and daily paid-run budget remain the authority on whether a refresh starts. Cached sources can still be consumed while a bounded refresh runs. Refresh failures, fan-out `{ok:false}` responses, and malformed fan-out responses are retained in the state summary and reported as at-risk instead of being counted as successful reconciliation.

## Failure and rollover

Queued, processing, paused, or completed work remains attached to its original daily slot. Later days are still added, so unfinished work rolls forward naturally. A terminal failure permits a new source under a `:replacement:N` key; the failed paid job itself is never replayed. Source exhaustion and missing Cluely hard-ad supply are recorded in reconciler state and retried on later bounded ticks without failing the main scheduler.

## Cluely hard-ad provenance

The reviewed bundle is `services/video-worker/assets/hard_ads/cluely-v1/`. Deployment seeds it into the authoritative runtime hard-ad library as the exact ID `ad_cluely_v1` and variant `official-product-broll-v1` after verifying the reviewed MP4 SHA-256 and exact coupon manifest. The daily scheduler accepts only that exact enabled, healthy Cluely record; a fuzzy label match or a separately uploaded lookalike cannot satisfy slot 1. Runtime extraction coordinates are bound to that same MP4 hash. Replacing the source requires a new reviewed source hash and crop specification; old coordinates cannot silently run on new pixels.

Local rebuilding is explicit via `scripts/build-cluely-hard-ad-assets.py`; the builder uses official Cluely assets, deterministic coupon typography, and separately generated dialogue audio. Cached paid TTS files are ignored by Git.
