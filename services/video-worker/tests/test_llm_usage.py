from __future__ import annotations

import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app.llm_usage import (  # noqa: E402
    LlmRequestBudgetExceeded,
    record_llm_attempt,
    reserve_llm_request,
)


class LlmUsageTests(unittest.TestCase):
    def test_request_budget_stops_before_an_extra_paid_call(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            budget = Path(tmp_dir) / "budget.json"
            self.assertEqual(
                reserve_llm_request(
                    stage="planner",
                    provider="provider-a",
                    model="model-a",
                    budget_path=budget,
                    max_requests=2,
                ),
                1,
            )
            self.assertEqual(
                reserve_llm_request(
                    stage="reviewer",
                    provider="provider-a",
                    model="model-a",
                    budget_path=budget,
                    max_requests=2,
                ),
                2,
            )
            with self.assertRaisesRegex(LlmRequestBudgetExceeded, "2/2"):
                reserve_llm_request(
                    stage="final_qa",
                    provider="provider-a",
                    model="model-a",
                    budget_path=budget,
                    max_requests=2,
                )

            state = json.loads(budget.read_text(encoding="utf-8"))
            self.assertEqual(state["requests"], 2)
            self.assertEqual(state["maxRequests"], 2)

    def test_usage_log_keeps_numeric_usage_but_not_provider_text(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            usage_path = Path(tmp_dir) / "usage.jsonl"
            record_llm_attempt(
                stage="planner",
                provider="provider-a",
                model="model-a",
                outcome="success",
                duration_ms=123,
                usage={
                    "prompt_tokens": 321,
                    "completion_tokens": 12,
                    "provider_message": "secret response text",
                    "nested": {"cost": 0.004, "request_id": "secret-id"},
                },
                text_chars=40,
                media_bytes=900,
                usage_path=usage_path,
            )

            raw = usage_path.read_text(encoding="utf-8")
            event = json.loads(raw)
            self.assertNotIn("secret response text", raw)
            self.assertNotIn("secret-id", raw)
            self.assertEqual(event["usage"]["prompt_tokens"], 321)
            self.assertEqual(event["usage"]["nested"]["cost"], 0.004)
            self.assertEqual(event["mediaBytes"], 900)

    def test_concurrent_reservations_cannot_overspend_the_limit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            budget = Path(tmp_dir) / "budget.json"

            def reserve(_index: int) -> bool:
                try:
                    reserve_llm_request(
                        stage="planner",
                        provider="provider-a",
                        model="model-a",
                        budget_path=budget,
                        max_requests=7,
                    )
                    return True
                except LlmRequestBudgetExceeded:
                    return False

            with ThreadPoolExecutor(max_workers=12) as executor:
                accepted = list(executor.map(reserve, range(30)))

            self.assertEqual(sum(accepted), 7)
            self.assertEqual(json.loads(budget.read_text(encoding="utf-8"))["requests"], 7)


if __name__ == "__main__":
    unittest.main()
