from __future__ import annotations

import json
import sqlite3
from collections import Counter
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import quote


EXTRACTION_ISSUE_TYPES = (
    "background_leak",
    "subtitle_leak",
    "character_leak",
    "creator_identity_leak",
    "wrong_region",
    "overtrimmed",
    "undertrimmed",
    "missing_material",
)


def _parse_json(value: object, fallback: Any) -> Any:
    if not isinstance(value, str) or not value.strip():
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def _issue_type(issue: object) -> str:
    if isinstance(issue, str):
        value = issue.strip().lower()
        return "creator_identity_leak" if value == "creator_identity" else value
    if not isinstance(issue, dict):
        return ""
    for key in ("type", "code", "flag", "issue_type"):
        value = str(issue.get(key) or "").strip().lower()
        if value:
            return "creator_identity_leak" if value == "creator_identity" else value
    return ""


def _normalized_issues(value: object) -> list[dict[str, object]]:
    payload = value if isinstance(value, list) else _parse_json(value, [])
    if not isinstance(payload, list):
        return []
    normalized: list[dict[str, object]] = []
    for raw in payload:
        issue_type = _issue_type(raw)
        if not issue_type:
            continue
        issue = dict(raw) if isinstance(raw, dict) else {}
        issue["type"] = issue_type
        normalized.append(issue)
    return normalized


def _resolve_artifact_path(
    file_path: str,
    artifact_roots: Iterable[Path],
) -> Path | None:
    original = Path(file_path)
    if original.is_file():
        return original.resolve()
    normalized = original.as_posix()
    suffixes: list[str] = []
    if "/generated/" in normalized:
        suffixes.append(normalized.split("/generated/", 1)[1])
    if normalized.startswith("generated/"):
        suffixes.append(normalized[len("generated/") :])
    for root in artifact_roots:
        for suffix in suffixes:
            candidate = (root / suffix).resolve()
            if candidate.is_file():
                return candidate
    return None


def _read_rows(database_path: Path) -> list[dict[str, object]]:
    if not database_path.is_file():
        raise FileNotFoundError(f"Render artifact database does not exist: {database_path}")
    uri = f"file:{quote(str(database_path.resolve()))}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    try:
        table = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='render_artifacts'"
        ).fetchone()
        if table is None:
            raise ValueError(f"render_artifacts table missing from {database_path}")
        return [
            dict(row)
            for row in connection.execute(
                "SELECT * FROM render_artifacts ORDER BY updated_at DESC, id DESC"
            ).fetchall()
        ]
    finally:
        connection.close()


def _read_worker_jobs(database_path: Path | None) -> dict[str, dict[str, object]]:
    if database_path is None:
        return {}
    if not database_path.is_file():
        raise FileNotFoundError(f"Video worker database does not exist: {database_path}")
    uri = f"file:{quote(str(database_path.resolve()))}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    try:
        table = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='jobs'"
        ).fetchone()
        if table is None:
            raise ValueError(f"jobs table missing from {database_path}")
        return {
            str(row["id"]): dict(row)
            for row in connection.execute(
                """
                SELECT
                  id, status, parent_job_id, work_dir, original_path, final_path,
                  error_message, created_at, updated_at
                FROM jobs
                """
            ).fetchall()
        }
    finally:
        connection.close()


def _latest_precise_report(work_dir: object) -> Path | None:
    path = Path(str(work_dir or "")).expanduser()
    if not path.is_dir():
        return None
    reports = sorted(
        path.glob("**/*_v1_precise_report.json"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )
    return reports[0].resolve() if reports else None


def _round_robin_select(
    buckets: list[tuple[str, list[dict[str, object]]]],
    *,
    limit: int,
    selected_ids: set[str],
    selected_case_keys: set[str],
) -> list[dict[str, object]]:
    selected: list[dict[str, object]] = []
    offsets = [0 for _ in buckets]
    while len(selected) < limit:
        changed = False
        for bucket_index, (selection_reason, rows) in enumerate(buckets):
            while offsets[bucket_index] < len(rows):
                row = rows[offsets[bucket_index]]
                offsets[bucket_index] += 1
                artifact_id = str(row["id"])
                case_key = str(row["caseKey"])
                if artifact_id in selected_ids or case_key in selected_case_keys:
                    continue
                selected_ids.add(artifact_id)
                selected_case_keys.add(case_key)
                selected.append({**row, "selectionReason": selection_reason})
                changed = True
                break
            if len(selected) >= limit:
                break
        if not changed:
            break
    return selected


def build_broll_regression_manifest(
    database_path: str | Path,
    *,
    target_count: int = 30,
    artifact_roots: Iterable[str | Path] = (),
    worker_database_path: str | Path | None = None,
    require_replay_ready: bool = False,
    require_source_replay_ready: bool = False,
    preferred_pipeline: str = "remix",
) -> dict[str, object]:
    target_count = max(1, min(200, int(target_count)))
    database = Path(database_path).expanduser()
    roots = [Path(root).expanduser() for root in artifact_roots]
    worker_database = (
        Path(worker_database_path).expanduser() if worker_database_path else None
    )
    rows = _read_rows(database)
    worker_jobs = _read_worker_jobs(worker_database)
    candidates: list[dict[str, object]] = []
    observed_issue_counts: Counter[str] = Counter()
    exact_issue_counts: Counter[str] = Counter()
    needs_attention_count = 0
    gate_issue_artifact_count = 0

    for row in rows:
        metadata = _parse_json(row.get("metadata_json"), {})
        if not isinstance(metadata, dict):
            metadata = {}
        issues = _normalized_issues(row.get("gate_issues_json"))
        issues.extend(_normalized_issues(metadata.get("extractionGateIssues")))
        issues = list(
            {
                (
                    str(issue.get("type") or ""),
                    str(issue.get("startSec", issue.get("start", ""))),
                    str(issue.get("endSec", issue.get("end", ""))),
                    str(issue.get("evidence") or issue.get("description") or ""),
                ): issue
                for issue in issues
            }.values()
        )
        issue_types = list(dict.fromkeys(str(issue["type"]) for issue in issues))
        for issue_type in issue_types:
            observed_issue_counts[issue_type] += 1
            if issue_type in EXTRACTION_ISSUE_TYPES:
                exact_issue_counts[issue_type] += 1
        if issues:
            gate_issue_artifact_count += 1
        needs_attention = (
            str(row.get("availability") or "available") == "missing"
            or str(row.get("qa_status") or "") == "superseded"
        )
        if needs_attention:
            needs_attention_count += 1
        if not issues and not needs_attention:
            continue
        file_path = str(row.get("file_path") or "")
        resolved_path = _resolve_artifact_path(file_path, roots)
        replay_ready = resolved_path is not None
        worker_job_id = str(metadata.get("workerJobId") or "")
        worker_root_job_id = str(metadata.get("workerRootJobId") or "")
        worker_job = worker_jobs.get(worker_job_id) or worker_jobs.get(
            worker_root_job_id
        )
        worker_work_dir = str((worker_job or {}).get("work_dir") or "")
        worker_original_path = str((worker_job or {}).get("original_path") or "")
        worker_final_path = str(
            (worker_job or {}).get("final_path")
            or metadata.get("workerFinalPath")
            or ""
        )
        source_replay_ready = bool(
            worker_original_path and Path(worker_original_path).is_file()
        )
        precise_report = _latest_precise_report(worker_work_dir)
        if require_replay_ready and not replay_ready:
            continue
        if require_source_replay_ready and not source_replay_ready:
            continue
        candidates.append(
            {
                "id": str(row.get("id") or ""),
                "variantId": str(row.get("variant_id") or ""),
                "pipeline": str(row.get("pipeline") or ""),
                "qaStatus": str(row.get("qa_status") or ""),
                "availability": str(row.get("availability") or "available"),
                "updatedAt": str(row.get("updated_at") or ""),
                "originalFilePath": file_path,
                "resolvedFilePath": str(resolved_path) if resolved_path else None,
                "replayReadyOnCurrentHost": replay_ready,
                "gateReportPath": row.get("gate_report_path"),
                "issueTypes": issue_types,
                "issues": issues,
                "needsAttention": needs_attention,
                "workerJobId": worker_job_id or None,
                "workerRootJobId": worker_root_job_id or None,
                "workerJobFound": worker_job is not None,
                "workerStatus": (worker_job or {}).get("status"),
                "workerWorkDir": worker_work_dir or None,
                "workerOriginalPath": worker_original_path or None,
                "workerFinalPath": worker_final_path or None,
                "sourceReplayReadyOnCurrentHost": source_replay_ready,
                "preciseReportPath": str(precise_report) if precise_report else None,
                "groupId": str(row.get("group_id") or ""),
                "sourceId": str(row.get("source_id") or ""),
            }
        )
        candidate = candidates[-1]
        if candidate["pipeline"] == "remix":
            case_identity = (
                candidate["workerRootJobId"]
                or candidate["workerJobId"]
                or candidate["groupId"]
                or candidate["sourceId"]
                or candidate["variantId"]
                or candidate["id"]
            )
        else:
            case_identity = (
                candidate["variantId"]
                or candidate["sourceId"]
                or candidate["id"]
            )
        candidate["caseKey"] = f"{candidate['pipeline']}:{case_identity}"

    def ordered(items: Iterable[dict[str, object]]) -> list[dict[str, object]]:
        result = sorted(
            items,
            key=lambda item: (str(item["updatedAt"]), str(item["id"])),
            reverse=True,
        )
        result.sort(key=lambda item: str(item["pipeline"]) != preferred_pipeline)
        result.sort(key=lambda item: not bool(item["replayReadyOnCurrentHost"]))
        return result

    selected_ids: set[str] = set()
    selected_case_keys: set[str] = set()
    selected: list[dict[str, object]] = []

    exact_buckets = [
        (
            f"extraction_issue:{issue_type}",
            ordered(
                candidate
                for candidate in candidates
                if issue_type in candidate["issueTypes"]
            ),
        )
        for issue_type in EXTRACTION_ISSUE_TYPES
    ]
    selected.extend(
        _round_robin_select(
            exact_buckets,
            limit=target_count - len(selected),
            selected_ids=selected_ids,
            selected_case_keys=selected_case_keys,
        )
    )

    if len(selected) < target_count:
        preferred_attention = ordered(
            candidate
            for candidate in candidates
            if candidate["pipeline"] == preferred_pipeline
            and candidate["needsAttention"]
        )
        selected.extend(
            _round_robin_select(
                [("needs_attention:preferred_pipeline", preferred_attention)],
                limit=target_count - len(selected),
                selected_ids=selected_ids,
                selected_case_keys=selected_case_keys,
            )
        )

    if len(selected) < target_count:
        generic_types = [
            issue_type
            for issue_type, _count in observed_issue_counts.most_common()
            if issue_type not in EXTRACTION_ISSUE_TYPES
        ]
        generic_buckets = [
            (
                f"historical_gate_issue:{issue_type}",
                ordered(
                    candidate
                    for candidate in candidates
                    if issue_type in candidate["issueTypes"]
                ),
            )
            for issue_type in generic_types
        ]
        selected.extend(
            _round_robin_select(
                generic_buckets,
                limit=target_count - len(selected),
                selected_ids=selected_ids,
                selected_case_keys=selected_case_keys,
            )
        )

    if len(selected) < target_count:
        selected.extend(
            _round_robin_select(
                [
                    (
                        "needs_attention:any_pipeline",
                        ordered(
                            candidate
                            for candidate in candidates
                            if candidate["needsAttention"]
                        ),
                    )
                ],
                limit=target_count - len(selected),
                selected_ids=selected_ids,
                selected_case_keys=selected_case_keys,
            )
        )

    selected_playable = sum(
        bool(candidate["replayReadyOnCurrentHost"]) for candidate in selected
    )
    selected_source_replay_ready = sum(
        bool(candidate["sourceReplayReadyOnCurrentHost"]) for candidate in selected
    )
    selected_worker_jobs = sum(
        bool(candidate["workerJobFound"]) for candidate in selected
    )
    return {
        "version": 1,
        "source": {
            "databasePath": str(database.resolve()),
            "readOnly": True,
            "artifactRoots": [str(root.resolve()) for root in roots],
            "workerDatabasePath": (
                str(worker_database.resolve()) if worker_database else None
            ),
        },
        "selectionPolicy": {
            "targetCount": target_count,
            "preferredPipeline": preferred_pipeline,
            "requireReplayReady": require_replay_ready,
            "requireSourceReplayReady": require_source_replay_ready,
            "priority": [
                "exact extraction issue flags, balanced by type",
                f"{preferred_pipeline} needs-attention artifacts",
                "historical gate issue types, balanced by type",
                "remaining needs-attention artifacts",
            ],
        },
        "summary": {
            "totalArtifacts": len(rows),
            "needsAttentionArtifacts": needs_attention_count,
            "gateIssueArtifacts": gate_issue_artifact_count,
            "exactExtractionIssueCounts": {
                issue_type: exact_issue_counts.get(issue_type, 0)
                for issue_type in EXTRACTION_ISSUE_TYPES
            },
            "observedIssueCounts": dict(observed_issue_counts.most_common()),
            "candidateArtifacts": len(candidates),
            "selectedArtifacts": len(selected),
            "selectedReplayReadyOnCurrentHost": selected_playable,
            "selectedSourceReplayReadyOnCurrentHost": selected_source_replay_ready,
            "selectedWorkerJobsFound": selected_worker_jobs,
            "replayShortfall": max(0, target_count - selected_playable),
            "sourceReplayShortfall": max(
                0, target_count - selected_source_replay_ready
            ),
        },
        "artifacts": selected,
    }


__all__ = [
    "EXTRACTION_ISSUE_TYPES",
    "build_broll_regression_manifest",
]
