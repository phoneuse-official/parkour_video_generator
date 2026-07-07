from __future__ import annotations

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any

from .config import CREDIT_PACKS, DB_PATH, DEFAULT_USER, RUNTIME_DIR


DB_LOCK = threading.RLock()


def _env_int(name: str, default: int, minimum: int = 0, maximum: int = 64) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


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
	              hard_ad_id TEXT
	            );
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
        ]:
            if name not in columns:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} {ddl}")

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

        txn = conn.execute("SELECT id FROM transactions LIMIT 1").fetchone()
        if not txn:
            conn.execute(
                """
                INSERT INTO transactions (id, kind, label, credits_delta, amount_label, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("txn_demo_topup", "topup", "Initial wallet load", DEFAULT_USER["credits"], "$29", now_label()),
            )


def row_to_user(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "tier": row["tier"],
        "credits": row["credits"],
        "provider": row["provider"],
        "billingStatus": row["billing_status"],
        "planName": row["plan_name"],
        "renewalLabel": row["renewal_label"],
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
        "creditsCost": row["credits_cost"],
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
    }


def get_user() -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM workspace_user LIMIT 1").fetchone()
        return row_to_user(row)


def list_transactions() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM transactions ORDER BY rowid DESC").fetchall()
        return [row_to_transaction(row) for row in rows]


def list_jobs() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM jobs ORDER BY rowid DESC").fetchall()
        return [row_to_job(row) for row in rows]


def get_job_row(job_id: str) -> sqlite3.Row | None:
    with connect() as conn:
        return conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()


def insert_job(payload: dict[str, Any]) -> None:
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO jobs (
              id, source_video_id, title, status, phase, progress, created_at, updated_at, duration_label,
              source_type, source_label, poster_seed, source_ref, preview_url, credits_cost,
              selected_character_ids, subtitle_template_id, subtitle_position, resolution, output_label,
	              original_path, work_dir, final_path, error_message, credits_refunded,
	              project_mode, video_style_id, script_input_mode, product_name, product_summary, product_url, target_audience, cta_text, editor_state_json,
	              hard_ad_id, parent_job_id, variant_index
	            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload["id"],
                payload["source_video_id"],
                payload["title"],
                payload["status"],
                payload["phase"],
                payload["progress"],
                payload["created_at"],
                payload["updated_at"],
                payload["duration_label"],
                payload["source_type"],
                payload["source_label"],
                payload["poster_seed"],
                payload.get("source_ref"),
                payload.get("preview_url"),
                payload["credits_cost"],
                payload["selected_character_ids"],
                payload["subtitle_template_id"],
                payload["subtitle_position"],
                payload["resolution"],
                payload["output_label"],
                payload.get("original_path"),
                payload.get("work_dir"),
                payload.get("final_path"),
                payload.get("error_message"),
                payload.get("credits_refunded", 0),
                payload.get("project_mode", "growth"),
                payload.get("video_style_id", "educational"),
                payload.get("script_input_mode", "topic"),
                payload.get("product_name"),
                payload.get("product_summary"),
                payload.get("product_url"),
                payload.get("target_audience"),
                payload.get("cta_text"),
                payload.get("editor_state_json"),
                payload.get("hard_ad_id"),
                payload.get("parent_job_id"),
                payload.get("variant_index"),
            ),
        )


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
	                final_path = ?, error_message = ?, credits_refunded = ?, project_mode = ?, video_style_id = ?,
	                script_input_mode = ?, product_name = ?, product_summary = ?, product_url = ?, target_audience = ?, cta_text = ?, editor_state_json = ?,
	                hard_ad_id = ?, parent_job_id = ?, variant_index = ?, fix_state_json = ?,
	                resume_attempts = ?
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
                job_id,
            ),
        )


def max_resume_attempts() -> int:
    """How many times a stuck PROCESSING job may be auto-requeued before it is
    dead-lettered to FAILED. Without this cap a render that keeps dying mid-flight
    (OOM kill, worker restart) is requeued → reclaimed → dies → forever, pinning
    every CPU with ffmpeg and starving healthy renders (incident 2026-07-07)."""
    return _env_int("CODEX_MAX_RESUME_ATTEMPTS", 3, 1, 20)


def requeue_processing_jobs(stale_after_minutes: int = 60) -> int:
    cutoff = (
        datetime.now(timezone.utc) - timedelta(minutes=max(1, stale_after_minutes))
    ).isoformat(timespec="seconds").replace("+00:00", "Z")
    cap = max_resume_attempts()
    dead_lettered: list[str] = []
    with connect() as conn:
        # Jobs that already spent their resume budget: stop the loop, mark FAILED.
        dead_lettered = [
            str(r["id"])
            for r in conn.execute(
                "SELECT id FROM jobs WHERE status = 'PROCESSING' AND updated_at < ? AND resume_attempts >= ?",
                (cutoff, cap),
            ).fetchall()
        ]
        if dead_lettered:
            conn.execute(
                """
                UPDATE jobs
                SET status = 'FAILED',
                    phase = 'Failed',
                    error_message = 'Dead-lettered after ' || resume_attempts
                        || ' resume attempts (render kept failing to finish)',
                    updated_at = ?
                WHERE status = 'PROCESSING' AND updated_at < ? AND resume_attempts >= ?
                """,
                (now_iso(), cutoff, cap),
            )
        # Everyone still under the cap: requeue and count the attempt.
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                resume_attempts = resume_attempts + 1,
                updated_at = ?,
                error_message = NULL
            WHERE status = 'PROCESSING'
              AND updated_at < ?
              AND resume_attempts < ?
            """,
            (now_iso(), cutoff, cap),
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
    elif lane == "master":
        predicate = "candidate.status = 'QUEUED' AND candidate.parent_job_id IS NULL"
        query = f"SELECT candidate.id FROM jobs candidate WHERE {predicate} ORDER BY candidate.rowid ASC LIMIT 1"
        query_params = ()
    else:
        predicate = "candidate.status = 'QUEUED'"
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


def delete_job(job_id: str) -> None:
    with connect() as conn:
        conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))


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


def estimate_credits_for_video(video: dict[str, Any]) -> int:
    duration_label = str(video.get("durationLabel") or "00:40")
    if duration_label == "Uploaded file":
        return 28
    parts = duration_label.split(":")
    try:
        seconds = int(parts[-1])
    except ValueError:
        seconds = 40
    return 28 if seconds >= 45 else 22


def refund_failed_job_credits(job_id: str, reason: str) -> None:
    row = get_job_row(job_id)
    user = get_user()
    if row is None or user is None:
        return
    if int(row["credits_refunded"] or 0) == 1:
        return
    update_user_credits(int(user["credits"]) + int(row["credits_cost"]))
    insert_transaction(
        {
            "id": f"txn_refund_{job_id}",
            "kind": "topup",
            "label": f"{reason}: {row['title'][:48]}",
            "credits_delta": int(row["credits_cost"]),
            "amount_label": f"{row['credits_cost']} credits",
            "created_at": now_label(),
        }
    )
    update_job(job_id, {"credits_refunded": 1})


def top_up_wallet(pack_id: str) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    pack = next((item for item in CREDIT_PACKS if item["id"] == pack_id), None)
    user = get_user()
    if pack is None or user is None:
        return None, []
    added = int(pack["credits"]) + int(pack["bonus_credits"])
    update_user_credits(int(user["credits"]) + added)
    insert_transaction(
        {
            "id": f"txn_topup_{pack_id}_{int(datetime.now().timestamp())}",
            "kind": "topup",
            "label": f"{pack['credits']} credits top-up",
            "credits_delta": added,
            "amount_label": pack["price_label"],
            "created_at": now_label(),
        }
    )
    return get_user(), list_transactions()
