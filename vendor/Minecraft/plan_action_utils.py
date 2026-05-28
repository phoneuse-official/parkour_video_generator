#!/usr/bin/env python3

from __future__ import annotations


KEEP_ACTIONS = {"keep_bbox", "keep_bbox_raw", "keep_regions"}
RAW_KEEP_ACTIONS = {"keep_bbox_raw", "keep_regions"}


def is_keep_action(action: str | None) -> bool:
    return str(action or "") in KEEP_ACTIONS


def action_uses_refiner(action: str | None) -> bool:
    return str(action or "") not in RAW_KEEP_ACTIONS


def canonical_action(action: str | None) -> str:
    if not is_keep_action(action):
        return str(action or "")
    return "keep_bbox_raw" if str(action or "") in RAW_KEEP_ACTIONS else "keep_bbox"


def bbox_for_action(action: str | None, bbox: dict[str, float] | None) -> dict[str, float] | None:
    return bbox if is_keep_action(action) else None


def merged_keep_action(*actions: str | None) -> str:
    return "keep_bbox_raw" if any(str(action or "") in RAW_KEEP_ACTIONS for action in actions) else "keep_bbox"
