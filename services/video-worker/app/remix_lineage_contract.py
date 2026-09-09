from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date
from typing import Any


DAILY_REMIX_NAMESPACE = "daily-remix:"
DAILY_PETER_BY_COMPANY = {
    "interviewcoder": "peter_interviewcoder",
    "cluely": "peter_cluely",
}
DAILY_STEWIE_IDS = frozenset({"stewie_clean", "stewie_nano"})
_DAILY_KEY_RE = re.compile(
    r"^daily-remix:(\d{4}-\d{2}-\d{2}):(interviewcoder|cluely):([1-9]\d*)"
    r"(?::replacement:([1-9]\d*))?$"
)


class DailyRemixContractError(ValueError):
    pass


@dataclass(frozen=True)
class DailyRemixIdentity:
    request_key: str
    obligation_key: str
    day: str
    company_id: str
    slot: int
    attempt: int


@dataclass(frozen=True)
class DailyRemixContract:
    company_id: str
    batch_day_key: str
    peter_id: str
    hard_ad_id: str
    delivery_root_id: str


def row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        if key in row.keys():
            value = row[key]
            return default if value is None else value
    except Exception:
        pass
    if isinstance(row, dict):
        value = row.get(key, default)
        return default if value is None else value
    return default


def normalized_pipeline(row: Any) -> str:
    return str(row_value(row, "pipeline", "remix") or "remix").strip().casefold()


def parse_daily_remix_request_key(value: object) -> DailyRemixIdentity | None:
    request_key = str(value or "").strip()
    match = _DAILY_KEY_RE.fullmatch(request_key)
    if match is None:
        return None
    day, company_id, raw_slot, raw_attempt = match.groups()
    try:
        date.fromisoformat(day)
    except ValueError:
        return None
    obligation_key = f"{DAILY_REMIX_NAMESPACE}{day}:{company_id}:{int(raw_slot)}"
    return DailyRemixIdentity(
        request_key=request_key,
        obligation_key=obligation_key,
        day=day,
        company_id=company_id,
        slot=int(raw_slot),
        attempt=int(raw_attempt or 0),
    )


def row_is_daily_remix_namespace_owned(row: Any) -> bool:
    """Ownership is fail-closed even when a daily contract is malformed."""

    return bool(
        normalized_pipeline(row) == "remix"
        and not str(row_value(row, "parent_job_id", "") or "").strip()
        and str(row_value(row, "request_key", "") or "").strip().startswith(
            DAILY_REMIX_NAMESPACE
        )
    )


def _character_ids(row: Any) -> list[str]:
    raw = row_value(row, "selected_character_ids", "[]")
    try:
        parsed = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        parsed = None
    if not isinstance(parsed, list):
        raise DailyRemixContractError("characters_invalid")
    values = [str(value).strip() for value in parsed if str(value).strip()]
    if len(values) != 2 or len(set(values)) != 2:
        raise DailyRemixContractError("characters_invalid")
    return values


def _character_pair(row: Any) -> tuple[str, str]:
    values = _character_ids(row)
    stewie = [value for value in values if value in DAILY_STEWIE_IDS]
    peter = [value for value in values if value in DAILY_PETER_BY_COMPANY.values()]
    if len(stewie) != 1 or len(peter) != 1:
        raise DailyRemixContractError("characters_invalid")
    return stewie[0], peter[0]


def daily_remix_master_contract(master: Any) -> DailyRemixContract:
    if not row_is_daily_remix_namespace_owned(master):
        raise DailyRemixContractError("master_not_daily_owned")
    identity = parse_daily_remix_request_key(row_value(master, "request_key", ""))
    if identity is None:
        raise DailyRemixContractError("request_key_invalid")
    company_id = str(row_value(master, "company_id", "") or "").strip().casefold()
    if company_id != identity.company_id:
        raise DailyRemixContractError("master_company_mismatch")
    batch_day_key = str(row_value(master, "batch_day_key", "") or "").strip()
    if batch_day_key != identity.day:
        raise DailyRemixContractError("master_day_mismatch")
    if str(row_value(master, "project_mode", "growth") or "growth").strip().casefold() != "growth":
        raise DailyRemixContractError("master_project_mode_mismatch")
    try:
        target = int(row_value(master, "batch_variant_target", 0) or 0)
    except (TypeError, ValueError):
        target = 0
    if target <= 0:
        raise DailyRemixContractError("master_target_invalid")
    _, peter_id = _character_pair(master)
    if peter_id != DAILY_PETER_BY_COMPANY[company_id]:
        raise DailyRemixContractError("master_peter_mismatch")
    return DailyRemixContract(
        company_id=company_id,
        batch_day_key=batch_day_key,
        peter_id=peter_id,
        hard_ad_id=str(row_value(master, "hard_ad_id", "") or "").strip(),
        delivery_root_id=str(row_value(master, "delivery_root_id", "") or "").strip(),
    )


def daily_remix_child_contract_mismatch(master: Any, child: Any) -> str | None:
    try:
        contract = daily_remix_master_contract(master)
    except DailyRemixContractError as exc:
        return str(exc)

    master_id = str(row_value(master, "id", "") or "").strip()
    if str(row_value(child, "parent_job_id", "") or "").strip() != master_id:
        return "child_parent_mismatch"
    if normalized_pipeline(child) != "remix":
        return "child_pipeline_mismatch"
    if str(row_value(child, "project_mode", "growth") or "growth").strip().casefold() != "growth":
        return "child_project_mode_mismatch"
    if str(row_value(child, "company_id", "") or "").strip().casefold() != contract.company_id:
        return "child_company_mismatch"
    if str(row_value(child, "batch_day_key", "") or "").strip() != contract.batch_day_key:
        return "child_day_mismatch"
    try:
        _, child_peter = _character_pair(child)
    except DailyRemixContractError as exc:
        return f"child_{exc}"
    if child_peter != contract.peter_id:
        return "child_peter_mismatch"
    if str(row_value(child, "hard_ad_id", "") or "").strip() != contract.hard_ad_id:
        return "child_hard_ad_mismatch"
    if str(row_value(child, "delivery_root_id", "") or "").strip() != contract.delivery_root_id:
        return "child_delivery_root_mismatch"
    return None


__all__ = [
    "DailyRemixContractError",
    "DailyRemixIdentity",
    "daily_remix_child_contract_mismatch",
    "daily_remix_master_contract",
    "parse_daily_remix_request_key",
    "row_is_daily_remix_namespace_owned",
    "row_value",
]
