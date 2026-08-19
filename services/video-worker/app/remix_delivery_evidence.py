from __future__ import annotations

import json
import os
import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from .remix_lineage_contract import row_value


_SHA256_PATTERN = re.compile(r"^[a-f0-9]{64}$")
_PENDING_QA_STATES = frozenset(
    {"generated", "gate_running", "unscored", "manual_review"}
)
_REJECTED_QA_STATES = frozenset({"repair", "fail", "superseded"})
_REQUIRED_ARTIFACT_COLUMNS = frozenset(
    {
        "id",
        "variant_id",
        "pipeline",
        "role",
        "batch_id",
        "group_id",
        "delivery_root_id",
        "file_path",
        "size_bytes",
        "qa_status",
        "gate_score",
        "ready_to_post",
        "availability",
        "superseded_by",
        "metadata_json",
    }
)
_REQUIRED_ALIAS_COLUMNS = frozenset(
    {"alias_id", "artifact_id", "group_id"}
)


@dataclass(frozen=True)
class RemixDeliveryVerdict:
    """Read-only delivery evidence for one terminal Remix child.

    ``pending`` is deliberately distinct from ``rejected``. A missing alias or
    an unfinished registry QA pass is normal asynchronous convergence after a
    worker marks a job COMPLETED; neither state authorizes a paid replacement.
    """

    state: str
    reason: str
    artifact_id: str | None = None

    @property
    def deliverable(self) -> bool:
        return self.state == "deliverable"


def render_artifact_database_path() -> Path:
    explicit = str(os.getenv("RENDER_ARTIFACT_DB_PATH", "") or "").strip()
    if explicit:
        return Path(explicit).expanduser()
    generated = str(os.getenv("GENERATED_DIR", "") or "").strip()
    if not generated:
        generated = str(Path.home() / "Movies" / "InterviewPeterTool")
    return Path(generated).expanduser() / "history" / "render-artifacts.sqlite"


def remix_artifact_authority_root() -> Path:
    explicit = str(os.getenv("REMIX_ARTIFACT_DIR", "") or "").strip()
    if explicit:
        return Path(explicit).expanduser()
    return render_artifact_database_path().parent / "remix-artifacts"


def _pending(reason: str) -> RemixDeliveryVerdict:
    return RemixDeliveryVerdict(state="pending", reason=reason)


def _rejected(reason: str, artifact_id: str | None = None) -> RemixDeliveryVerdict:
    return RemixDeliveryVerdict(
        state="rejected", reason=reason, artifact_id=artifact_id
    )


def _deliverable(artifact_id: str) -> RemixDeliveryVerdict:
    return RemixDeliveryVerdict(
        state="deliverable", reason="authoritative_artifact_ready", artifact_id=artifact_id
    )


def _registry_connection(database_path: Path) -> sqlite3.Connection:
    # mode=ro is a hard promise: manifest inspection must never create, migrate,
    # checkpoint, or otherwise mutate the Node-owned registry.
    uri = f"{database_path.resolve().as_uri()}?mode=ro"
    connection = sqlite3.connect(uri, uri=True, timeout=2.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only = ON")
    connection.execute("PRAGMA busy_timeout = 2000")
    return connection


def _table_columns(connection: sqlite3.Connection, table: str) -> set[str]:
    return {
        str(row["name"])
        for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
    }


def _expected_characters(row: Any) -> tuple[str, ...] | None:
    raw = row_value(row, "selected_character_ids", "[]")
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return None
    if not isinstance(parsed, list):
        return None
    values = tuple(sorted(str(value).strip() for value in parsed if str(value).strip()))
    return values if len(values) == 2 and len(set(values)) == 2 else None


def _metadata_dict(raw: object) -> dict[str, Any] | None:
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return None
    return parsed if isinstance(parsed, dict) else None


def _path_is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _artifact_verdict(
    *,
    master: Any,
    child: Any,
    row: sqlite3.Row,
    authority_root: Path,
) -> RemixDeliveryVerdict:
    artifact_id = str(row["id"] or "").strip()
    expected_group = f"remix:{str(row_value(master, 'id', '') or '').strip()}"
    expected_delivery_root = str(
        row_value(child, "delivery_root_id", "") or ""
    ).strip()
    expected_characters = _expected_characters(child)
    expected_peter = next(
        (
            character
            for character in expected_characters or ()
            if character.startswith("peter_")
        ),
        None,
    )
    expected_hard_ad = str(row_value(child, "hard_ad_id", "") or "").strip()
    expected_child_id = str(row_value(child, "id", "") or "").strip()
    expected_master_id = str(row_value(master, "id", "") or "").strip()
    try:
        expected_variant_index = int(row_value(child, "variant_index", 0) or 0)
    except (TypeError, ValueError):
        expected_variant_index = 0

    if str(row["pipeline"] or "").strip() != "remix":
        return _rejected("artifact_pipeline_mismatch", artifact_id)
    if str(row["role"] or "").strip() not in {"variant", "repair"}:
        return _rejected("artifact_role_mismatch", artifact_id)
    if str(row["variant_id"] or "").strip() != expected_child_id:
        return _rejected("artifact_variant_identity_mismatch", artifact_id)
    if str(row["alias_group_id"] or "").strip() != expected_group:
        return _rejected("artifact_alias_group_mismatch", artifact_id)
    if str(row["group_id"] or "").strip() != expected_group:
        return _rejected("artifact_group_mismatch", artifact_id)
    if str(row["batch_id"] or "").strip() != str(
        row_value(master, "id", "") or ""
    ).strip():
        return _rejected("artifact_batch_mismatch", artifact_id)
    if str(row["delivery_root_id"] or "").strip() != expected_delivery_root:
        return _rejected("artifact_delivery_root_mismatch", artifact_id)
    if str(row["superseded_by"] or "").strip():
        return _rejected("artifact_superseded", artifact_id)
    if str(row["availability"] or "").strip() != "available":
        return _rejected("artifact_availability_missing", artifact_id)

    metadata = _metadata_dict(row["metadata_json"])
    if metadata is None:
        return _rejected("artifact_metadata_invalid", artifact_id)
    digest = str(metadata.get("contentSha256") or "").strip()
    if not _SHA256_PATTERN.fullmatch(digest):
        return _rejected("artifact_content_digest_missing", artifact_id)
    if artifact_id != f"remix-version:{digest}":
        return _rejected("artifact_content_identity_mismatch", artifact_id)
    if str(metadata.get("workerJobId") or "").strip() != expected_child_id:
        return _rejected("artifact_worker_job_mismatch", artifact_id)
    if str(metadata.get("workerRootJobId") or "").strip() != expected_master_id:
        return _rejected("artifact_worker_root_mismatch", artifact_id)
    if str(metadata.get("workerParentJobId") or "").strip() != expected_master_id:
        return _rejected("artifact_worker_parent_mismatch", artifact_id)
    try:
        artifact_variant_index = int(metadata.get("workerVariantIndex") or 0)
    except (TypeError, ValueError):
        artifact_variant_index = 0
    if expected_variant_index <= 0 or artifact_variant_index != expected_variant_index:
        return _rejected("artifact_worker_variant_index_mismatch", artifact_id)
    metadata_characters = metadata.get("workerSelectedCharacterIds")
    if not isinstance(metadata_characters, list) or tuple(
        sorted(str(value).strip() for value in metadata_characters if str(value).strip())
    ) != expected_characters:
        return _rejected("artifact_character_contract_mismatch", artifact_id)
    if str(metadata.get("workerPeterAssetId") or "").strip() != expected_peter:
        return _rejected("artifact_peter_contract_mismatch", artifact_id)
    has_hard_ad = metadata.get("workerHasHardAd") is True
    artifact_hard_ad = str(metadata.get("workerHardAdId") or "").strip()
    if expected_hard_ad:
        if not has_hard_ad or artifact_hard_ad != expected_hard_ad:
            return _rejected("artifact_hard_ad_contract_mismatch", artifact_id)
    elif has_hard_ad or artifact_hard_ad:
        return _rejected("artifact_unexpected_hard_ad", artifact_id)
    # If extraction evidence is present, false is a hard contradiction. Older
    # artifacts may not carry the additive field; authoritative publish QA
    # remains the compatibility floor for those rows.
    if metadata.get("extractionReleaseReady") is False:
        return _rejected("artifact_extraction_qa_failed", artifact_id)

    raw_file_path = str(row["file_path"] or "").strip()
    if not raw_file_path:
        return _rejected("artifact_file_path_missing", artifact_id)
    file_path = Path(raw_file_path).expanduser()
    try:
        authority = authority_root.resolve(strict=True)
    except (FileNotFoundError, NotADirectoryError):
        return _pending("artifact_authority_mount_pending")
    except OSError:
        return _pending("artifact_authority_mount_unavailable")
    try:
        if file_path.is_symlink():
            return _rejected("artifact_file_symlinked", artifact_id)
        resolved_file = file_path.resolve(strict=True)
        stat = resolved_file.stat()
    except (FileNotFoundError, NotADirectoryError):
        return _rejected("artifact_file_missing", artifact_id)
    except OSError:
        return _pending("artifact_file_unavailable")
    if not _path_is_within(resolved_file, authority):
        return _rejected("artifact_file_outside_authority", artifact_id)
    try:
        expected_size = int(row["size_bytes"] or 0)
    except (TypeError, ValueError):
        expected_size = 0
    if not resolved_file.is_file() or stat.st_size <= 0 or stat.st_size != expected_size:
        return _rejected("artifact_file_size_mismatch", artifact_id)
    if resolved_file.name != f"{digest}.mp4":
        return _rejected("artifact_file_digest_name_mismatch", artifact_id)

    qa_status = str(row["qa_status"] or "").strip().casefold()
    if qa_status in _PENDING_QA_STATES:
        return RemixDeliveryVerdict(
            state="pending", reason=f"artifact_qa_{qa_status}", artifact_id=artifact_id
        )
    if qa_status in _REJECTED_QA_STATES or qa_status != "pass":
        return _rejected(f"artifact_qa_{qa_status or 'invalid'}", artifact_id)
    try:
        gate_score = int(row["gate_score"])
    except (TypeError, ValueError):
        gate_score = -1
    if gate_score < 85:
        return _rejected("artifact_gate_score_below_85", artifact_id)
    if int(row["ready_to_post"] or 0) != 1:
        return RemixDeliveryVerdict(
            state="pending", reason="artifact_publish_authority_pending", artifact_id=artifact_id
        )
    return _deliverable(artifact_id)


def remix_delivery_verdicts(
    master: Any,
    completed_children: Iterable[Any],
    *,
    database_path: Path | None = None,
    authority_root: Path | None = None,
) -> dict[str, RemixDeliveryVerdict]:
    """Resolve immutable artifact aliases without mutating either database.

    Registry absence and transient SQLite/mount errors are returned as
    ``pending``. This keeps daily telemetry fail-closed for delivery while the
    status-based replacement allocator remains completely independent.
    """

    children = list(completed_children)
    job_ids = [str(row_value(child, "id", "") or "").strip() for child in children]
    job_ids = [job_id for job_id in job_ids if job_id]
    if not job_ids:
        return {}
    pending = {job_id: _pending("artifact_sync_pending") for job_id in job_ids}
    artifact_db = database_path or render_artifact_database_path()
    if not artifact_db.is_file():
        return pending

    try:
        with _registry_connection(artifact_db) as connection:
            artifact_columns = _table_columns(connection, "render_artifacts")
            alias_columns = _table_columns(connection, "render_artifact_id_aliases")
            if not _REQUIRED_ARTIFACT_COLUMNS.issubset(artifact_columns) or not (
                _REQUIRED_ALIAS_COLUMNS.issubset(alias_columns)
            ):
                return {
                    job_id: _pending("artifact_registry_schema_pending")
                    for job_id in job_ids
                }
            rows_by_alias: dict[str, sqlite3.Row] = {}
            aliases = [f"remix:{job_id}" for job_id in job_ids]
            for offset in range(0, len(aliases), 400):
                batch = aliases[offset : offset + 400]
                placeholders = ",".join("?" for _ in batch)
                rows = connection.execute(
                    f"""
                    SELECT aliases.alias_id,
                           aliases.group_id AS alias_group_id,
                           artifacts.*
                    FROM render_artifact_id_aliases AS aliases
                    LEFT JOIN render_artifacts AS artifacts
                      ON artifacts.id = aliases.artifact_id
                    WHERE aliases.alias_id IN ({placeholders})
                    """,
                    tuple(batch),
                ).fetchall()
                rows_by_alias.update(
                    {str(row["alias_id"]): row for row in rows if row["id"] is not None}
                )
    except (OSError, sqlite3.Error):
        return {
            job_id: _pending("artifact_registry_unavailable") for job_id in job_ids
        }

    resolved: dict[str, RemixDeliveryVerdict] = {}
    root = authority_root or remix_artifact_authority_root()
    children_by_id = {
        str(row_value(child, "id", "") or "").strip(): child for child in children
    }
    for job_id in job_ids:
        row = rows_by_alias.get(f"remix:{job_id}")
        if row is None:
            resolved[job_id] = _pending("artifact_sync_pending")
            continue
        resolved[job_id] = _artifact_verdict(
            master=master,
            child=children_by_id[job_id],
            row=row,
            authority_root=root,
        )
    return resolved


__all__ = [
    "RemixDeliveryVerdict",
    "remix_artifact_authority_root",
    "remix_delivery_verdicts",
    "render_artifact_database_path",
]
