#!/usr/bin/env python3
from __future__ import annotations

import json
import statistics
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
IG_DIR = ROOT / "research" / "ig"
OUT_JSON = IG_DIR / "learning_summary.json"
OUT_MD = IG_DIR / "learning_summary.md"

CORE_TOPIC_ACCOUNTS = {
    "aiengineerpeter",
    "algorithmswithpeter",
    "awspeter",
    "cyberwithru",
    "fullstackpeter",
    "griffins.tech",
    "petercodelogic",
    "technerd_stewie",
    "technerdpeter",
}

FORMAT_ONLY_ACCOUNTS = {
    "imammpeter",
    "sheikhthehedgehog",
    "doneformoreai",
}


def load_profile(path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    profile = payload.get("profile") or {}
    items = payload.get("items") or []
    if not isinstance(profile, dict) or not isinstance(items, list):
        return None
    username = str(profile.get("username") or path.stem).strip()
    if not username:
        return None
    return {"username": username, "profile": profile, "items": items, "path": str(path)}


def metric(item: dict[str, Any], key: str) -> int:
    if key == "plays":
        return int(item.get("play_count") or item.get("view_count") or 0)
    return int(item.get(key) or 0)


def caption(item: dict[str, Any], limit: int = 240) -> str:
    text = " ".join(str(item.get("caption") or "").split()).strip()
    return text[:limit]


def classify_lane(text: str) -> str:
    low = text.lower()
    if any(word in low for word in ("comment ", "dm", "free", "setup guide", "no api", "no limits", "checklist")):
        return "free_ai_tool_or_lead_magnet"
    if any(word in low for word in ("windows", "browser history", "search history", "deleted", "privacy", "secretly", "hidden", "bandwidth", "throttled")):
        return "hidden_fix_or_privacy_threat"
    if any(word in low for word in ("aws", "ec2", "vpc", "nat gateway", "cloud", "bill", "charges")):
        return "cloud_cost_devops_pain"
    if any(word in low for word in ("how does", "what is", "difference between", "fortnite", "docker", "operating system")):
        return "technical_mystery"
    if any(word in low for word in ("rag", "agent", "llm", "claude", "cursor", "gemini", "chatgpt")):
        return "ai_engineer_pain_or_news"
    return "unclassified"


def profile_summary(profile: dict[str, Any]) -> dict[str, Any]:
    username = profile["username"]
    items = [item for item in profile["items"] if isinstance(item, dict)]
    plays = [metric(item, "plays") for item in items]
    likes = [metric(item, "like_count") for item in items]
    comments = [metric(item, "comment_count") for item in items]
    avg_play = int(sum(plays) / len(plays)) if plays else 0
    median_play = int(statistics.median(plays)) if plays else 0
    sorted_items = sorted(items, key=lambda item: metric(item, "plays"), reverse=True)
    top_count = max(1, round(len(sorted_items) * 0.1)) if sorted_items else 0
    top_items = sorted_items[:top_count]
    top_rows = []
    for item in top_items[:10]:
        text = caption(item)
        plays_count = metric(item, "plays")
        comments_count = metric(item, "comment_count")
        top_rows.append(
            {
                "url": item.get("url") or "",
                "plays": plays_count,
                "likes": metric(item, "like_count"),
                "comments": comments_count,
                "commentRate": round(comments_count / plays_count, 5) if plays_count else 0,
                "relativeToMedian": round(plays_count / median_play, 2) if median_play else 0,
                "lane": classify_lane(text),
                "caption": text,
            }
        )
    return {
        "username": username,
        "category": "core" if username in CORE_TOPIC_ACCOUNTS else ("format_only" if username in FORMAT_ONLY_ACCOUNTS else "candidate"),
        "followers": int((profile["profile"] or {}).get("follower_count") or 0),
        "count": len(items),
        "maxPlay": max(plays) if plays else 0,
        "avgPlay": avg_play,
        "medianPlay": median_play,
        "avgLike": int(sum(likes) / len(likes)) if likes else 0,
        "avgComment": round(sum(comments) / len(comments), 1) if comments else 0,
        "topDecile": top_rows,
    }


def main() -> int:
    profiles = []
    for path in sorted(IG_DIR.glob("*.json")):
        if path.name in {"learning_summary.json"}:
            continue
        payload = load_profile(path)
        if payload:
            profiles.append(payload)
    summaries = [profile_summary(profile) for profile in profiles]
    all_top = []
    for summary in summaries:
        for row in summary["topDecile"]:
            all_top.append({"account": summary["username"], "category": summary["category"], **row})
    all_top.sort(key=lambda row: (row["plays"], row["comments"]), reverse=True)
    core_top = [row for row in all_top if row["category"] == "core"]
    format_top = [row for row in all_top if row["category"] == "format_only"]
    lanes: dict[str, int] = {}
    for row in all_top:
        lanes[row["lane"]] = lanes.get(row["lane"], 0) + 1
    output = {
        "version": "2026-04-29-v1",
        "profileCount": len(summaries),
        "reelCount": sum(item["count"] for item in summaries),
        "coreAccounts": sorted(CORE_TOPIC_ACCOUNTS),
        "formatOnlyAccounts": sorted(FORMAT_ONLY_ACCOUNTS),
        "laneCountsInTopDecile": lanes,
        "profiles": summaries,
        "globalTop": all_top[:50],
        "coreGlobalTop": core_top[:50],
        "formatOnlyGlobalTop": format_top[:30],
    }
    OUT_JSON.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")

    lines = [
        "# Instagram Learning Summary",
        "",
        f"Profiles: {output['profileCount']}",
        f"Reels: {output['reelCount']}",
        "",
        "## Lane Counts In Top Decile",
        "",
    ]
    for lane, count in sorted(lanes.items(), key=lambda item: item[1], reverse=True):
        lines.append(f"- {lane}: {count}")
    lines.extend(["", "## Core Strategy Top Samples", ""])
    for row in core_top[:30]:
        lines.append(
            f"- {row['plays']:,} plays | {row['comments']:,} comments | {row['account']} | "
            f"{row['lane']} | {row['caption']} | {row['url']}"
        )
    lines.extend(["", "## Format-Only Top Samples", ""])
    for row in format_top[:15]:
        lines.append(
            f"- {row['plays']:,} plays | {row['comments']:,} comments | {row['account']} | "
            f"{row['lane']} | {row['caption']} | {row['url']}"
        )
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(OUT_JSON)
    print(OUT_MD)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
