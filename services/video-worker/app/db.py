from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

from .config import DB_PATH, DEFAULT_USER, RUNTIME_DIR


DB_LOCK = threading.RLock()


def now_iso() -> str:
    return datetime.now(UTC).replace(tzinfo=None).isoformat(timespec="seconds") + "Z"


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
              provider TEXT NOT NULL,
              billing_status TEXT NOT NULL,
              plan_name TEXT NOT NULL,
              renewal_label TEXT NOT NULL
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
              selected_character_ids TEXT NOT NULL,
              subtitle_template_id TEXT NOT NULL,
              subtitle_position TEXT NOT NULL DEFAULT 'bottom',
              resolution TEXT NOT NULL,
              output_label TEXT NOT NULL,
              original_path TEXT,
              work_dir TEXT,
              final_path TEXT,
              error_message TEXT,
              project_mode TEXT NOT NULL DEFAULT 'growth',
              video_style_id TEXT NOT NULL DEFAULT 'educational',
              script_input_mode TEXT NOT NULL DEFAULT 'topic',
              product_name TEXT,
              product_summary TEXT,
              product_url TEXT,
              target_audience TEXT,
              cta_text TEXT,
              editor_state_json TEXT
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
            ("parent_job_id", "TEXT"),
            ("variant_index", "INTEGER"),
            ("fix_state_json", "TEXT"),
        ]:
            if name not in columns:
                conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} {ddl}")

        user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(workspace_user)").fetchall()}
        row = conn.execute("SELECT id FROM workspace_user LIMIT 1").fetchone()
        if not row:
            columns = [
                "id",
                "name",
                "email",
                "tier",
                "provider",
                "billing_status",
                "plan_name",
                "renewal_label",
            ]
            values = [
                DEFAULT_USER["id"],
                DEFAULT_USER["name"],
                DEFAULT_USER["email"],
                DEFAULT_USER["tier"],
                DEFAULT_USER["provider"],
                DEFAULT_USER["billing_status"],
                DEFAULT_USER["plan_name"],
                DEFAULT_USER["renewal_label"],
            ]
            if "credits" in user_columns:
                columns.insert(4, "credits")
                values.insert(4, 0)
            conn.execute(
                f"""
                INSERT INTO workspace_user ({", ".join(columns)})
                VALUES ({", ".join("?" for _ in columns)})
                """,
                values,
            )
        else:
            conn.execute(
                """
                UPDATE workspace_user
                SET plan_name = ?, renewal_label = ?
                """,
                (DEFAULT_USER["plan_name"], DEFAULT_USER["renewal_label"]),
            )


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
        "planName": row["plan_name"],
        "renewalLabel": row["renewal_label"],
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
        "parentJobId": row["parent_job_id"] if "parent_job_id" in row.keys() else None,
        "variantIndex": row["variant_index"] if "variant_index" in row.keys() else None,
        "fixState": json.loads(row["fix_state_json"]) if ("fix_state_json" in row.keys() and row["fix_state_json"]) else None,
    }


def get_user() -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM workspace_user LIMIT 1").fetchone()
        return row_to_user(row)


def list_jobs() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM jobs ORDER BY rowid DESC").fetchall()
        return [row_to_job(row) for row in rows]


def get_job_row(job_id: str) -> sqlite3.Row | None:
    with connect() as conn:
        return conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()


def insert_job(payload: dict[str, Any]) -> None:
    with connect() as conn:
        available_columns = {row["name"] for row in conn.execute("PRAGMA table_info(jobs)").fetchall()}
        columns = [
            "id",
            "source_video_id",
            "title",
            "status",
            "phase",
            "progress",
            "created_at",
            "updated_at",
            "duration_label",
            "source_type",
            "source_label",
            "poster_seed",
            "source_ref",
            "preview_url",
            "selected_character_ids",
            "subtitle_template_id",
            "subtitle_position",
            "resolution",
            "output_label",
            "original_path",
            "work_dir",
            "final_path",
            "error_message",
            "project_mode",
            "video_style_id",
            "script_input_mode",
            "product_name",
            "product_summary",
            "product_url",
            "target_audience",
            "cta_text",
            "editor_state_json",
            "parent_job_id",
            "variant_index",
        ]
        values = [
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
            payload["selected_character_ids"],
            payload["subtitle_template_id"],
            payload["subtitle_position"],
            payload["resolution"],
            payload["output_label"],
            payload.get("original_path"),
            payload.get("work_dir"),
            payload.get("final_path"),
            payload.get("error_message"),
            payload.get("project_mode", "growth"),
            payload.get("video_style_id", "educational"),
            payload.get("script_input_mode", "topic"),
            payload.get("product_name"),
            payload.get("product_summary"),
            payload.get("product_url"),
            payload.get("target_audience"),
            payload.get("cta_text"),
            payload.get("editor_state_json"),
            payload.get("parent_job_id"),
            payload.get("variant_index"),
        ]
        if "credits_cost" in available_columns:
            columns.insert(14, "credits_cost")
            values.insert(14, 0)
        if "credits_refunded" in available_columns:
            columns.insert(24, "credits_refunded")
            values.insert(24, 0)
        conn.execute(
            f"""
            INSERT INTO jobs ({", ".join(columns)})
            VALUES ({", ".join("?" for _ in columns)})
            """,
            values,
        )


def update_job(job_id: str, patch: dict[str, Any]) -> None:
    with connect() as conn:
        current = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if current is None:
            return
        next_row = dict(current)
        next_row.update(patch)
        next_row["updated_at"] = now_iso()
        assignments = {
            "status": next_row["status"],
            "phase": next_row["phase"],
            "progress": next_row["progress"],
            "created_at": next_row["created_at"],
            "updated_at": next_row["updated_at"],
            "preview_url": next_row.get("preview_url"),
            "subtitle_template_id": next_row["subtitle_template_id"],
            "subtitle_position": next_row["subtitle_position"],
            "resolution": next_row["resolution"],
            "output_label": next_row["output_label"],
            "original_path": next_row.get("original_path"),
            "work_dir": next_row.get("work_dir"),
            "final_path": next_row.get("final_path"),
            "error_message": next_row.get("error_message"),
            "project_mode": next_row.get("project_mode", "growth"),
            "video_style_id": next_row.get("video_style_id", "educational"),
            "script_input_mode": next_row.get("script_input_mode", "topic"),
            "product_name": next_row.get("product_name"),
            "product_summary": next_row.get("product_summary"),
            "product_url": next_row.get("product_url"),
            "target_audience": next_row.get("target_audience"),
            "cta_text": next_row.get("cta_text"),
            "editor_state_json": next_row.get("editor_state_json"),
            "parent_job_id": next_row.get("parent_job_id"),
            "variant_index": next_row.get("variant_index"),
            "fix_state_json": next_row.get("fix_state_json"),
        }
        if "credits_refunded" in current.keys():
            assignments["credits_refunded"] = next_row.get("credits_refunded", 0)
        set_sql = ", ".join(f"{name} = ?" for name in assignments)
        conn.execute(
            f"UPDATE jobs SET {set_sql} WHERE id = ?",
            [*assignments.values(), job_id],
        )


def requeue_processing_jobs(stale_after_minutes: int = 60) -> int:
    cutoff = (
        (datetime.now(UTC) - timedelta(minutes=max(1, stale_after_minutes)))
        .replace(tzinfo=None)
        .isoformat(timespec="seconds")
        + "Z"
    )
    with connect() as conn:
        result = conn.execute(
            """
            UPDATE jobs
            SET status = 'QUEUED',
                phase = 'Waiting for slot',
                progress = 0,
                updated_at = ?,
                error_message = NULL
            WHERE status = 'PROCESSING'
              AND updated_at < ?
            """,
            (now_iso(), cutoff),
        )
        return int(result.rowcount or 0)


def claim_next_queued_job(lane: str = "any") -> str | None:
    if lane == "variant":
        predicate = "status = 'QUEUED' AND parent_job_id IS NOT NULL AND COALESCE(project_mode, 'growth') != 'ad'"
    elif lane == "soft_ad":
        predicate = "status = 'QUEUED' AND parent_job_id IS NOT NULL AND COALESCE(project_mode, 'growth') = 'ad'"
    elif lane == "master":
        predicate = "status = 'QUEUED' AND parent_job_id IS NULL"
    else:
        predicate = "status = 'QUEUED'"

    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            f"SELECT id FROM jobs WHERE {predicate} ORDER BY rowid ASC LIMIT 1"
        ).fetchone()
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
