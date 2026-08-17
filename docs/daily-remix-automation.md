# Daily Remix automation operations

The daily reconciler runs inside the existing singleton `parkourforge-render-scheduler` tick. It does not create a second timer or a second queue owner.

## Contract

Each UTC day contributes six master goals: three InterviewCoder without hard ads and three Cluely, with exactly one Cluely hard-ad master. Each master declares 65 variants. New work uses only Stewie Clean/Nano and the brand-matched Peter.

State is durable at `GENERATED_DIR/history/daily-remix-automation.json`; a sibling lock prevents overlapping ticks. `REMIX_DAILY_AUTOMATION_START_DATE` may define the first UTC day before the first enabled tick. Once state exists, changing that environment value does not silently rewrite history.

Runtime controls:

- `REMIX_DAILY_AUTOMATION_ENABLED=1`
- `REMIX_DAILY_RECONCILE_MIN_INTERVAL_SEC=300`
- `REMIX_DAILY_MAX_ACTIVE_JOBS=12`
- `REMIX_DAILY_MAX_CREATES_PER_RUN=2`

The scheduler uses only worker HTTP APIs. It never writes the job database directly. Every created master stores `request_key`, `company_id`, and `batch_day_key`; the unique Remix request-key index prevents a double debit/source claim if a tick or API caller races.

## Failure and rollover

Queued, processing, paused, or completed work remains attached to its original daily slot. Later days are still added, so unfinished work rolls forward naturally. A terminal failure permits a new source under a `:replacement:N` key; the failed paid job itself is never replayed. Source exhaustion and missing Cluely hard-ad supply are recorded in reconciler state and retried on later bounded ticks without failing the main scheduler.

## Cluely hard-ad provenance

The reviewed bundle is `services/video-worker/assets/hard_ads/cluely-v1/`. Deployment seeds it into the authoritative runtime hard-ad library as `ad_cluely_v1` after verifying the reviewed MP4 SHA-256 and exact coupon manifest. Runtime extraction coordinates are bound to that same MP4 hash. Replacing the source requires a new reviewed source hash and crop specification; old coordinates cannot silently run on new pixels.

Local rebuilding is explicit via `scripts/build-cluely-hard-ad-assets.py`; the builder uses official Cluely assets, deterministic coupon typography, and separately generated dialogue audio. Cached paid TTS files are ignored by Git.
