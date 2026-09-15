from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .config import DB_PATH, DEFAULT_USER, RUNTIME_DIR
from .remix_failure import remix_failure_record
from .remix_lineage_contract import (
    DailyRemixContractError,
    daily_remix_child_contract_mismatch,
    daily_remix_master_contract,
    parse_daily_remix_request_key,
    row_is_daily_remix_namespace_owned,
)
from .remix_delivery_evidence import remix_delivery_verdicts


DB_LOCK = threading.RLock()
INSTAGRAM_MEDIA_PATH_RE = re.compile(r"/(?:reels?|p|tv)/([^/?#]+)/?")

# Exclusive queue substrate. A NULL ``pipeline`` means legacy remix semantics —
# no backfill is needed because every claim predicate reads
# ``COALESCE(pipeline, 'remix')``.
EXCLUSIVE_PIPELINE = "exclusive"
# A3: a lost exclusive worker surfaces as a human decision, never an automatic
# requeue — the render phase spends money exactly once per attempt.
EXCLUSIVE_WORKER_LOST_PHASE = "Worker lost — attempt failed"
EXCLUSIVE_WORKER_LOST_ERROR = (
    "Exclusive worker lost contact mid-job. This attempt remains failed. "
    "A managed success goal creates a fresh replacement; legacy jobs require manual retry."
)

FANOUT_STATE_CANARY = "canary"
FANOUT_STATE_FANOUT = "fanout"
FANOUT_STATE_READY = "ready"
FANOUT_STATE_COMPLETE = "complete"
FANOUT_STATE_BLOCKED = "blocked"


class ExclusiveRetryCooldownError(RuntimeError):
    def __init__(self, retry_after_seconds: int):
        self.retry_after_seconds = max(1, int(retry_after_seconds))
        super().__init__(
            "The prior Exclusive worker disappeared after declaring paid-generate intent. "
            f"Wait {self.retry_after_seconds}s before starting a fresh paid attempt."
        )


def _env_int(name: str, default: int, minimum: int = 0, maximum: int = 64) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _env_float(
    name: str,
    default: float,
    minimum: float = 0.0,
    maximum: float = 1.0,
) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def exclusive_worker_count() -> int:
    """CODEX_EXCLUSIVE_WORKERS gates the exclusive remote-claim lane (A8).

    There is no python lane thread for this lane (A1) — the resident Node
    worker claims over ``POST /api/worker/claim`` — so this value only bounds
    how many exclusive jobs may be PROCESSING at once and whether exclusive
    claim requests are honored at all. ``0`` closes the lane (queued jobs wait);
    unset defaults to 3 (A8: the default must clear 210/day); anything else is
    clamped to 1-4.
    """
    raw = os.getenv("CODEX_EXCLUSIVE_WORKERS")
    if raw is None or not raw.strip():
        return 3
    try:
        value = int(raw)
    except ValueError:
        return 3
    if value <= 0:
        return 0
    return min(4, max(1, value))


def exclusive_daily_request_limit() -> int:
    """Rolling-24h sum of requested exclusive videos per company (§4.6).

    The operator default is effectively unbounded (openai-budget memory:
    never re-throttle); the knob exists for clients, not for cost control.
    """
    return _env_int("EXCLUSIVE_DAILY_REQUEST_LIMIT_PER_CLIENT", 10_000, 1, 1_000_000)


def exclusive_generate_retry_cooldown_seconds() -> int:
    """A3 orphan-spend guard for FAILED exclusive worker-loss retries.

    The generation route's per-variant process lock remains the final
    authority. This queue-side window prevents an immediate fresh claim from
    reaching that paid boundary while the lost Node request may still be
    completing. The default matches the generation lock's 45-minute stale
    horizon.
    """
    return _env_int(
        "EXCLUSIVE_GENERATE_RETRY_COOLDOWN_SECONDS",
        45 * 60,
        1,
        24 * 60 * 60,
    )


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def now_label() -> str:
    return datetime.now().strftime("%b %d, %Y %H:%M")


def ensure_runtime() -> None:
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)


@contextmanager
def connect() -> sqlite3.Connection:
    ensure_runtime()
    with DB_LOCK:
        conn = sqlite3.connect(DB_PATH, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=30000")
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()


def init_db() -> None:
    with connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS workspace_user (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              email TEXT NOT NULL,
              tier TEXT NOT NULL,
              credits INTEGER NOT NULL,
              provider TEXT NOT NULL,
              billing_status TEXT NOT NULL,
              plan_name TEXT NOT NULL,
              renewal_label TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transactions (
              id TEXT PRIMARY KEY,
              kind TEXT NOT NULL,
              label TEXT NOT NULL,
              credits_delta INTEGER NOT NULL,
              amount_label TEXT NOT NULL,
              created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS jobs (
              id TEXT PRIMARY KEY,
              source_video_id TEXT NOT NULL,
              title TEXT NOT NULL,
              status TEXT NOT NULL,
              phase TEXT NOT NULL,
              progress INTEGER NOT NULL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              duration_label TEXT NOT NULL,
              source_type TEXT NOT NULL,
              source_label TEXT NOT NULL,
              poster_seed TEXT NOT NULL,
              source_ref TEXT,
              preview_url TEXT,
              credits_cost INTEGER NOT NULL,
              selected_character_ids TEXT NOT NULL,
              subtitle_template_id TEXT NOT NULL,
              subtitle_position TEXT NOT NULL DEFAULT 'bottom',
              resolution TEXT NOT NULL,
              output_label TEXT NOT NULL,
              original_path TEXT,
              work_dir TEXT,
              final_path TEXT,
              error_message TEXT,
              credits_refunded INTEGER NOT NULL DEFAULT 0,
              project_mode TEXT NOT NULL DEFAULT 'growth',
              video_style_id TEXT NOT NULL DEFAULT 'educational',
              script_input_mode TEXT NOT NULL DEFAULT 'topic',
	              product_name TEXT,
	              product_summary TEXT,
	              product_url TEXT,
	              target_audience TEXT,
	              cta_text TEXT,
	              editor_state_json TEXT,
	              hard_ad_id TEXT,
                  remix_source_key TEXT,
                  source_identity_json TEXT,
                  contamination_manifest_path TEXT
	            );

            CREATE TABLE IF NOT EXISTS direct_upload_tickets (
              jti TEXT PRIMARY KEY,
              scope TEXT NOT NULL,
              expires_at INTEGER NOT NULL,
              claimed_at TEXT NOT NULL,
              file_bytes INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS remix_source_catalog (
              source_key TEXT PRIMARY KEY,
              shortcode TEXT NOT NULL,
              author_handle TEXT NOT NULL,
              source_url TEXT NOT NULL,
              preview_url TEXT,
              video_url TEXT,
              caption TEXT,
              posted_at TEXT,
              duration_sec REAL NOT NULL DEFAULT 0,
              plays INTEGER NOT NULL DEFAULT 0,
              views INTEGER NOT NULL DEFAULT 0,
              likes INTEGER NOT NULL DEFAULT 0,
              comments INTEGER NOT NULL DEFAULT 0,
              discovered_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              raw_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS remix_source_claims (
              source_key TEXT PRIMARY KEY,
              root_job_id TEXT NOT NULL,
              claimed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS remix_source_refresh_state (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              last_started_at TEXT,
              last_completed_at TEXT,
              next_allowed_epoch INTEGER NOT NULL DEFAULT 0,
              attempt_day TEXT NOT NULL DEFAULT '',
              attempts_today INTEGER NOT NULL DEFAULT 0,
              last_error TEXT
            );

            CREATE INDEX IF NOT EXISTS remix_source_catalog_rank_idx
              ON remix_source_catalog(plays DESC, views DESC, comments DESC, likes DESC);
	            """
	        )

        columns = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
        for name, ddl in [
            ("project_mode", "TEXT NOT NULL DEFAULT 'growth'"),
            ("video_style_id", "TEXT NOT NULL DEFAULT 'educational'"),
            ("script_input_mode", "TEXT NOT NULL DEFAULT 'topic'"),
            ("product_name", "TEXT"),
            ("product_summary", "TEXT"),
            ("product_url", "TEXT"),
            ("target_audience", "TEXT"),
            ("cta_text", "TEXT"),
            ("editor_state_json", "TEXT"),
            ("hard_ad_id", "TEXT"),
            ("parent_job_id", "TEXT"),
            ("variant_index", "INTEGER"),
            ("fix_state_json", "TEXT"),
            ("resume_attempts", "INTEGER NOT NULL DEFAULT 0"),
            ("remix_source_key", "TEXT"),
            ("source_identity_json", "TEXT"),
            ("contamination_manifest_path", "TEXT"),
            ("delivery_root_id", "TEXT"),
            # Exclusive queue substrate (additive, rollback-compatible).
            # NULL pipeline keeps meaning "remix" so existing rows need no
            # backfill and the claim predicates stay COALESCE-cheap.
            ("pipeline", "TEXT"),
            ("company_id", "TEXT"),
            ("script_json", "TEXT"),
            ("contract_json", "TEXT"),
            ("provenance_json", "TEXT"),
            ("batch_day_key", "TEXT"),
            ("request_key", "TEXT"),
            # A2.1 durable per-attempt spend marker: set via /progress before
            # the paid generate POST; same-attempt recovery is monotonic.
            ("generate_post_intent", "INTEGER NOT NULL DEFAULT 0"),
            # Success-goal metadata is copied onto each attempt so the capped
            # bootstrap feed can render target progress without a second
            # request. The request-level row below remains authoritative.
            ("goal_target", "INTEGER"),
            ("goal_status", "TEXT"),
            ("goal_circuit_reason", "TEXT"),
            ("replacement_for_job_id", "TEXT"),
            # Fan-out lifecycle for growth masters. "Has children yet" is a
            # lagging signal — a master that just completed has none — so the
            # decision to fan and the decision to reclaim both need a durable
            # mark instead. NULL means "not yet fanned".
            ("batch_variant_target", "INTEGER"),
            # New automated Remix masters stage a small, immutable canary
            # wave before the remaining variants are admitted. NULL/0 keeps
            # historical and interactive jobs on their original immediate
            # fan-out contract.
            ("batch_variant_canary", "INTEGER"),
            ("fanout_state", "TEXT"),
            ("fanout_blocked_reason", "TEXT"),
        ]:
            if name not in columns:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} {ddl}")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS exclusive_job_goals (
              request_key TEXT PRIMARY KEY,
              company_id TEXT NOT NULL,
              batch_day_key TEXT NOT NULL,
              base_title TEXT NOT NULL,
              target_completed INTEGER NOT NULL,
              max_attempts INTEGER NOT NULL,
              failure_rate_limit REAL NOT NULL,
              failure_rate_min_samples INTEGER NOT NULL,
              status TEXT NOT NULL,
              circuit_reason TEXT,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL
            )
            """
        )

        # Request-level idempotency (A10/Q6): one job set per request_key.
        # variant_index carries the ordinal within the request, so replaying a
        # create with the same key can never insert a second set even outside
        # the BEGIN IMMEDIATE create transaction. NULL keys (all remix rows)
        # are exempt via the partial index.
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS jobs_request_key_ordinal_uidx
              ON jobs(request_key, variant_index)
              WHERE request_key IS NOT NULL
            """
        )
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS remix_jobs_request_key_uidx
              ON jobs(request_key)
              WHERE request_key IS NOT NULL
                AND COALESCE(pipeline, 'remix') = 'remix'
                AND parent_job_id IS NULL
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS jobs_pipeline_status_idx
              ON jobs(pipeline, status)
              WHERE pipeline IS NOT NULL
            """
        )

        # Older workers represented an operator pause as a FAILED job with a
        # sentinel message. Preserve the operator's intent when upgrading.
        conn.execute(
            """
            UPDATE jobs
            SET status = 'PAUSED', phase = 'Paused by user', error_message = NULL
            WHERE status = 'FAILED'
              AND (LOWER(phase) = 'stopped by user' OR LOWER(error_message) = 'stopped by user')
            """
        )

        upload_columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(direct_upload_tickets)").fetchall()
        }
        if "file_bytes" not in upload_columns:
            conn.execute(
                "ALTER TABLE direct_upload_tickets ADD COLUMN file_bytes INTEGER NOT NULL DEFAULT 0"
            )

        row = conn.execute("SELECT id FROM workspace_user LIMIT 1").fetchone()
        if not row:
            conn.execute(
                """
                INSERT INTO workspace_user (
                  id, name, email, tier, credits, provider, billing_status, plan_name, renewal_label
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    DEFAULT_USER["id"],
                    DEFAULT_USER["name"],
                    DEFAULT_USER["email"],
                    DEFAULT_USER["tier"],
                    DEFAULT_USER["credits"],
                    DEFAULT_USER["provider"],
                    DEFAULT_USER["billing_status"],
                    DEFAULT_USER["plan_name"],
                    DEFAULT_USER["renewal_label"],
                ),
            )
        conn.execute(
            """
            INSERT OR IGNORE INTO remix_source_refresh_state (
              id, next_allowed_epoch, attempt_day, attempts_today
            ) VALUES (1, 0, '', 0)
            """
        )


class DirectUploadQuotaError(RuntimeError):
    pass


def claim_direct_upload_ticket(
    jti: str,
    scope: str,
    expires_at: int,
    *,
    now_epoch: int,
    file_bytes: int = 1,
) -> bool:
    """Atomically consume a signed direct-upload ticket exactly once."""
    clean_jti = str(jti or "").strip()
    clean_scope = str(scope or "").strip()
    if not clean_jti or not clean_scope or int(expires_at) < int(now_epoch):
        return False
    upload_bytes = max(1, int(file_bytes))
    quota_prefix = "SOURCE_UPLOAD" if clean_scope == "source-upload" else "HARD_AD_UPLOAD"
    default_daily_attempts = 1_000 if clean_scope == "source-upload" else 10
    default_daily_bytes = 100_000_000_000 if clean_scope == "source-upload" else 2_000_000_000
    max_daily_attempts = _env_int(
        f"{quota_prefix}_MAX_DAILY_ATTEMPTS", default_daily_attempts, 1, 100_000
    )
    max_daily_bytes = _env_int(
        f"{quota_prefix}_MAX_DAILY_BYTES", default_daily_bytes, 1, 1_000_000_000_000
    )
    day_start = datetime.fromtimestamp(int(now_epoch), timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    ).isoformat(timespec="seconds").replace("+00:00", "Z")
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM direct_upload_tickets WHERE expires_at < ?", (int(now_epoch) - 7 * 86400,))
        usage = conn.execute(
            """
            SELECT COUNT(*) AS attempts, COALESCE(SUM(file_bytes), 0) AS bytes
            FROM direct_upload_tickets
            WHERE claimed_at >= ? AND scope = ?
            """,
            (day_start, clean_scope),
        ).fetchone()
        if (
            int(usage["attempts"] or 0) >= max_daily_attempts
            or int(usage["bytes"] or 0) + upload_bytes > max_daily_bytes
        ):
            raise DirectUploadQuotaError(f"Daily {clean_scope} safety quota is exhausted.")
        try:
            conn.execute(
                """
                INSERT INTO direct_upload_tickets (jti, scope, expires_at, claimed_at, file_bytes)
                VALUES (?, ?, ?, ?, ?)
                """,
                (clean_jti, clean_scope, int(expires_at), now_iso(), upload_bytes),
            )
        except sqlite3.IntegrityError:
            return False
    return True


class ExclusiveDailyLimitError(RuntimeError):
    pass


class ExclusiveRequestKeyConflictError(RuntimeError):
    pass


class RemixSourceAlreadyClaimedError(RuntimeError):
    def __init__(self, source_keys: list[str]):
        self.source_keys = source_keys
        super().__init__(
            "Remix source was already queued or is still inside its reuse cooldown: "
            + ", ".join(source_keys)
        )


def remix_source_reuse_after_days() -> int:
    """Cooldown before a top-performing Reel may return to automatic intake."""

    return _env_int("REMIX_SOURCE_REUSE_AFTER_DAYS", 7, 1, 365)


def remix_source_reuse_top_n() -> int:
    """Number of globally strongest eligible Reels allowed to resurface."""

    return _env_int("REMIX_SOURCE_REUSE_TOP_N", 6, 0, 30)


def _parse_utc_datetime(value: object) -> datetime | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _job_remix_source_key(row: sqlite3.Row) -> str:
    stored = str(row["remix_source_key"] or "").strip()
    if stored:
        return stored
    match = INSTAGRAM_MEDIA_PATH_RE.search(str(row["source_ref"] or ""))
    return f"instagram:{match.group(1)}" if match else ""


def _remix_source_last_used_at_by_key(conn: sqlite3.Connection) -> dict[str, datetime]:
    """Return latest source claim, falling back to legacy root-job timestamps."""

    last_used: dict[str, datetime] = {}
    for row in conn.execute("SELECT source_key, claimed_at FROM remix_source_claims").fetchall():
        source_key = str(row["source_key"] or "").strip()
        claimed_at = _parse_utc_datetime(row["claimed_at"])
        if source_key and claimed_at:
            last_used[source_key] = claimed_at

    rows = conn.execute(
        """
        SELECT remix_source_key, source_ref, created_at
        FROM jobs
        WHERE parent_job_id IS NULL
        """
    ).fetchall()
    for row in rows:
        source_key = _job_remix_source_key(row)
        created_at = _parse_utc_datetime(row["created_at"])
        if not source_key or not created_at or source_key in last_used:
            continue
        last_used[source_key] = created_at
    return last_used


def _reusable_remix_source_keys(
    catalog_rows: list[sqlite3.Row],
    last_used_at: dict[str, datetime],
    *,
    now: datetime | None = None,
) -> set[str]:
    """Return cooled-down keys among the globally most viral eligible Reels."""

    from .remix_sources import remix_source_duration_tier

    top_n = remix_source_reuse_top_n()
    if top_n <= 0:
        return set()
    cooled = [
        row
        for row in catalog_rows
        if remix_source_duration_tier(row["duration_sec"]) is not None
    ]
    cutoff = (now or datetime.now(timezone.utc)) - timedelta(
        days=remix_source_reuse_after_days()
    )
    cooled = [
        row
        for row in cooled
        if (used_at := last_used_at.get(str(row["source_key"] or "").strip())) is not None
        and used_at <= cutoff
    ]
    # ``catalog_rows`` is already ranked by plays/views. Select the strongest
    # sources *after* applying the cooldown; taking the global top N first can
    # leave the UI empty whenever those few Reels were used recently, even
    # though many other high-play Reels have been cooling for weeks.
    return {
        str(row["source_key"] or "").strip()
        for row in cooled[:top_n]
    }


def upsert_remix_source_catalog(items: list[dict[str, Any]]) -> int:
    """Persist normalized discovery results without disturbing one-time usage claims."""
    if not items:
        return 0
    now = now_iso()
    changed = 0
    with connect() as conn:
        for item in items:
            source_key = str(item.get("sourceKey") or item.get("source_key") or "").strip()
            shortcode = str(item.get("shortcode") or "").strip()
            author_handle = str(item.get("authorHandle") or item.get("author_handle") or "").strip().lstrip("@").lower()
            source_url = str(item.get("sourceUrl") or item.get("sourceRef") or item.get("source_url") or "").strip()
            if not source_key or not shortcode or not author_handle or not source_url:
                continue
            metrics = item.get("metrics") if isinstance(item.get("metrics"), dict) else {}
            discovered_at = str(item.get("discoveredAt") or item.get("discovered_at") or now)
            conn.execute(
                """
                INSERT INTO remix_source_catalog (
                  source_key, shortcode, author_handle, source_url, preview_url, video_url,
                  caption, posted_at, duration_sec, plays, views, likes, comments,
                  discovered_at, updated_at, raw_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(source_key) DO UPDATE SET
                  shortcode = excluded.shortcode,
                  author_handle = excluded.author_handle,
                  source_url = excluded.source_url,
                  preview_url = excluded.preview_url,
                  video_url = excluded.video_url,
                  caption = excluded.caption,
                  posted_at = excluded.posted_at,
                  duration_sec = excluded.duration_sec,
                  plays = excluded.plays,
                  views = excluded.views,
                  likes = excluded.likes,
                  comments = excluded.comments,
                  updated_at = excluded.updated_at,
                  raw_json = excluded.raw_json
                """,
                (
                    source_key,
                    shortcode,
                    author_handle,
                    source_url,
                    # Store only a real image URL here. ``previewUrl`` is the
                    # internal on-demand Reel video endpoint; projecting it as
                    # posterUrl would make a 30-card grid download 30 MP4s into
                    # <img> elements.
                    str(
                        item.get("posterUrl")
                        or item.get("poster_url")
                        or item.get("thumbnailUrl")
                        or item.get("thumbnail_url")
                        or item.get("displayUrl")
                        or item.get("display_url")
                        or ""
                    ),
                    str(item.get("videoUrl") or item.get("video_url") or ""),
                    str(item.get("caption") or item.get("title") or "")[:4000],
                    str(item.get("publishedAt") or item.get("postedAt") or item.get("posted_at") or ""),
                    max(0.0, float(item.get("durationSec") or item.get("duration_sec") or 0.0)),
                    max(0, int(metrics.get("plays") or item.get("plays") or item.get("primaryMetric") or 0)),
                    max(0, int(metrics.get("views") or item.get("views") or 0)),
                    max(0, int(metrics.get("likes") or item.get("likes") or 0)),
                    max(0, int(metrics.get("comments") or item.get("comments") or 0)),
                    discovered_at,
                    now,
                    json.dumps(item, ensure_ascii=False),
                ),
            )
            changed += 1
    return changed


def list_available_remix_sources(limit: int = 24) -> list[dict[str, Any]]:
    from .remix_sources import remix_source_duration_tier

    bounded_limit = min(100, max(1, int(limit)))
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT *
            FROM remix_source_catalog
            ORDER BY MAX(plays, views) DESC, comments DESC, likes DESC, posted_at DESC
            """,
        ).fetchall()
        last_used_at = _remix_source_last_used_at_by_key(conn)
    reusable_keys = _reusable_remix_source_keys(rows, last_used_at)
    # Remix cost scales with source length (operator rule 2026-07-27): drop
    # >90s and unknown-length rows outright, and surface <=60s rows ahead of
    # the 60-90s fallback tier. The catalog still stores everything discovery
    # returned, so relaxing the rule later needs no re-scrape.
    unused_rows = [
        row
        for row in rows
        if str(row["source_key"] or "") not in last_used_at
        and remix_source_duration_tier(row["duration_sec"]) is not None
    ]
    reusable_rows = [
        row
        for row in rows
        if str(row["source_key"] or "") in reusable_keys
    ]
    unused_rows.sort(key=lambda row: remix_source_duration_tier(row["duration_sec"]) or 0)
    reusable_rows.sort(key=lambda row: remix_source_duration_tier(row["duration_sec"]) or 0)
    # Reserve each available author's strongest Reel before filling the rest
    # by global rank. Otherwise one very large account can occupy all Top 30
    # UI slots and make the configured six-account discovery look incomplete.
    def select_balanced(candidate_rows: list[sqlite3.Row], row_limit: int) -> list[sqlite3.Row]:
        if row_limit <= 0:
            return []
        first_by_author: dict[str, sqlite3.Row] = {}
        for candidate in candidate_rows:
            author = str(candidate["author_handle"] or "").strip().lower()
            if author and author not in first_by_author:
                first_by_author[author] = candidate
        selected_keys = {
            str(candidate["source_key"] or "")
            for candidate in list(first_by_author.values())[:row_limit]
        }
        for candidate in candidate_rows:
            if len(selected_keys) >= row_limit:
                break
            selected_keys.add(str(candidate["source_key"] or ""))
        return [
            candidate
            for candidate in candidate_rows
            if str(candidate["source_key"] or "") in selected_keys
        ]

    # Fresh sources always win. Viral repeats fill only the remaining slots.
    selected_rows = select_balanced(unused_rows, bounded_limit)
    selected_rows.extend(
        select_balanced(reusable_rows, bounded_limit - len(selected_rows))
    )
    sources: list[dict[str, Any]] = []
    for row in selected_rows:
        try:
            raw = json.loads(row["raw_json"] or "{}")
        except Exception:
            raw = {}
        forbidden_terms = raw.get("forbiddenCreatorTerms") if isinstance(raw, dict) else None
        if not isinstance(forbidden_terms, list):
            forbidden_terms = [row["author_handle"]]
        primary_metric = max(int(row["plays"] or 0), int(row["views"] or 0))
        sources.append(
            {
                "id": f"remix_{row['shortcode']}",
                "shortcode": row["shortcode"],
                "caption": row["caption"] or "",
                "posterUrl": row["preview_url"] or "",
                "previewUrl": f"/api/instagram-preview/{row['shortcode']}",
                "sourceType": "video",
                "sourceLabel": f"@{row['author_handle']}",
                "sourceRef": row["source_url"],
                "durationSec": float(row["duration_sec"] or 0.0),
                "durationLabel": _duration_label(float(row["duration_sec"] or 0.0)),
                "publishedAt": row["posted_at"] or "",
                "sourceKey": row["source_key"],
                "authorHandle": row["author_handle"],
                "forbiddenCreatorTerms": [str(value) for value in forbidden_terms if str(value).strip()],
                "plays": int(row["plays"] or 0),
                "views": int(row["views"] or 0),
                "likes": int(row["likes"] or 0),
                "comments": int(row["comments"] or 0),
                "primaryMetric": primary_metric,
                "autoDiscovered": True,
                "catalogUpdatedAt": row["updated_at"],
                "previouslyUsed": str(row["source_key"] or "") in reusable_keys,
                "lastUsedAt": (
                    last_used_at[str(row["source_key"] or "")]
                    .isoformat(timespec="seconds")
                    .replace("+00:00", "Z")
                    if str(row["source_key"] or "") in reusable_keys
                    else None
                ),
            }
        )
    return sources


def remix_source_catalog_summary() -> dict[str, Any]:
    with connect() as conn:
        row = conn.execute(
            """
            SELECT COUNT(*) AS total, MAX(updated_at) AS updated_at
            FROM remix_source_catalog
            """
        ).fetchone()
        claimed = conn.execute("SELECT COUNT(*) AS total FROM remix_source_claims").fetchone()
    return {
        "total": int(row["total"] if row else 0),
        "claimed": int(claimed["total"] if claimed else 0),
        "lastRefreshedAt": row["updated_at"] if row else None,
    }


def used_remix_source_keys() -> set[str]:
    """Return every Reel already claimed or present in historical/manual jobs."""
    keys: set[str] = set()
    with connect() as conn:
        for row in conn.execute("SELECT source_key FROM remix_source_claims").fetchall():
            value = str(row["source_key"] or "").strip()
            if value:
                keys.add(value)
        rows = conn.execute("SELECT remix_source_key, source_ref FROM jobs").fetchall()
    for row in rows:
        stored = str(row["remix_source_key"] or "").strip()
        if stored:
            keys.add(stored)
        match = INSTAGRAM_MEDIA_PATH_RE.search(str(row["source_ref"] or ""))
        if match:
            keys.add(f"instagram:{match.group(1)}")
    return keys


def remix_source_catalog_entry_for_key(source_key: str) -> dict[str, Any] | None:
    """Return an unused or cooled-down viral catalog identity."""

    clean_key = str(source_key or "").strip()
    if not clean_key:
        return None
    try:
        with connect() as conn:
            rows = conn.execute(
                """
                SELECT *
                FROM remix_source_catalog
                ORDER BY MAX(plays, views) DESC, comments DESC, likes DESC, posted_at DESC
                """,
            ).fetchall()
            row = next(
                (item for item in rows if str(item["source_key"] or "").strip() == clean_key),
                None,
            )
            last_used_at = _remix_source_last_used_at_by_key(conn)
    except sqlite3.OperationalError:
        # A partially initialized process has no authority to vouch for an
        # automatic source. Manual intake will fall back to the safe six-handle
        # cleanup policy, while automatic intake is rejected by its caller.
        return None
    if row is None:
        return None
    reusable_keys = _reusable_remix_source_keys(rows, last_used_at)
    if clean_key in last_used_at and clean_key not in reusable_keys:
        return None
    return {
        "sourceKey": str(row["source_key"] or "").strip(),
        "shortcode": str(row["shortcode"] or "").strip(),
        "authorHandle": str(row["author_handle"] or "").strip(),
        "sourceUrl": str(row["source_url"] or "").strip(),
    }


def remix_source_author_for_key(source_key: str) -> str:
    """Compatibility helper for callers that only need the catalog author."""

    entry = remix_source_catalog_entry_for_key(source_key)
    return str(entry.get("authorHandle") or "").strip() if entry else ""


def remix_source_refresh_summary() -> dict[str, Any]:
    with connect() as conn:
        row = conn.execute("SELECT * FROM remix_source_refresh_state WHERE id = 1").fetchone()
    if row is None:
        return {
            "lastStartedAt": None,
            "lastCompletedAt": None,
            "nextAllowedAt": None,
            "attemptsToday": 0,
            "attemptDay": "",
            "lastError": None,
        }
    next_epoch = int(row["next_allowed_epoch"] or 0)
    next_allowed = (
        datetime.fromtimestamp(next_epoch, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        if next_epoch > 0
        else None
    )
    return {
        "lastStartedAt": row["last_started_at"],
        "lastCompletedAt": row["last_completed_at"],
        "nextAllowedAt": next_allowed,
        "attemptsToday": int(row["attempts_today"] or 0),
        "attemptDay": str(row["attempt_day"] or ""),
        "lastError": row["last_error"],
    }


def begin_remix_source_refresh_attempt(
    *,
    now_epoch: int,
    retry_after_seconds: int,
    max_attempts_per_day: int,
) -> bool:
    """Persistently reserve one paid discovery attempt before starting Apify."""
    now_value = int(now_epoch)
    day = datetime.fromtimestamp(now_value, timezone.utc).date().isoformat()
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """
            INSERT OR IGNORE INTO remix_source_refresh_state (
              id, next_allowed_epoch, attempt_day, attempts_today
            ) VALUES (1, 0, '', 0)
            """
        )
        row = conn.execute("SELECT * FROM remix_source_refresh_state WHERE id = 1").fetchone()
        if row is None:
            return False
        attempts = int(row["attempts_today"] or 0) if str(row["attempt_day"] or "") == day else 0
        if now_value < int(row["next_allowed_epoch"] or 0) or attempts >= max(1, int(max_attempts_per_day)):
            return False
        conn.execute(
            """
            UPDATE remix_source_refresh_state
            SET last_started_at = ?, next_allowed_epoch = ?, attempt_day = ?,
                attempts_today = ?, last_error = NULL
            WHERE id = 1
            """,
            (
                datetime.fromtimestamp(now_value, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
                now_value + max(60, int(retry_after_seconds)),
                day,
                attempts + 1,
            ),
        )
    return True


def finish_remix_source_refresh_attempt(
    *,
    now_epoch: int,
    next_attempt_seconds: int,
    error: str | None,
) -> None:
    now_value = int(now_epoch)
    with connect() as conn:
        conn.execute(
            """
            UPDATE remix_source_refresh_state
            SET last_completed_at = ?, next_allowed_epoch = ?, last_error = ?
            WHERE id = 1
            """,
            (
                datetime.fromtimestamp(now_value, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
                now_value + max(60, int(next_attempt_seconds)),
                str(error or "").strip() or None,
            ),
        )


def _duration_label(duration_sec: float) -> str:
    total = max(0, round(float(duration_sec or 0.0)))
    return f"{total // 60:02d}:{total % 60:02d}" if total else "00:40"


def row_to_user(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "tier": row["tier"],
        "provider": row["provider"],
        "billingStatus": row["billing_status"],
    }


def row_to_transaction(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "kind": row["kind"],
        "label": row["label"],
        "creditsDelta": row["credits_delta"],
        "amountLabel": row["amount_label"],
        "createdAt": row["created_at"],
    }


def _row_json_value(row: Any, key: str) -> Any:
    try:
        raw = row[key] if key in row.keys() else None
    except Exception:
        raw = None
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def row_to_job(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "sourceVideoId": row["source_video_id"],
        "title": row["title"],
        "status": row["status"],
        "phase": row["phase"],
        "progress": row["progress"],
        "renderEngine": "worker-ffmpeg",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "durationLabel": row["duration_label"],
        "sourceType": row["source_type"],
        "sourceLabel": row["source_label"],
        "posterSeed": row["poster_seed"],
        "sourceRef": row["source_ref"],
        "previewUrl": f"/api/jobs/{row['id']}/download" if row["status"] == "COMPLETED" and row["final_path"] else row["preview_url"],
        "selectedCharacterIds": json.loads(row["selected_character_ids"]),
        "subtitleTemplateId": row["subtitle_template_id"],
        "subtitlePosition": row["subtitle_position"],
        "resolution": row["resolution"],
        "outputLabel": row["output_label"],
        "originalPath": row["original_path"],
        "workDir": row["work_dir"],
        "finalPath": row["final_path"],
        "errorMessage": row["error_message"],
        "projectMode": row["project_mode"],
        "videoStyleId": row["video_style_id"],
        "scriptInputMode": row["script_input_mode"],
        "productName": row["product_name"] or "",
        "productSummary": row["product_summary"] or "",
        "productUrl": row["product_url"] or "",
        "targetAudience": row["target_audience"] or "",
        "ctaText": row["cta_text"] or "",
        "editorState": json.loads(row["editor_state_json"]) if row["editor_state_json"] else None,
        "hardAdId": row["hard_ad_id"] if "hard_ad_id" in row.keys() else None,
        "parentJobId": row["parent_job_id"] if "parent_job_id" in row.keys() else None,
        "variantIndex": row["variant_index"] if "variant_index" in row.keys() else None,
        "fixState": json.loads(row["fix_state_json"]) if ("fix_state_json" in row.keys() and row["fix_state_json"]) else None,
        "remixSourceKey": row["remix_source_key"] if "remix_source_key" in row.keys() else None,
        "sourceIdentity": (
            json.loads(row["source_identity_json"])
            if "source_identity_json" in row.keys() and row["source_identity_json"]
            else None
        ),
        "contaminationManifestPath": (
            row["contamination_manifest_path"]
            if "contamination_manifest_path" in row.keys()
            else None
        ),
        "deliveryRootId": row["delivery_root_id"] if "delivery_root_id" in row.keys() else None,
        "batchVariantTarget": (
            row["batch_variant_target"] if "batch_variant_target" in row.keys() else None
        ),
        "batchVariantCanary": (
            row["batch_variant_canary"] if "batch_variant_canary" in row.keys() else None
        ),
        "fanoutState": row["fanout_state"] if "fanout_state" in row.keys() else None,
        "fanoutBlockedReason": (
            row["fanout_blocked_reason"] if "fanout_blocked_reason" in row.keys() else None
        ),
        "pipeline": (
            str(row["pipeline"])
            if "pipeline" in row.keys() and row["pipeline"]
            else "remix"
        ),
        "companyId": row["company_id"] if "company_id" in row.keys() else None,
        "batchDayKey": row["batch_day_key"] if "batch_day_key" in row.keys() else None,
        "requestKey": row["request_key"] if "request_key" in row.keys() else None,
        "generatePostIntent": bool(
            row["generate_post_intent"] if "generate_post_intent" in row.keys() else 0
        ),
        "goalTarget": row["goal_target"] if "goal_target" in row.keys() else None,
        "goalStatus": row["goal_status"] if "goal_status" in row.keys() else None,
        "goalCircuitReason": (
            row["goal_circuit_reason"]
            if "goal_circuit_reason" in row.keys()
            else None
        ),
        "replacementForJobId": (
            row["replacement_for_job_id"]
            if "replacement_for_job_id" in row.keys()
            else None
        ),
        "script": _row_json_value(row, "script_json"),
        "contract": _row_json_value(row, "contract_json"),
        "provenance": _row_json_value(row, "provenance_json"),
    }


def get_user() -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM workspace_user LIMIT 1").fetchone()
        return row_to_user(row)


def list_transactions() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM transactions ORDER BY rowid DESC").fetchall()
        return [row_to_transaction(row) for row in rows]


def list_jobs(limit: int | None = None) -> list[dict[str, Any]]:
    """List jobs, newest first.

    ``limit`` is the A5.2 bootstrap row cap: it bounds how many *terminal*
    rows are returned, while every non-terminal job (QUEUED/PROCESSING/PAUSED)
    is always included so the deploy guard's queueSummary can never undercount
    active work. ``None`` keeps the historical unbounded behavior.
    """
    with connect() as conn:
        if limit is None:
            rows = conn.execute("SELECT * FROM jobs ORDER BY rowid DESC").fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM jobs
                WHERE status IN ('QUEUED', 'PROCESSING', 'PAUSED')
                   OR rowid IN (SELECT rowid FROM jobs ORDER BY rowid DESC LIMIT ?)
                ORDER BY rowid DESC
                """,
                (max(1, int(limit)),),
            ).fetchall()
        return [row_to_job(row) for row in rows]


def get_job_row(job_id: str) -> sqlite3.Row | None:
    with connect() as conn:
        return conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()


def job_has_children(job_id: str) -> bool:
    with connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM jobs WHERE parent_job_id = ? LIMIT 1",
            (str(job_id),),
        ).fetchone()
    return row is not None


def get_remix_job_row_by_request_key(request_key: str) -> sqlite3.Row | None:
    clean_key = str(request_key or "").strip()
    if not clean_key:
        return None
    with connect() as conn:
        return conn.execute(
            """
            SELECT * FROM jobs
            WHERE request_key = ?
              AND COALESCE(pipeline, 'remix') = 'remix'
              AND parent_job_id IS NULL
            ORDER BY rowid ASC
            LIMIT 1
            """,
            (clean_key,),
        ).fetchone()


def list_daily_remix_job_rows(start_day: str) -> list[sqlite3.Row]:
    clean_day = str(start_day or "").strip()
    with connect() as conn:
        return conn.execute(
            """
            SELECT * FROM jobs
            WHERE request_key LIKE 'daily-remix:%'
              AND COALESCE(pipeline, 'remix') = 'remix'
              AND parent_job_id IS NULL
              AND batch_day_key >= ?
            ORDER BY batch_day_key ASC, request_key ASC
            """,
            (clean_day,),
        ).fetchall()


def list_batch_variant_status_rows(
    parent_job_id: str,
    *,
    through_index: int | None = None,
) -> list[sqlite3.Row]:
    """Return the small authoritative status projection used by fan-out gates.

    Keeping this query in the database layer avoids loading full job payloads
    or relying on the capped bootstrap feed. ``through_index`` makes the
    canary decision independent from any later/manual variants.
    """

    params: list[Any] = [str(parent_job_id)]
    index_clause = ""
    if through_index is not None:
        index_clause = "AND variant_index <= ?"
        params.append(max(0, int(through_index)))
    with connect() as conn:
        return conn.execute(
            f"""
            SELECT id, status, phase, error_message, variant_index, updated_at,
                   parent_job_id, pipeline, project_mode, company_id,
                   batch_day_key, selected_character_ids, hard_ad_id,
                   delivery_root_id
            FROM jobs
            WHERE parent_job_id = ?
              AND variant_index IS NOT NULL
              {index_clause}
            ORDER BY variant_index ASC
            """,
            tuple(params),
        ).fetchall()


def list_daily_remix_pack_manifests(start_day: str) -> list[dict[str, Any]]:
    """Project daily master lineages into delivery-oriented pack manifests.

    A terminal Worker row is not itself a delivered success. ``completed`` and
    ``ready`` are backed by a real immutable MP4, its ``remix:<jobId>`` alias,
    authoritative artifact QA, and the persisted Peter/hard-ad contract.
    ``terminalCompleted`` remains visible so artifact-sync/QA convergence can
    be distinguished from render failures without creating paid replacements.
    """

    attempts: list[dict[str, Any]] = []
    for master in list_daily_remix_job_rows(start_day):
        master_id = str(master["id"])
        children = list_batch_variant_status_rows(master_id)
        contract_mismatches: list[dict[str, str]] = []
        try:
            daily_remix_master_contract(master)
        except DailyRemixContractError as exc:
            contract_mismatches.append({"jobId": master_id, "reason": str(exc)})
        contract_mismatches.extend([
            {
                "jobId": str(child["id"]),
                "reason": mismatch,
            }
            for child in children
            if (mismatch := daily_remix_child_contract_mismatch(master, child)) is not None
        ])
        invalid_ids = {str(item["jobId"]) for item in contract_mismatches}
        valid_children = [child for child in children if str(child["id"]) not in invalid_ids]
        counts = {
            status: sum(_status == status for _status in [
                str(row["status"] or "").upper() for row in valid_children
            ])
            for status in ("COMPLETED", "QUEUED", "PROCESSING", "PAUSED", "FAILED", "CANCELLED")
        }
        terminal_completed_children = [
            child
            for child in valid_children
            if str(child["status"] or "").upper() == "COMPLETED"
        ]
        delivery_verdicts = remix_delivery_verdicts(
            master, terminal_completed_children
        )
        deliverable_completed = sum(
            verdict.deliverable for verdict in delivery_verdicts.values()
        )
        delivery_pending = sum(
            verdict.state == "pending" for verdict in delivery_verdicts.values()
        )
        delivery_rejected = sum(
            verdict.state == "rejected" for verdict in delivery_verdicts.values()
        )
        delivery_evidence = [
            {
                "jobId": job_id,
                "state": verdict.state,
                "reason": verdict.reason,
                **(
                    {"artifactId": verdict.artifact_id}
                    if verdict.artifact_id
                    else {}
                ),
            }
            for job_id, verdict in sorted(delivery_verdicts.items())
            if not verdict.deliverable
        ]
        master_status = str(master["status"] or "").upper()
        failure_fingerprints: dict[str, int] = {}
        for child in children:
            if str(child["status"] or "").upper() not in {"FAILED", "CANCELLED"}:
                continue
            failure = remix_failure_record(
                child["error_message"],
                is_variant=True,
                phase=child["phase"],
            )
            fingerprint = str(failure["fingerprint"])
            failure_fingerprints[fingerprint] = failure_fingerprints.get(fingerprint, 0) + 1
        if master_status in {"FAILED", "CANCELLED"}:
            failure = remix_failure_record(
                master["error_message"],
                is_variant=False,
                phase=master["phase"],
            )
            fingerprint = str(failure["fingerprint"])
            failure_fingerprints[fingerprint] = failure_fingerprints.get(fingerprint, 0) + 1
        target = max(0, int(master["batch_variant_target"] or 0))
        canary = max(0, int(master["batch_variant_canary"] or 0))
        fanout_state = str(master["fanout_state"] or "")
        if master_status != "COMPLETED":
            status = f"master_{master_status.casefold()}"
        elif fanout_state == FANOUT_STATE_BLOCKED or contract_mismatches:
            status = FANOUT_STATE_BLOCKED
        elif target > 0 and deliverable_completed >= target:
            status = FANOUT_STATE_READY
        elif delivery_rejected:
            # A proven artifact/identity contradiction is actionable delivery
            # failure even while other variants are still rendering. This is
            # telemetry-only: replacement allocation continues to use Worker
            # terminal outcomes, so no paid render is authorized here.
            status = FANOUT_STATE_BLOCKED
        elif target > 0 and counts["COMPLETED"] >= target:
            status = "delivery_pending"
        elif canary > 0 and len(children) <= canary:
            status = FANOUT_STATE_CANARY
        elif children:
            status = FANOUT_STATE_FANOUT
        else:
            status = "awaiting_fanout"
        request_key = str(master["request_key"] or "")
        identity = parse_daily_remix_request_key(request_key)
        attempt = identity.attempt if identity is not None else 0
        obligation_key = identity.obligation_key if identity is not None else request_key
        blocked_reason = str(master["fanout_blocked_reason"] or "").strip()
        if status == FANOUT_STATE_BLOCKED and not blocked_reason:
            if contract_mismatches:
                blocked_reason = "lineage_contract_mismatch"
            elif delivery_rejected:
                blocked_reason = "delivery_evidence_rejected"
        attempts.append(
            {
                "manifestVersion": 2,
                "packId": f"remix:{master_id}",
                "masterId": master_id,
                "day": str(master["batch_day_key"] or ""),
                "companyId": str(master["company_id"] or ""),
                "requestKey": request_key,
                "obligationKey": obligation_key,
                "attempt": attempt,
                "target": target,
                "canaryTarget": canary,
                "status": status,
                "fanoutState": fanout_state or None,
                "blockedReason": blocked_reason or None,
                "contractMismatches": contract_mismatches,
                "failureFingerprints": failure_fingerprints,
                "attempts": len(children),
                # ``completed`` is intentionally the compatibility name for
                # *deliverable* success. Callers that need render-terminal
                # progress use the explicit terminalCompleted projection.
                "completed": deliverable_completed,
                "terminalCompleted": counts["COMPLETED"],
                "deliverableCompleted": deliverable_completed,
                "deliveryPending": delivery_pending,
                "deliveryRejected": delivery_rejected,
                "deliveryEvidence": delivery_evidence,
                "queued": counts["QUEUED"],
                "processing": counts["PROCESSING"],
                "paused": counts["PAUSED"],
                "failed": counts["FAILED"],
                "cancelled": counts["CANCELLED"],
                "renderSuccessDeficit": max(0, target - counts["COMPLETED"]),
                # Paid replacement allocation is driven only by terminal job
                # outcomes. Registry sync/QA lag is delivery debt, never a
                # signal to regenerate already-rendered bytes.
                "replacementSuccessDeficit": max(
                    0, target - counts["COMPLETED"]
                ),
                "deliverySuccessDeficit": max(0, target - deliverable_completed),
                "successDeficit": max(0, target - deliverable_completed),
                "attemptBudgetRemaining": max(0, target * 2 - len(children)) if target else 0,
                "ready": status == FANOUT_STATE_READY,
            }
        )
    # Failed/cancelled masters are immutable attempts; the daily reconciler
    # creates a fresh source with :replacement:N. The production goal counts
    # the obligation once, while the selected manifest keeps how many prior
    # attempts exist for auditability.
    current_by_obligation: dict[str, dict[str, Any]] = {}
    attempt_counts: dict[str, int] = {}
    for manifest in attempts:
        key = str(manifest["obligationKey"])
        attempt_counts[key] = attempt_counts.get(key, 0) + 1
        current = current_by_obligation.get(key)
        if current is None or int(manifest["attempt"]) >= int(current["attempt"]):
            current_by_obligation[key] = manifest
    manifests = []
    for key in sorted(current_by_obligation):
        manifest = dict(current_by_obligation[key])
        manifest["priorAttemptCount"] = max(0, attempt_counts[key] - 1)
        manifests.append(manifest)
    return manifests


def list_job_rows() -> list[sqlite3.Row]:
    """Raw job rows, snake_case columns intact.

    ``list_jobs`` returns camelCase API shapes; storage policy needs the
    columns themselves.
    """
    with connect() as conn:
        return conn.execute("SELECT * FROM jobs ORDER BY rowid DESC").fetchall()


JOB_INSERT_SQL = """
    INSERT INTO jobs (
      id, source_video_id, title, status, phase, progress, created_at, updated_at, duration_label,
      source_type, source_label, poster_seed, source_ref, preview_url, credits_cost,
      selected_character_ids, subtitle_template_id, subtitle_position, resolution, output_label,
      original_path, work_dir, final_path, error_message, credits_refunded,
      project_mode, video_style_id, script_input_mode, product_name, product_summary, product_url,
      target_audience, cta_text, editor_state_json, hard_ad_id, parent_job_id, variant_index,
      remix_source_key, source_identity_json, contamination_manifest_path, delivery_root_id,
      pipeline, company_id, script_json, contract_json, provenance_json, batch_day_key,
      request_key, generate_post_intent, goal_target, goal_status, goal_circuit_reason,
      replacement_for_job_id, batch_variant_target, batch_variant_canary,
      fanout_state, fanout_blocked_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
"""


def _job_insert_params(payload: dict[str, Any]) -> tuple[Any, ...]:
    return (
        payload["id"], payload["source_video_id"], payload["title"], payload["status"],
        payload["phase"], payload["progress"], payload["created_at"], payload["updated_at"],
        payload["duration_label"], payload["source_type"], payload["source_label"], payload["poster_seed"],
        payload.get("source_ref"), payload.get("preview_url"), payload["credits_cost"],
        payload["selected_character_ids"], payload["subtitle_template_id"], payload["subtitle_position"],
        payload["resolution"], payload["output_label"], payload.get("original_path"), payload.get("work_dir"),
        payload.get("final_path"), payload.get("error_message"), payload.get("credits_refunded", 0),
        payload.get("project_mode", "growth"), payload.get("video_style_id", "educational"),
        payload.get("script_input_mode", "topic"), payload.get("product_name"), payload.get("product_summary"),
        payload.get("product_url"), payload.get("target_audience"), payload.get("cta_text"),
        payload.get("editor_state_json"), payload.get("hard_ad_id"), payload.get("parent_job_id"),
        payload.get("variant_index"), payload.get("remix_source_key"), payload.get("source_identity_json"),
        payload.get("contamination_manifest_path"),
        payload.get("delivery_root_id"),
        payload.get("pipeline"), payload.get("company_id"), payload.get("script_json"),
        payload.get("contract_json"), payload.get("provenance_json"), payload.get("batch_day_key"),
        payload.get("request_key"), payload.get("generate_post_intent", 0),
        payload.get("goal_target"), payload.get("goal_status"),
        payload.get("goal_circuit_reason"),
        payload.get("replacement_for_job_id"),
        payload.get("batch_variant_target"),
        payload.get("batch_variant_canary"),
        payload.get("fanout_state"),
        payload.get("fanout_blocked_reason"),
    )


def insert_job(payload: dict[str, Any]) -> None:
    with connect() as conn:
        conn.execute(JOB_INSERT_SQL, _job_insert_params(payload))


def begin_childless_job_repair(
    job_id: str,
    *,
    fix_state_json: str,
) -> str:
    """Atomically reserve a master for repair before any child can fan out."""

    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise ValueError("Job not found.")
        status = str(row["status"] or "")
        if status not in {"COMPLETED", "FAILED"}:
            raise ValueError("Only completed or failed jobs can enter B-roll repair.")
        child_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM jobs WHERE parent_job_id = ?",
                (job_id,),
            ).fetchone()[0]
        )
        if child_count:
            raise ValueError(
                "This master already has Variant children; repair requires a new master lineage."
            )
        conn.execute(
            """
            UPDATE jobs
            SET status = 'PROCESSING', phase = 'B-roll repair',
                fix_state_json = ?, error_message = NULL, updated_at = ?
            WHERE id = ?
            """,
            (fix_state_json, now_iso(), job_id),
        )
        return status


def _daily_lineage_contract_error(parent: Any, children: list[Any]) -> str | None:
    if not row_is_daily_remix_namespace_owned(parent):
        return None
    try:
        daily_remix_master_contract(parent)
    except DailyRemixContractError as exc:
        return f"lineage_contract_mismatch:{parent['id']}:{exc}"
    for child in children:
        mismatch = daily_remix_child_contract_mismatch(parent, child)
        if mismatch is not None:
            return f"lineage_contract_mismatch:{child['id']}:{mismatch}"
    return None


def _block_variant_lineage_in_conn(
    conn: sqlite3.Connection,
    *,
    parent_job_id: str,
    reason: str,
) -> None:
    conn.execute(
        """
        UPDATE jobs
        SET fanout_state = ?, fanout_blocked_reason = ?, updated_at = ?
        WHERE id = ?
        """,
        (FANOUT_STATE_BLOCKED, str(reason), now_iso(), parent_job_id),
    )


def insert_batch_variant_jobs(
    parent_job_id: str,
    count: int,
    payload_factory: Callable[[int], dict[str, Any]],
    *,
    target_total: int | None = None,
    completed_fanout_state: str = FANOUT_STATE_COMPLETE,
) -> dict[str, Any]:
    """Allocate variant indexes and insert the whole wave atomically.

    The old fan-out path computed ``max(variant_index)`` outside a transaction
    and then called ``insert_job`` once per child. Two completion/poller calls
    could allocate the same wave, while a failure halfway through left a
    permanently underfilled master that ``has children`` would skip forever.

    ``BEGIN IMMEDIATE`` serializes every allocator. Manual requests add
    ``count`` more variants; declared fan-out passes ``target_total`` and only
    fills the gap to that target. Any exception rolls back the complete wave.
    """

    requested = max(0, min(100, int(count)))
    desired_total = (
        max(0, min(100, int(target_total)))
        if target_total is not None
        else None
    )
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        parent = conn.execute(
            "SELECT * FROM jobs WHERE id = ?",
            (parent_job_id,),
        ).fetchone()
        if parent is None:
            raise ValueError("Parent job not found.")
        if str(parent["status"] or "") != "COMPLETED":
            raise ValueError("Only completed jobs can be batch-varied.")

        existing_rows = conn.execute(
            """
            SELECT *
            FROM jobs
            WHERE parent_job_id = ?
            ORDER BY variant_index
            """,
            (parent_job_id,),
        ).fetchall()
        existing_count = len(existing_rows)
        existing_indexes = [
            int(row["variant_index"])
            for row in existing_rows
            if row["variant_index"] is not None
        ]
        create_count = (
            min(requested, max(0, desired_total - existing_count))
            if desired_total is not None
            else requested
        )
        contract_error = _daily_lineage_contract_error(parent, list(existing_rows))
        if contract_error is not None:
            _block_variant_lineage_in_conn(
                conn,
                parent_job_id=parent_job_id,
                reason=contract_error,
            )
            return {
                "created": [],
                "count": 0,
                "existingCount": existing_count,
                "totalCount": existing_count,
                "targetTotal": desired_total,
                "targetSatisfied": False,
                "fanoutState": FANOUT_STATE_BLOCKED,
                "blockedReason": contract_error,
            }
        start_index = (max(existing_indexes) if existing_indexes else 0) + 1
        created: list[dict[str, Any]] = []
        for offset in range(create_count):
            variant_index = start_index + offset
            payload = payload_factory(variant_index)
            payload["parent_job_id"] = parent_job_id
            payload["variant_index"] = variant_index
            created.append(payload)

        generated_contract_error = _daily_lineage_contract_error(parent, created)
        if generated_contract_error is not None:
            _block_variant_lineage_in_conn(
                conn,
                parent_job_id=parent_job_id,
                reason=generated_contract_error,
            )
            return {
                "created": [],
                "count": 0,
                "existingCount": existing_count,
                "totalCount": existing_count,
                "targetTotal": desired_total,
                "targetSatisfied": False,
                "fanoutState": FANOUT_STATE_BLOCKED,
                "blockedReason": generated_contract_error,
            }
        for payload in created:
            conn.execute(JOB_INSERT_SQL, _job_insert_params(payload))

        total_after = existing_count + len(created)
        target_satisfied = desired_total is not None and total_after >= desired_total
        if created or target_satisfied:
            conn.execute(
                """
                UPDATE jobs
                SET fanout_state = ?, fanout_blocked_reason = NULL, updated_at = ?
                WHERE id = ?
                """,
                (str(completed_fanout_state), now_iso(), parent_job_id),
            )
        return {
            "created": created,
            "count": len(created),
            "existingCount": existing_count,
            "totalCount": total_after,
            "targetTotal": desired_total,
            "targetSatisfied": target_satisfied,
            "fanoutState": str(completed_fanout_state) if created or target_satisfied else None,
            "blockedReason": None,
        }


def insert_batch_variant_replacement_jobs(
    parent_job_id: str,
    success_target: int,
    max_attempts: int,
    payload_factory: Callable[[int], dict[str, Any]],
) -> dict[str, Any]:
    """Atomically keep enough viable children to reach a success target.

    ``insert_batch_variant_jobs(target_total=...)`` deliberately counts rows;
    that is correct for the initial deterministic wave. Production delivery,
    however, needs 65 successful videos. This allocator counts COMPLETED plus
    still-viable children under one ``BEGIN IMMEDIATE`` and fills only the
    deficit, so concurrent completion callbacks cannot over-create retries.
    """

    target = max(1, min(100, int(success_target)))
    attempt_limit = max(target, min(300, int(max_attempts)))
    viable_statuses = {"COMPLETED", "QUEUED", "PROCESSING", "PAUSED"}
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        parent = conn.execute(
            "SELECT * FROM jobs WHERE id = ?",
            (parent_job_id,),
        ).fetchone()
        if parent is None:
            raise ValueError("Parent job not found.")
        if str(parent["status"] or "") != "COMPLETED":
            raise ValueError("Only completed jobs can be batch-varied.")
        rows = conn.execute(
            """
            SELECT *
            FROM jobs
            WHERE parent_job_id = ?
            ORDER BY variant_index ASC
            """,
            (parent_job_id,),
        ).fetchall()
        contract_error = _daily_lineage_contract_error(parent, list(rows))
        if contract_error is not None:
            valid_rows = [
                row
                for row in rows
                if daily_remix_child_contract_mismatch(parent, row) is None
            ]
            valid_completed = sum(
                str(row["status"] or "").upper() == "COMPLETED"
                for row in valid_rows
            )
            valid_viable = sum(
                str(row["status"] or "").upper() in viable_statuses
                for row in valid_rows
            )
            _block_variant_lineage_in_conn(
                conn,
                parent_job_id=parent_job_id,
                reason=contract_error,
            )
            return {
                "created": [],
                "count": 0,
                "existingCount": len(rows),
                "totalCount": len(rows),
                "targetTotal": target,
                "targetSatisfied": False,
                "completedCount": valid_completed,
                "viableCount": valid_viable,
                "budgetExhausted": False,
                "fanoutState": FANOUT_STATE_BLOCKED,
                "blockedReason": contract_error,
            }
        completed = sum(str(row["status"] or "").upper() == "COMPLETED" for row in rows)
        viable = sum(str(row["status"] or "").upper() in viable_statuses for row in rows)
        deficit = max(0, target - viable)
        remaining_budget = max(0, attempt_limit - len(rows))
        create_count = min(deficit, remaining_budget)
        existing_indexes = [
            int(row["variant_index"])
            for row in rows
            if row["variant_index"] is not None
        ]
        start_index = (max(existing_indexes) if existing_indexes else 0) + 1
        created: list[dict[str, Any]] = []
        for offset in range(create_count):
            variant_index = start_index + offset
            payload = payload_factory(variant_index)
            payload["parent_job_id"] = parent_job_id
            payload["variant_index"] = variant_index
            created.append(payload)

        generated_contract_error = _daily_lineage_contract_error(parent, created)
        if generated_contract_error is not None:
            _block_variant_lineage_in_conn(
                conn,
                parent_job_id=parent_job_id,
                reason=generated_contract_error,
            )
            return {
                "created": [],
                "count": 0,
                "existingCount": len(rows),
                "totalCount": len(rows),
                "targetTotal": target,
                "targetSatisfied": False,
                "completedCount": completed,
                "viableCount": viable,
                "budgetExhausted": False,
                "fanoutState": FANOUT_STATE_BLOCKED,
                "blockedReason": generated_contract_error,
            }
        for payload in created:
            conn.execute(JOB_INSERT_SQL, _job_insert_params(payload))

        viable_after = viable + len(created)
        ready = completed >= target
        budget_exhausted = viable_after < target and remaining_budget <= create_count
        state = (
            FANOUT_STATE_READY
            if ready
            else FANOUT_STATE_BLOCKED
            if budget_exhausted
            else FANOUT_STATE_FANOUT
        )
        reason = (
            f"variant_replacement_budget_exhausted:{completed}/{target}:attempts={len(rows)}"
            if budget_exhausted
            else None
        )
        conn.execute(
            """
            UPDATE jobs
            SET fanout_state = ?, fanout_blocked_reason = ?, updated_at = ?
            WHERE id = ?
            """,
            (state, reason, now_iso(), parent_job_id),
        )
        return {
            "created": created,
            "count": len(created),
            "existingCount": len(rows),
            "totalCount": len(rows) + len(created),
            "targetTotal": target,
            "targetSatisfied": ready,
            "completedCount": completed,
            "viableCount": viable_after,
            "budgetExhausted": budget_exhausted,
            "fanoutState": state,
            "blockedReason": reason,
        }


def update_job(job_id: str, patch: dict[str, Any]) -> None:
    with connect() as conn:
        current = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if current is None:
            return
        next_row = dict(current)
        next_row.update(patch)
        next_row["updated_at"] = now_iso()
        conn.execute(
            """
            UPDATE jobs
            SET title = ?, status = ?, phase = ?, progress = ?, created_at = ?, updated_at = ?, preview_url = ?, subtitle_template_id = ?,
                subtitle_position = ?, resolution = ?, output_label = ?, original_path = ?, work_dir = ?,
	                final_path = ?, error_message = ?, credits_cost = ?, credits_refunded = ?, project_mode = ?, video_style_id = ?,
	                script_input_mode = ?, product_name = ?, product_summary = ?, product_url = ?, target_audience = ?, cta_text = ?, editor_state_json = ?,
	                hard_ad_id = ?, parent_job_id = ?, variant_index = ?, fix_state_json = ?,
	                resume_attempts = ?, remix_source_key = ?, source_identity_json = ?,
                    contamination_manifest_path = ?, delivery_root_id = ?
            WHERE id = ?
            """,
            (
                next_row["title"],
                next_row["status"],
                next_row["phase"],
                next_row["progress"],
                next_row["created_at"],
                next_row["updated_at"],
                next_row.get("preview_url"),
                next_row["subtitle_template_id"],
                next_row["subtitle_position"],
                next_row["resolution"],
                next_row["output_label"],
                next_row.get("original_path"),
                next_row.get("work_dir"),
                next_row.get("final_path"),
                next_row.get("error_message"),
                next_row.get("credits_cost", 0),
                next_row.get("credits_refunded", 0),
                next_row.get("project_mode", "growth"),
                next_row.get("video_style_id", "educational"),
                next_row.get("script_input_mode", "topic"),
                next_row.get("product_name"),
                next_row.get("product_summary"),
                next_row.get("product_url"),
                next_row.get("target_audience"),
                next_row.get("cta_text"),
                next_row.get("editor_state_json"),
                next_row.get("hard_ad_id"),
                next_row.get("parent_job_id"),
                next_row.get("variant_index"),
                next_row.get("fix_state_json"),
                next_row.get("resume_attempts", 0),
                next_row.get("remix_source_key"),
                next_row.get("source_identity_json"),
                next_row.get("contamination_manifest_path"),
                next_row.get("delivery_root_id"),
                job_id,
            ),
        )


def retry_failed_exclusive_job(job_id: str) -> bool:
    """Atomically open a fresh A3 attempt for one FAILED exclusive job.

    A marker on an ordinary, explicitly reported failure is safe to reset:
    that worker returned from the generation route and reported its terminal
    result. A worker-lost marker is ambiguous, so it must age past the retry
    cooldown first. Successful human retry clears the prior attempt's marker;
    the next worker will set it again immediately before its own paid POST.
    """
    current_time = datetime.now(timezone.utc)
    current_iso = current_time.isoformat(timespec="seconds").replace("+00:00", "Z")
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """
            SELECT status, phase, updated_at, generate_post_intent,
                   COALESCE(pipeline, 'remix') AS pipeline
            FROM jobs
            WHERE id = ?
            """,
            (job_id,),
        ).fetchone()
        if row is None or str(row["pipeline"]) != EXCLUSIVE_PIPELINE:
            return False
        if str(row["status"]) != "FAILED":
            return False

        has_spend_intent = int(row["generate_post_intent"] or 0) == 1
        worker_was_lost = str(row["phase"] or "") == EXCLUSIVE_WORKER_LOST_PHASE
        if has_spend_intent and worker_was_lost:
            cooldown = exclusive_generate_retry_cooldown_seconds()
            try:
                raw_updated_at = str(row["updated_at"] or "").strip()
                normalized = (
                    raw_updated_at[:-1] + "+00:00"
                    if raw_updated_at.endswith("Z")
                    else raw_updated_at
                )
                failed_at = datetime.fromisoformat(normalized)
                if failed_at.tzinfo is None:
                    failed_at = failed_at.replace(tzinfo=timezone.utc)
                age_seconds = max(
                    0.0,
                    (current_time - failed_at.astimezone(timezone.utc)).total_seconds(),
                )
            except Exception:
                # A malformed timestamp has no authority to shorten the
                # orphan guard. Require the full configured cooldown.
                age_seconds = 0.0
            remaining = cooldown - age_seconds
            if remaining > 0:
                raise ExclusiveRetryCooldownError(math.ceil(remaining))

        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                created_at = ?,
                updated_at = ?,
                error_message = NULL,
                final_path = NULL,
                credits_cost = 0,
                credits_refunded = 0,
                resume_attempts = 0,
                generate_post_intent = 0
            WHERE id = ? AND status = 'FAILED'
              AND COALESCE(pipeline, 'remix') = ?
            """,
            (current_iso, current_iso, job_id, EXCLUSIVE_PIPELINE),
        )
        return int(result.rowcount or 0) == 1


def max_resume_attempts() -> int:
    """How many times a stuck PROCESSING job may be auto-requeued before it is
    dead-lettered to FAILED. Without this cap a render that keeps dying mid-flight
    (OOM kill, worker restart) is requeued → reclaimed → dies → forever, pinning
    every CPU with ffmpeg and starving healthy renders (incident 2026-07-07)."""
    return _env_int("CODEX_MAX_RESUME_ATTEMPTS", 3, 1, 20)


def requeue_processing_jobs(stale_after_minutes: int = 60, job_is_live=None) -> int:
    """Recover PROCESSING jobs whose ``updated_at`` went stale.

    ``job_is_live`` (A3): an optional ``row -> bool`` callback that vetoes
    recovery for jobs whose local process group is demonstrably alive —
    ``updated_at`` alone cannot tell a slow render from a dead worker. Remote
    workers stay fresh instead via the /progress and per-job /heartbeat
    endpoints, which bump ``updated_at``.

    Exclusive jobs are never auto-requeued (A3): their render phase spends
    money exactly once per attempt, so a lost worker surfaces as FAILED with
    ``EXCLUSIVE_WORKER_LOST_PHASE``, never back to QUEUED. A managed success
    goal may create a distinct replacement; legacy jobs remain human-retry.
    """
    cutoff = (
        datetime.now(timezone.utc) - timedelta(minutes=max(1, stale_after_minutes))
    ).isoformat(timespec="seconds").replace("+00:00", "Z")
    cap = max_resume_attempts()
    with connect() as conn:
        stale_rows = conn.execute(
            """
            SELECT id, work_dir, resume_attempts, COALESCE(pipeline, 'remix') AS pipeline
            FROM jobs
            WHERE status = 'PROCESSING' AND updated_at < ?
            """,
            (cutoff,),
        ).fetchall()

    worker_lost: list[str] = []
    dead_lettered: list[str] = []
    requeue_ids: list[str] = []
    for row in stale_rows:
        if job_is_live is not None and job_is_live(row):
            continue
        if str(row["pipeline"]) == EXCLUSIVE_PIPELINE:
            worker_lost.append(str(row["id"]))
        elif int(row["resume_attempts"] or 0) >= cap:
            # Jobs that already spent their resume budget: stop the loop, mark FAILED.
            dead_lettered.append(str(row["id"]))
        else:
            requeue_ids.append(str(row["id"]))

    requeued = 0
    if worker_lost or dead_lettered or requeue_ids:
        # DB_LOCK was released between the snapshot above and these writes, so
        # every UPDATE re-checks ``updated_at < cutoff``: a job whose worker
        # heartbeat/progress landed in the window is alive and must be spared.
        with connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if worker_lost:
                for job_id in worker_lost:
                    _fail_exclusive_job_in_conn(
                        conn,
                        job_id,
                        phase=EXCLUSIVE_WORKER_LOST_PHASE,
                        error=EXCLUSIVE_WORKER_LOST_ERROR,
                        updated_before=cutoff,
                    )
            if dead_lettered:
                placeholders = ", ".join("?" for _ in dead_lettered)
                conn.execute(
                    f"""
                    UPDATE jobs
                    SET status = 'FAILED',
                        phase = 'Failed',
                        error_message = 'Dead-lettered after ' || resume_attempts
                            || ' resume attempts (render kept failing to finish)',
                        updated_at = ?
                    WHERE status = 'PROCESSING' AND updated_at < ? AND id IN ({placeholders})
                    """,
                    (now_iso(), cutoff, *dead_lettered),
                )
            # Everyone still under the cap: requeue and count the attempt.
            if requeue_ids:
                placeholders = ", ".join("?" for _ in requeue_ids)
                result = conn.execute(
                    f"""
                    UPDATE jobs
                    SET status = 'QUEUED',
                        phase = 'Waiting for slot',
                        progress = 0,
                        resume_attempts = resume_attempts + 1,
                        updated_at = ?,
                        error_message = NULL
                    WHERE status = 'PROCESSING' AND updated_at < ? AND id IN ({placeholders})
                    """,
                    (now_iso(), cutoff, *requeue_ids),
                )
                requeued = int(result.rowcount or 0)
    for job_id in dead_lettered:
        refund_failed_job_credits(job_id, "Refunded dead-lettered job (exceeded resume attempts)")
    return requeued


def claim_next_queued_job(lane: str = "any") -> str | None:
    if lane == "variant":
        predicate = "candidate.status = 'QUEUED' AND candidate.parent_job_id IS NOT NULL AND COALESCE(candidate.project_mode, 'growth') != 'ad'"
        parent_limit = _env_int("CODEX_VARIANT_PARENT_WORKERS", 4, 1, 8)
        query = f"""
            SELECT candidate.id
            FROM jobs candidate
            WHERE {predicate}
              AND (
                SELECT COUNT(*)
                FROM jobs active
                WHERE active.parent_job_id = candidate.parent_job_id
                  AND active.status = 'PROCESSING'
                  AND COALESCE(active.project_mode, 'growth') != 'ad'
              ) < ?
            ORDER BY candidate.rowid ASC
            LIMIT 1
        """
        query_params: tuple[Any, ...] = (parent_limit,)
    elif lane == "soft_ad":
        predicate = "candidate.status = 'QUEUED' AND candidate.parent_job_id IS NOT NULL AND COALESCE(candidate.project_mode, 'growth') = 'ad'"
        parent_limit = _env_int("CODEX_SOFT_AD_PARENT_WORKERS", 2, 1, 4)
        query = f"""
            SELECT candidate.id
            FROM jobs candidate
            WHERE {predicate}
              AND (
                SELECT COUNT(*)
                FROM jobs active
                WHERE active.parent_job_id = candidate.parent_job_id
                  AND active.status = 'PROCESSING'
                  AND COALESCE(active.project_mode, 'growth') = 'ad'
              ) < ?
            ORDER BY candidate.rowid ASC
            LIMIT 1
        """
        query_params = (parent_limit,)
    elif lane == "exclusive":
        # A1/A8: no python lane thread claims here — the resident Node worker
        # does, over /api/worker/claim. CODEX_EXCLUSIVE_WORKERS both closes the
        # lane (0) and caps how many exclusive jobs may be PROCESSING at once,
        # so an over-eager remote claimer cannot exceed its configured width.
        workers = exclusive_worker_count()
        if workers <= 0:
            return None
        predicate = f"candidate.status = 'QUEUED' AND candidate.pipeline = '{EXCLUSIVE_PIPELINE}'"
        query = f"""
            SELECT candidate.id
            FROM jobs candidate
            WHERE {predicate}
              AND (
                SELECT COUNT(*)
                FROM jobs active
                WHERE active.pipeline = '{EXCLUSIVE_PIPELINE}'
                  AND active.status = 'PROCESSING'
              ) < ?
            ORDER BY candidate.rowid ASC
            LIMIT 1
        """
        query_params = (workers,)
    elif lane == "master":
        # A4: exclusive jobs also have parent_job_id IS NULL — without the
        # pipeline guard a remix master/any claimer would grab one and fail it.
        predicate = (
            "candidate.status = 'QUEUED' AND candidate.parent_job_id IS NULL"
            f" AND COALESCE(candidate.pipeline, 'remix') != '{EXCLUSIVE_PIPELINE}'"
        )
        query = f"SELECT candidate.id FROM jobs candidate WHERE {predicate} ORDER BY candidate.rowid ASC LIMIT 1"
        query_params = ()
    else:
        predicate = (
            "candidate.status = 'QUEUED'"
            f" AND COALESCE(candidate.pipeline, 'remix') != '{EXCLUSIVE_PIPELINE}'"
        )
        query = f"SELECT candidate.id FROM jobs candidate WHERE {predicate} ORDER BY candidate.rowid ASC LIMIT 1"
        query_params = ()

    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(query, query_params).fetchone()
        if row is None:
            return None
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'PROCESSING',
                phase = 'Worker claimed',
                progress = CASE WHEN progress > 0 THEN progress ELSE 1 END,
                updated_at = ?,
                error_message = NULL
            WHERE id = ? AND status = 'QUEUED'
            """,
            (now_iso(), row["id"]),
        )
        if int(result.rowcount or 0) != 1:
            return None
        return str(row["id"])


def update_job_progress_if_processing(
    job_id: str,
    *,
    phase: str | None = None,
    progress: int | None = None,
    script_json: str | None = None,
    contract_json: str | None = None,
    provenance_json: str | None = None,
    generate_post_intent: bool | None = None,
    batch_day_key: str | None = None,
    preserve_remote_finalization: bool = False,
) -> bool:
    """Single-statement progress write guarded on status = PROCESSING (A4).

    Never touches ``status`` or ``error_message``: progress narration is not an
    error, and only the claim/complete/fail/stop paths may move a job between
    states. Returns False when the row is missing or no longer PROCESSING, so
    a straggler post can never resurrect a PAUSED/FAILED/COMPLETED job.

    ``generate_post_intent`` is monotonic within one attempt (A2.1): once a
    worker declares intent to issue the paid generate POST it stays declared,
    so crash-after-POST is decidable on resume instead of inferred. Only A3's
    explicit FAILED-job retry transaction may reset it for a fresh attempt.
    """
    sets = ["updated_at = ?"]
    params: list[Any] = [now_iso()]
    if phase:
        sets.append("phase = ?")
        params.append(str(phase))
    if progress is not None:
        sets.append("progress = ?")
        params.append(max(0, min(99, int(progress))))
    if script_json is not None:
        sets.append("script_json = ?")
        params.append(script_json)
    if contract_json is not None:
        sets.append("contract_json = ?")
        params.append(contract_json)
    if provenance_json is not None:
        sets.append("provenance_json = ?")
        params.append(provenance_json)
    if generate_post_intent:
        sets.append("generate_post_intent = 1")
    if batch_day_key:
        sets.append("batch_day_key = ?")
        params.append(str(batch_day_key))
    finalize_predicate = (
        " AND NOT (COALESCE(pipeline, 'remix') = 'remix' "
        "AND (phase = 'Appending Hard Ad' OR phase LIKE 'Remote finalize%'))"
        if preserve_remote_finalization
        else ""
    )
    with connect() as conn:
        result = conn.execute(
            f"UPDATE jobs SET {', '.join(sets)} "
            f"WHERE id = ? AND status = 'PROCESSING'{finalize_predicate}",
            (*params, job_id),
        )
        return int(result.rowcount or 0) == 1


def begin_remote_remix_finalization(job_id: str, *, phase: str) -> bool:
    """Claim finalization without reviving a terminal or paused Remix job."""

    with connect() as conn:
        result = conn.execute(
            """
            UPDATE jobs
            SET phase = ?, progress = 99, error_message = NULL,
                final_path = NULL, preview_url = NULL, updated_at = ?
            WHERE id = ?
              AND status = 'PROCESSING'
              AND COALESCE(pipeline, 'remix') = 'remix'
            """,
            (str(phase), now_iso(), job_id),
        )
        return int(result.rowcount or 0) == 1


def complete_remote_remix_finalization(
    job_id: str,
    *,
    phase: str,
    final_path: str,
    work_dir: str,
    preview_url: str,
    resolution: str | None = None,
    original_path: str | None = None,
    contamination_manifest_path: str | None = None,
) -> bool:
    """Publish a remote Remix result only while its finalize lease is live."""

    sets = [
        "status = 'COMPLETED'",
        "phase = ?",
        "progress = 100",
        "final_path = ?",
        "work_dir = ?",
        "preview_url = ?",
        "error_message = NULL",
        "updated_at = ?",
    ]
    params: list[Any] = [
        str(phase),
        str(final_path),
        str(work_dir),
        str(preview_url),
        now_iso(),
    ]
    if original_path is not None:
        sets.append("original_path = ?")
        params.append(str(original_path))
    if resolution is not None:
        sets.append("resolution = ?")
        params.append(str(resolution))
    if contamination_manifest_path is not None:
        sets.append("contamination_manifest_path = ?")
        params.append(str(contamination_manifest_path))
    with connect() as conn:
        result = conn.execute(
            f"""
            UPDATE jobs
            SET {', '.join(sets)}
            WHERE id = ?
              AND status = 'PROCESSING'
              AND COALESCE(pipeline, 'remix') = 'remix'
              AND (phase = 'Appending Hard Ad' OR phase LIKE 'Remote finalize%')
            """,
            (*params, job_id),
        )
        return int(result.rowcount or 0) == 1


def fail_remote_remix_if_processing(
    job_id: str,
    *,
    phase: str,
    error: str,
    finalizing_only: bool = False,
) -> bool:
    """Terminal CAS for remote Remix failure reports.

    Normal worker failures cannot interrupt a finalizer that already owns the
    job. Finalizer validation failures use ``finalizing_only`` so they cannot
    overwrite a concurrent operator pause.
    """

    phase_predicate = (
        "AND (phase = 'Appending Hard Ad' OR phase LIKE 'Remote finalize%')"
        if finalizing_only
        else "AND phase != 'Appending Hard Ad' AND phase NOT LIKE 'Remote finalize%'"
    )
    with connect() as conn:
        result = conn.execute(
            f"""
            UPDATE jobs
            SET status = 'FAILED', phase = ?, error_message = ?, updated_at = ?
            WHERE id = ?
              AND status = 'PROCESSING'
              AND COALESCE(pipeline, 'remix') = 'remix'
              {phase_predicate}
            """,
            (str(phase), str(error)[:4000], now_iso(), job_id),
        )
        return int(result.rowcount or 0) == 1


def update_job_fanout(
    job_id: str,
    *,
    state: str | None = None,
    blocked_reason: str | None = None,
    variant_target: int | None = None,
) -> bool:
    """Narrow writer for the fan-out lifecycle columns.

    Kept off ``update_job``'s wide UPDATE on purpose: this runs from the
    completion path and from the fan-out API, and neither should be able to
    clobber an unrelated column it happened to read stale.
    """

    sets = ["updated_at = ?"]
    params: list[Any] = [now_iso()]
    if state is not None:
        sets.append("fanout_state = ?")
        params.append(str(state) or None)
    if blocked_reason is not None:
        sets.append("fanout_blocked_reason = ?")
        params.append(str(blocked_reason) or None)
    if variant_target is not None:
        sets.append("batch_variant_target = ?")
        params.append(max(0, int(variant_target)))
    if len(sets) == 1:
        return False
    with connect() as conn:
        result = conn.execute(
            f"UPDATE jobs SET {', '.join(sets)} WHERE id = ?",
            (*params, job_id),
        )
        return int(result.rowcount or 0) == 1


def touch_processing_job(job_id: str) -> bool:
    """Per-job heartbeat (A3): bump ``updated_at`` only, and only while the row
    is PROCESSING, so a live worker with a broken progress channel does not
    present as staleness to the requeue/worker-lost sweeps."""
    with connect() as conn:
        result = conn.execute(
            "UPDATE jobs SET updated_at = ? WHERE id = ? AND status = 'PROCESSING'",
            (now_iso(), job_id),
        )
        return int(result.rowcount or 0) == 1


def _exclusive_goal_max_attempts(target: int) -> int:
    multiplier = _env_int(
        "EXCLUSIVE_GOAL_MAX_ATTEMPTS_MULTIPLIER",
        2,
        1,
        10,
    )
    return max(target, target * multiplier)


def _exclusive_goal_summary_from_conn(
    conn: sqlite3.Connection,
    request_key: str,
) -> dict[str, Any] | None:
    goal = conn.execute(
        "SELECT * FROM exclusive_job_goals WHERE request_key = ?",
        (request_key,),
    ).fetchone()
    if goal is None:
        return None
    counts = conn.execute(
        f"""
        SELECT
          COUNT(*) AS attempts,
          SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN status = 'PROCESSING' THEN 1 ELSE 0 END) AS processing,
          SUM(CASE WHEN status = 'QUEUED' THEN 1 ELSE 0 END) AS queued,
          SUM(CASE WHEN status = 'PAUSED' THEN 1 ELSE 0 END) AS paused
        FROM jobs
        WHERE pipeline = '{EXCLUSIVE_PIPELINE}' AND request_key = ?
        """,
        (request_key,),
    ).fetchone()
    completed = int(counts["completed"] or 0)
    target = int(goal["target_completed"])
    return {
        "requestKey": str(goal["request_key"]),
        "companyId": str(goal["company_id"]),
        "batchDayKey": str(goal["batch_day_key"]),
        "baseTitle": str(goal["base_title"]),
        "targetCompleted": target,
        "completed": completed,
        "remaining": max(0, target - completed),
        "failed": int(counts["failed"] or 0),
        "processing": int(counts["processing"] or 0),
        "queued": int(counts["queued"] or 0),
        "paused": int(counts["paused"] or 0),
        "attempts": int(counts["attempts"] or 0),
        "maxAttempts": int(goal["max_attempts"]),
        "failureRateLimit": float(goal["failure_rate_limit"]),
        "failureRateMinSamples": int(goal["failure_rate_min_samples"]),
        "status": str(goal["status"]),
        "circuitReason": goal["circuit_reason"],
    }


def get_exclusive_goal_summary(request_key: str | None) -> dict[str, Any] | None:
    clean_key = str(request_key or "").strip()
    if not clean_key:
        return None
    with connect() as conn:
        return _exclusive_goal_summary_from_conn(conn, clean_key)


def _set_exclusive_goal_status(
    conn: sqlite3.Connection,
    request_key: str,
    *,
    status: str,
    reason: str | None,
) -> None:
    updated_at = now_iso()
    conn.execute(
        """
        UPDATE exclusive_job_goals
        SET status = ?, circuit_reason = ?, updated_at = ?
        WHERE request_key = ?
        """,
        (status, reason, updated_at, request_key),
    )
    conn.execute(
        """
        UPDATE jobs
        SET goal_status = ?, goal_circuit_reason = ?
        WHERE request_key = ?
        """,
        (status, reason, request_key),
    )


def _exclusive_replacement_payload(
    failed_row: sqlite3.Row,
    goal: sqlite3.Row,
    *,
    ordinal: int,
    replacement_for_job_id: str,
) -> dict[str, Any]:
    """Create a fresh attempt without copying any authored or paid state.

    A3 forbids requeueing the failed row. A replacement therefore receives a
    new job identity and later a new script/variant allocation; the failed
    row's spend marker and artifacts remain untouched for audit.
    """
    company_id = str(goal["company_id"])
    target = int(goal["target_completed"])
    job_id = f"job_{uuid.uuid4().hex[:12]}"
    payload = dict(failed_row)
    payload.update(
        {
            "id": job_id,
            "source_video_id": f"exclusive_{company_id}_{ordinal}",
            "title": f"{str(goal['base_title'])} · replacement {ordinal} (target {target})",
            "status": "QUEUED",
            "phase": "Waiting for slot",
            "progress": 0,
            "created_at": now_iso(),
            "updated_at": now_iso(),
            "duration_label": "—",
            "poster_seed": f"exclusive:{company_id}:{job_id}",
            "source_ref": None,
            "preview_url": None,
            "original_path": None,
            "work_dir": None,
            "final_path": None,
            "contamination_manifest_path": None,
            "delivery_root_id": None,
            "remix_source_key": None,
            "source_identity_json": None,
            "error_message": None,
            "credits_refunded": 0,
            "editor_state_json": None,
            "fix_state_json": None,
            "resume_attempts": 0,
            "script_json": None,
            "contract_json": None,
            "provenance_json": None,
            "variant_index": ordinal,
            "generate_post_intent": 0,
            "goal_target": target,
            "goal_status": "active",
            "goal_circuit_reason": None,
            "replacement_for_job_id": replacement_for_job_id,
        }
    )
    return payload


def _reconcile_exclusive_goal(
    conn: sqlite3.Connection,
    request_key: str | None,
    *,
    replacement_for_job_id: str,
) -> dict[str, Any] | None:
    clean_key = str(request_key or "").strip()
    if not clean_key:
        return None
    goal = conn.execute(
        "SELECT * FROM exclusive_job_goals WHERE request_key = ?",
        (clean_key,),
    ).fetchone()
    if goal is None:
        # Pre-upgrade requests intentionally stay legacy. Automatically
        # adopting every historical request would enqueue replacements for
        # old failed batches during deploy.
        return None

    summary = _exclusive_goal_summary_from_conn(conn, clean_key)
    assert summary is not None
    target = int(summary["targetCompleted"])
    if int(summary["completed"]) >= target:
        if summary["status"] != "completed":
            _set_exclusive_goal_status(
                conn,
                clean_key,
                status="completed",
                reason=None,
            )
        return _exclusive_goal_summary_from_conn(conn, clean_key)
    if summary["status"] != "active":
        return summary

    attempts = int(summary["attempts"])
    max_attempts = int(summary["maxAttempts"])
    terminal = int(summary["completed"]) + int(summary["failed"])
    if (
        terminal >= int(summary["failureRateMinSamples"])
        and terminal > 0
        and int(summary["failed"]) / terminal >= float(summary["failureRateLimit"])
    ):
        failure_rate = int(summary["failed"]) / terminal
        _set_exclusive_goal_status(
            conn,
            clean_key,
            status="circuit_open",
            reason=(
                f"Failure-rate circuit opened at {failure_rate:.1%} "
                f"({int(summary['failed'])}/{terminal} terminal attempts)."
            ),
        )
        return _exclusive_goal_summary_from_conn(conn, clean_key)

    live_coverage = (
        int(summary["processing"])
        + int(summary["queued"])
        + int(summary["paused"])
    )
    needed = max(0, target - int(summary["completed"]) - live_coverage)
    if needed == 0:
        return summary

    if attempts >= max_attempts:
        _set_exclusive_goal_status(
            conn,
            clean_key,
            status="circuit_open",
            reason=f"Maximum attempt budget reached ({attempts}/{max_attempts}).",
        )
        return _exclusive_goal_summary_from_conn(conn, clean_key)
    capacity = max_attempts - attempts
    insert_count = min(needed, capacity)
    if insert_count <= 0:
        _set_exclusive_goal_status(
            conn,
            clean_key,
            status="circuit_open",
            reason=f"Maximum attempt budget reached ({attempts}/{max_attempts}).",
        )
        return _exclusive_goal_summary_from_conn(conn, clean_key)

    max_ordinal_row = conn.execute(
        "SELECT COALESCE(MAX(variant_index), 0) AS value FROM jobs WHERE request_key = ?",
        (clean_key,),
    ).fetchone()
    max_ordinal = int(max_ordinal_row["value"] or 0)
    failed_row = conn.execute(
        "SELECT * FROM jobs WHERE id = ?",
        (replacement_for_job_id,),
    ).fetchone()
    if failed_row is None:
        return summary
    for offset in range(1, insert_count + 1):
        payload = _exclusive_replacement_payload(
            failed_row,
            goal,
            ordinal=max_ordinal + offset,
            replacement_for_job_id=replacement_for_job_id,
        )
        conn.execute(JOB_INSERT_SQL, _job_insert_params(payload))

    if insert_count < needed:
        _set_exclusive_goal_status(
            conn,
            clean_key,
            status="circuit_open",
            reason=(
                f"Maximum attempt budget cannot cover the remaining target "
                f"({attempts + insert_count}/{max_attempts} attempts allocated)."
            ),
        )
    return _exclusive_goal_summary_from_conn(conn, clean_key)


def _fail_exclusive_job_in_conn(
    conn: sqlite3.Connection,
    job_id: str,
    *,
    phase: str,
    error: str,
    updated_before: str | None = None,
) -> bool:
    stale_clause = " AND updated_at < ?" if updated_before else ""
    params: tuple[Any, ...] = (
        (phase, error, now_iso(), job_id, updated_before)
        if updated_before
        else (phase, error, now_iso(), job_id)
    )
    result = conn.execute(
        f"""
        UPDATE jobs
        SET status = 'FAILED',
            phase = ?,
            error_message = ?,
            updated_at = ?
        WHERE id = ?
          AND status = 'PROCESSING'
          AND pipeline = '{EXCLUSIVE_PIPELINE}'
          {stale_clause}
        """,
        params,
    )
    applied = int(result.rowcount or 0) == 1
    if not applied:
        return False
    row = conn.execute(
        "SELECT request_key FROM jobs WHERE id = ?",
        (job_id,),
    ).fetchone()
    _reconcile_exclusive_goal(
        conn,
        row["request_key"] if row is not None else None,
        replacement_for_job_id=job_id,
    )
    return True


def fail_stale_exclusive_jobs(
    job_ids: list[str],
    *,
    updated_before: str,
    phase: str = EXCLUSIVE_WORKER_LOST_PHASE,
    error: str = EXCLUSIVE_WORKER_LOST_ERROR,
) -> int:
    """Atomically fail stale exclusive attempts and reconcile their goals.

    The stale cutoff is re-checked in the write transaction, so a heartbeat
    landing after the sweep snapshot wins. Multiple stale rows share one
    BEGIN IMMEDIATE transaction, preventing replacement-budget races.
    """
    clean_ids = list(dict.fromkeys(str(job_id or "").strip() for job_id in job_ids))
    clean_ids = [job_id for job_id in clean_ids if job_id]
    if not clean_ids:
        return 0
    failed = 0
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        for job_id in clean_ids:
            if _fail_exclusive_job_in_conn(
                conn,
                job_id,
                phase=phase,
                error=error,
                updated_before=updated_before,
            ):
                failed += 1
    return failed


def complete_exclusive_job(job_id: str, *, phase: str, final_path: str | None) -> bool:
    """Terminal-state-guarded completion for exclusive rows: only a PROCESSING
    job may complete, so a straggler cannot undo an operator stop/retry."""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        result = conn.execute(
            f"""
            UPDATE jobs
            SET status = 'COMPLETED',
                phase = ?,
                progress = 100,
                final_path = COALESCE(?, final_path),
                error_message = NULL,
                updated_at = ?
            WHERE id = ? AND status = 'PROCESSING' AND pipeline = '{EXCLUSIVE_PIPELINE}'
            """,
            (phase, final_path, now_iso(), job_id),
        )
        applied = int(result.rowcount or 0) == 1
        if applied:
            row = conn.execute(
                "SELECT request_key FROM jobs WHERE id = ?",
                (job_id,),
            ).fetchone()
            _reconcile_exclusive_goal(
                conn,
                row["request_key"] if row is not None else None,
                replacement_for_job_id=job_id,
            )
        return applied


def fail_exclusive_job(job_id: str, *, phase: str, error: str) -> bool:
    """Terminal-state-guarded failure for exclusive rows (PROCESSING only):
    COMPLETED/FAILED stay as-is and an operator PAUSE wins over the worker."""
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return _fail_exclusive_job_in_conn(
            conn,
            job_id,
            phase=phase,
            error=error,
        )


def requeue_processing_job_if_unchanged(
    job_id: str,
    *,
    expected_updated_at: str,
) -> bool:
    """Human restart CAS for a stale PROCESSING row.

    A completion/failure/heartbeat landing after the caller's snapshot must
    win over batch-action start; otherwise an unconditional update can
    resurrect a terminal paid attempt.
    """
    with connect() as conn:
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                error_message = NULL,
                resume_attempts = 0,
                updated_at = ?
            WHERE id = ?
              AND status = 'PROCESSING'
              AND updated_at = ?
            """,
            (now_iso(), job_id, expected_updated_at),
        )
        return int(result.rowcount or 0) == 1


def resume_paused_job_if_unchanged(
    job_id: str,
    *,
    expected_updated_at: str,
) -> bool:
    """Resume exactly the paused revision observed by the operator.

    Unlike retrying a failed attempt, resuming a pause preserves the existing
    row identity and lineage contract.  The timestamp predicate ensures that
    a concurrent state change wins instead of being overwritten.
    """
    with connect() as conn:
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                error_message = NULL,
                updated_at = ?
            WHERE id = ?
              AND status = 'PAUSED'
              AND updated_at = ?
            """,
            (now_iso(), job_id, expected_updated_at),
        )
        return int(result.rowcount or 0) == 1


def pause_job_if_active_snapshot(
    job_id: str,
    *,
    expected_status: str,
    expected_updated_at: str,
) -> bool:
    """Pause exactly the active job revision observed by the operator.

    Batch actions work from a previously-read row. A worker may claim, fail,
    or complete that row before the stop write arrives, so a generic
    ``update_job`` here can resurrect a terminal job as PAUSED — for a
    managed-goal original that laundering would let it replay alongside its
    replacement. The status and timestamp predicates make the operator
    snapshot the write authority.
    """
    normalized_status = str(expected_status or "").strip().upper()
    if normalized_status not in {"QUEUED", "PROCESSING"}:
        return False
    with connect() as conn:
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'PAUSED',
                phase = 'Paused by user',
                error_message = NULL,
                updated_at = ?
            WHERE id = ?
              AND status = ?
              AND updated_at = ?
            """,
            (
                now_iso(),
                job_id,
                normalized_status,
                str(expected_updated_at or ""),
            ),
        )
        return int(result.rowcount or 0) == 1


def delete_job(job_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))


def delete_job_if_batch_inactive(job_id: str) -> str:
    """Atomically delete a public job without breaking an active batch.

    The jobs UI may submit many child deletes concurrently. Checking the
    child's status in the API handler is insufficient because a completed
    child can still belong to a batch whose other variants are queued or
    processing. Keep the lineage check and delete in one write transaction so
    neither a worker claim nor another delete can race between them.

    Returns a stable outcome string for the HTTP layer to translate.
    """

    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT id, status, parent_job_id FROM jobs WHERE id = ?",
            (job_id,),
        ).fetchone()
        if row is None:
            return "not_found"
        if str(row["status"] or "") == "PROCESSING":
            return "processing"

        parent_job_id = str(row["parent_job_id"] or "").strip()
        if parent_job_id:
            active_lineage_row = conn.execute(
                """
                SELECT 1
                FROM jobs
                WHERE (id = ? OR parent_job_id = ?)
                  AND status IN ('QUEUED', 'PROCESSING')
                LIMIT 1
                """,
                (parent_job_id, parent_job_id),
            ).fetchone()
            if active_lineage_row is not None:
                return "batch_active"

        child_row = conn.execute(
            "SELECT 1 FROM jobs WHERE parent_job_id = ? LIMIT 1",
            (job_id,),
        ).fetchone()
        if child_row is not None:
            return "has_children"

        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
        return "deleted"


def update_user_credits(next_credits: int) -> None:
    with connect() as conn:
        conn.execute("UPDATE workspace_user SET credits = ?", (next_credits,))


def insert_transaction(item: dict[str, Any]) -> None:
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO transactions (id, kind, label, credits_delta, amount_label, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                item["id"],
                item["kind"],
                item["label"],
                item["credits_delta"],
                item["amount_label"],
                item["created_at"],
            ),
        )


def create_jobs_without_internal_billing(payloads: list[dict[str, Any]]) -> None:
    """Atomically claim auto-discovered sources and create internal jobs.

    Multiple variants from one selected source share a single source claim. A
    later request fails unless the Reel is both in the configured viral reuse
    set and beyond its cooldown. Any legacy client-supplied internal credit
    fields are normalized to zero before insertion; external provider billing
    and quota enforcement remain independent of this database path.
    """
    if not payloads:
        raise ValueError("At least one job payload is required.")
    claim_roots: dict[str, str] = {}
    for payload in payloads:
        source_key = str(payload.get("remix_source_key") or "").strip()
        if source_key and source_key not in claim_roots:
            claim_roots[source_key] = str(payload["id"])

    with connect() as conn:
        # Serialize source claims with job insertion so concurrent requests
        # cannot both consume the same Reel.
        conn.execute("BEGIN IMMEDIATE")
        catalog_rows = conn.execute(
            """
            SELECT *
            FROM remix_source_catalog
            ORDER BY MAX(plays, views) DESC, comments DESC, likes DESC, posted_at DESC
            """
        ).fetchall()
        last_used_at = _remix_source_last_used_at_by_key(conn)
        reusable_keys = _reusable_remix_source_keys(catalog_rows, last_used_at)
        duplicate_keys = [
            source_key
            for source_key in claim_roots
            if source_key in last_used_at and source_key not in reusable_keys
        ]
        if duplicate_keys:
            raise RemixSourceAlreadyClaimedError(duplicate_keys)

        claimed_at = now_iso()
        for source_key, root_job_id in claim_roots.items():
            conn.execute(
                """
                INSERT INTO remix_source_claims (source_key, root_job_id, claimed_at)
                VALUES (?, ?, ?)
                ON CONFLICT(source_key) DO UPDATE SET
                  root_job_id = excluded.root_job_id,
                  claimed_at = excluded.claimed_at
                """,
                (source_key, root_job_id, claimed_at),
            )

        for payload in payloads:
            internal_payload = {
                **payload,
                "credits_cost": 0,
                "credits_refunded": 0,
            }
            conn.execute(JOB_INSERT_SQL, _job_insert_params(internal_payload))


def create_exclusive_jobs(
    payloads: list[dict[str, Any]],
    *,
    company_id: str,
    request_key: str | None,
) -> tuple[list[dict[str, Any]], bool]:
    """Atomically create an exclusive successful-artifact goal and its initial
    N attempts (no credits are debited — exclusive production is server-owned).

    Idempotent per ``request_key`` (A10/Q6): replaying the same key returns the
    full attempt set without inserting. The rolling-24h per-company request
    limit (§4.6) counts requested success targets, not automatic replacement
    attempts, and is enforced inside the same immediate transaction so two
    concurrent creates cannot overshoot it. Returns ``(jobs, created)``.
    """
    if not payloads:
        raise ValueError("At least one exclusive job payload is required.")
    target = len(payloads)
    limit = exclusive_daily_request_limit()
    cutoff = (
        datetime.now(timezone.utc) - timedelta(hours=24)
    ).isoformat(timespec="seconds").replace("+00:00", "Z")
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if request_key:
            existing = conn.execute(
                "SELECT * FROM jobs WHERE request_key = ? ORDER BY rowid ASC",
                (request_key,),
            ).fetchall()
            if existing:
                for row in existing:
                    if str(row["company_id"] or "") != company_id:
                        raise ExclusiveRequestKeyConflictError(
                            "This request key was already used for a different company."
                        )
                goal = conn.execute(
                    "SELECT * FROM exclusive_job_goals WHERE request_key = ?",
                    (request_key,),
                ).fetchone()
                if goal is not None and int(goal["target_completed"]) != target:
                    raise ExclusiveRequestKeyConflictError(
                        "This request key was already used for a different success target."
                    )
                if goal is not None:
                    requested_day = str(payloads[0].get("batch_day_key") or "")
                    requested_title = str(
                        payloads[0].get("goal_title")
                        or f"{company_id} exclusive"
                    ).strip()
                    if (
                        str(goal["batch_day_key"]) != requested_day
                        or str(goal["base_title"]) != requested_title
                    ):
                        raise ExclusiveRequestKeyConflictError(
                            "This request key was already used for different batch metadata."
                        )
                return [row_to_job(row) for row in existing], False
            orphan_goal = conn.execute(
                "SELECT 1 FROM exclusive_job_goals WHERE request_key = ?",
                (request_key,),
            ).fetchone()
            if orphan_goal is not None:
                raise ExclusiveRequestKeyConflictError(
                    "This request key is already bound to an exclusive success goal."
                )
        managed_recent = conn.execute(
            """
            SELECT COALESCE(SUM(target_completed), 0) AS total
            FROM exclusive_job_goals
            WHERE company_id = ? AND created_at >= ?
            """,
            (company_id, cutoff),
        ).fetchone()
        legacy_recent = conn.execute(
            f"""
            SELECT COUNT(*) AS total
            FROM jobs AS candidate
            WHERE candidate.pipeline = '{EXCLUSIVE_PIPELINE}'
              AND candidate.company_id = ?
              AND candidate.created_at >= ?
              AND NOT EXISTS (
                SELECT 1
                FROM exclusive_job_goals AS goal
                WHERE goal.request_key = candidate.request_key
              )
            """,
            (company_id, cutoff),
        ).fetchone()
        recent_total = int(managed_recent["total"] or 0) + int(legacy_recent["total"] or 0)
        if recent_total + target > limit:
            raise ExclusiveDailyLimitError(
                f"Rolling 24h exclusive request limit for {company_id} is {limit}; "
                f"{recent_total} already requested."
            )
        if request_key:
            created_at = now_iso()
            max_attempts = _exclusive_goal_max_attempts(target)
            failure_rate_limit = _env_float(
                "EXCLUSIVE_GOAL_FAILURE_RATE_LIMIT",
                0.5,
                0.01,
                1.0,
            )
            failure_rate_min_samples = _env_int(
                "EXCLUSIVE_GOAL_FAILURE_RATE_MIN_SAMPLES",
                20,
                1,
                10_000,
            )
            base_title = str(
                payloads[0].get("goal_title")
                or f"{company_id} exclusive"
            ).strip()
            batch_day_key = str(payloads[0].get("batch_day_key") or "")
            conn.execute(
                """
                INSERT INTO exclusive_job_goals (
                  request_key, company_id, batch_day_key, base_title,
                  target_completed, max_attempts, failure_rate_limit,
                  failure_rate_min_samples, status, circuit_reason,
                  created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
                """,
                (
                    request_key,
                    company_id,
                    batch_day_key,
                    base_title,
                    target,
                    max_attempts,
                    failure_rate_limit,
                    failure_rate_min_samples,
                    created_at,
                    created_at,
                ),
            )
        for payload in payloads:
            if request_key:
                payload["goal_target"] = target
                payload["goal_status"] = "active"
            conn.execute(JOB_INSERT_SQL, _job_insert_params(payload))
        placeholders = ", ".join("?" for _ in payloads)
        rows = conn.execute(
            f"SELECT * FROM jobs WHERE id IN ({placeholders}) ORDER BY rowid ASC",
            [str(payload["id"]) for payload in payloads],
        ).fetchall()
    return [row_to_job(row) for row in rows], True


def refund_failed_job_credits(job_id: str, reason: str) -> bool:
    """Refund one legacy paid job attempt exactly once.

    New internal jobs always have zero cost. This compatibility path remains so
    an older charged job can still release money it held before internal
    billing was removed.
    """

    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        user = conn.execute("SELECT id, credits FROM workspace_user LIMIT 1").fetchone()
        if row is None or user is None or int(row["credits_refunded"] or 0) == 1:
            return False
        cost = max(0, int(row["credits_cost"] or 0))
        if cost == 0:
            return False
        # Historical human retries reused the job row, debited a fresh attempt,
        # and reset credits_refunded to zero. Bind a legacy refund receipt to
        # that latest debit; the first-attempt receipt remains unchanged.
        retry_prefix = f"txn_retry_{job_id}_"
        debit = conn.execute(
            """
            SELECT id
            FROM transactions
            WHERE kind = 'debit'
              AND (id = ? OR substr(id, 1, ?) = ?)
            ORDER BY rowid DESC
            LIMIT 1
            """,
            (f"txn_{job_id}", len(retry_prefix), retry_prefix),
        ).fetchone()
        debit_id = str(debit["id"]) if debit is not None else f"txn_{job_id}"
        refund_id = (
            f"txn_refund_{job_id}"
            if debit_id == f"txn_{job_id}"
            else f"txn_refund_{debit_id.removeprefix('txn_')}"
        )
        if conn.execute("SELECT 1 FROM transactions WHERE id = ?", (refund_id,)).fetchone():
            return False
        claimed = conn.execute(
            """
            UPDATE jobs
            SET credits_refunded = 1, updated_at = ?
            WHERE id = ? AND credits_refunded = 0
            """,
            (now_iso(), job_id),
        )
        if int(claimed.rowcount or 0) != 1:
            return False
        conn.execute(
            "UPDATE workspace_user SET credits = credits + ? WHERE id = ?",
            (cost, user["id"]),
        )
        conn.execute(
            """
            INSERT INTO transactions (id, kind, label, credits_delta, amount_label, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                refund_id,
                "topup",
                f"{reason}: {str(row['title'])[:48]}",
                cost,
                f"{cost} credits",
                now_label(),
            ),
        )
    return True
