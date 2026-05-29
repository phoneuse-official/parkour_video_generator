from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.visual_director import run_visual_director

VERIFY_DIR = ROOT / "runtime" / "verification"
DEFAULT_PLAN_PATH = VERIFY_DIR / "levels_scene_engine_ready_for_user_test.json"
STATUS_PATH = VERIFY_DIR / "scene_engine_loop_status.json"
HISTORY_PATH = VERIFY_DIR / "scene_engine_loop_history.jsonl"
BEST_PATH = VERIFY_DIR / "scene_engine_loop_best.json"
BEST_REPORT_PATH = VERIFY_DIR / "scene_engine_loop_best_report.json"


def _load_case(path: Path) -> tuple[str, dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    plan = dict(payload.get("plan") or {})
    topic = str(plan.get("topic") or payload.get("topic") or "Levels.fyi compensation data explorer for Bay Area senior software engineer pay")
    return topic, plan


def _decision_map(report: dict[str, Any]) -> dict[int, dict[str, Any]]:
    return {
        int(item.get("sceneIndex")): item
        for item in list(report.get("sceneDecisions") or [])
        if isinstance(item, dict) and isinstance(item.get("sceneIndex"), int)
    }


def _is_good_proof(decision: dict[str, Any]) -> bool:
    directive = dict(decision.get("directive") or {})
    strategy = str(directive.get("strategy") or "").lower()
    status = str(decision.get("status") or "").lower()
    source_url = str(decision.get("sourceUrl") or "").lower()
    if status != "approved":
        return False
    if strategy in {"skip", "generated_ai_image", "generated_motion_card", "gpt_search", "brave_image_search", "serpapi_bing_images"}:
        return False
    if strategy == "webpage_capture" and "compare=" in source_url:
        return False
    return strategy in {"evidence_composite", "webpage_capture", "existing_asset"}


def _is_good_cta(decision: dict[str, Any]) -> bool:
    directive = dict(decision.get("directive") or {})
    strategy = str(directive.get("strategy") or "").lower()
    status = str(decision.get("status") or "").lower()
    source_url = str(decision.get("sourceUrl") or "").lower()
    if status != "approved":
        return False
    if strategy not in {"webpage_clip", "webpage_capture", "existing_asset"}:
        return False
    return "levels.fyi" in source_url and any(token in source_url for token in ("/data", "/explorer"))


def _evaluate_result(result: dict[str, Any]) -> dict[str, Any]:
    qa = dict(result.get("qaSummary") or {})
    scene_decisions = list(result.get("sceneDecisions") or [])
    scene_map = _decision_map(result)
    approved = sum(1 for item in scene_decisions if str(item.get("status") or "") == "approved")
    pending = sum(1 for item in scene_decisions if str(item.get("status") or "") == "pending")
    empty = sum(1 for item in scene_decisions if str(item.get("status") or "") == "empty")
    unresolved = sum(1 for item in scene_decisions if str(item.get("status") or "") == "unresolved")
    score = int(qa.get("score") or 0)
    flagged = list(qa.get("flaggedScenes") or [])

    key_checks = {
        "scene_0": _is_good_proof(scene_map.get(0, {})),
        "scene_1": _is_good_proof(scene_map.get(1, {})),
        "scene_4": _is_good_proof(scene_map.get(4, {})),
        "scene_5": _is_good_proof(scene_map.get(5, {})),
        "scene_8": _is_good_cta(scene_map.get(8, {})),
    }

    met_target = (
        score >= 80
        and approved >= 6
        and empty == 0
        and unresolved == 0
        and all(key_checks.values())
    )

    weighted_score = (
        score
        + approved * 3
        - pending * 2
        - empty * 6
        - unresolved * 8
        - len(flagged) * 2
        + sum(6 for ok in key_checks.values() if ok)
    )

    return {
        "score": score,
        "weightedScore": weighted_score,
        "approved": approved,
        "pending": pending,
        "empty": empty,
        "unresolved": unresolved,
        "flaggedScenes": flagged,
        "keyChecks": key_checks,
        "metTarget": met_target,
    }


def _load_best_score() -> int:
    if not BEST_PATH.exists():
        return -10_000
    try:
        payload = json.loads(BEST_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return -10_000
    return int(payload.get("evaluation", {}).get("weightedScore") or -10_000)


def _persist_iteration(*, iteration: int, started_at: float, result: dict[str, Any], evaluation: dict[str, Any]) -> dict[str, Any]:
    finished_at = time.time()
    record = {
        "iteration": iteration,
        "startedAt": started_at,
        "finishedAt": finished_at,
        "elapsedSec": round(finished_at - started_at, 2),
        "reportPath": str(result.get("reportPath") or ""),
        "qaSummary": result.get("qaSummary") or {},
        "evaluation": evaluation,
    }
    VERIFY_DIR.mkdir(parents=True, exist_ok=True)
    with HISTORY_PATH.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    STATUS_PATH.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    return record


def _persist_iteration_start(*, iteration: int, topic: str, plan_path: Path) -> None:
    STATUS_PATH.write_text(
        json.dumps(
            {
                "iteration": iteration,
                "state": "running",
                "topic": topic,
                "planPath": str(plan_path),
                "startedAt": time.time(),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def _update_best(record: dict[str, Any]) -> None:
    best_score = _load_best_score()
    current_score = int(record.get("evaluation", {}).get("weightedScore") or -10_000)
    if current_score < best_score:
        return
    BEST_PATH.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    report_path = Path(str(record.get("reportPath") or ""))
    if report_path.exists():
        shutil.copyfile(report_path, BEST_REPORT_PATH)


def run_loop(*, plan_path: Path, max_iterations: int, sleep_seconds: float, provider: str, search_mode: str) -> int:
    topic, plan = _load_case(plan_path)
    VERIFY_DIR.mkdir(parents=True, exist_ok=True)
    for iteration in range(1, max_iterations + 1):
        _persist_iteration_start(iteration=iteration, topic=topic, plan_path=plan_path)
        started_at = time.time()
        result = run_visual_director(
            topic=topic,
            plan=plan,
            project_mode="ad",
            search_provider=provider,
            search_mode=search_mode,
            uploaded_assets=[],
        )
        evaluation = _evaluate_result(result)
        record = _persist_iteration(
            iteration=iteration,
            started_at=started_at,
            result=result,
            evaluation=evaluation,
        )
        _update_best(record)

        print(
            json.dumps(
                {
                    "iteration": iteration,
                    "reportPath": record["reportPath"],
                    "score": evaluation["score"],
                    "weightedScore": evaluation["weightedScore"],
                    "approved": evaluation["approved"],
                    "pending": evaluation["pending"],
                    "empty": evaluation["empty"],
                    "keyChecks": evaluation["keyChecks"],
                    "metTarget": evaluation["metTarget"],
                },
                ensure_ascii=False,
            ),
            flush=True,
        )

        if evaluation["metTarget"]:
            return 0
        if iteration < max_iterations and sleep_seconds > 0:
            time.sleep(sleep_seconds)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the ProjectX scene-engine quality loop until target quality is met or iterations are exhausted.")
    parser.add_argument("--plan", type=Path, default=DEFAULT_PLAN_PATH)
    parser.add_argument("--max-iterations", type=int, default=8)
    parser.add_argument("--sleep-seconds", type=float, default=2.0)
    parser.add_argument("--provider", default="gpt_search")
    parser.add_argument("--search-mode", default="image-first")
    args = parser.parse_args()
    return run_loop(
        plan_path=args.plan,
        max_iterations=max(1, int(args.max_iterations)),
        sleep_seconds=max(0.0, float(args.sleep_seconds)),
        provider=str(args.provider or "gpt_search"),
        search_mode=str(args.search_mode or "image-first"),
    )


if __name__ == "__main__":
    raise SystemExit(main())
