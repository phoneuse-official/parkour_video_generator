import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import job_completion


class _Response:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        return False

    def read(self):
        return b'{"ok":true}'


class _ImmediateThread:
    def __init__(self, *, target, args, name, daemon):
        self.target = target
        self.args = args

    def start(self):
        self.target(*self.args)


class JobCompletionArtifactCallbackTests(unittest.TestCase):
    def test_pushes_completed_job_with_internal_token(self):
        captured = {}

        def open_request(request, timeout):
            captured["request"] = request
            captured["timeout"] = timeout
            return _Response()

        job = {"id": "remix-finished", "status": "COMPLETED", "finalPath": "/tmp/final.mp4"}
        with (
            mock.patch.dict("os.environ", {
                "RENDER_ARTIFACT_CALLBACK_URL": "http://127.0.0.1:3000/api/library/remix-sync",
                "WORKER_PROXY_TOKEN": "shared-secret",
            }, clear=False),
            mock.patch.object(job_completion, "row_to_job", return_value=job),
            mock.patch.object(job_completion.urllib_request, "urlopen", side_effect=open_request),
        ):
            result = job_completion._sync_render_artifact_index({"id": "remix-finished"})

        self.assertTrue(result["ok"])
        self.assertEqual(captured["timeout"], 3)
        request = captured["request"]
        self.assertEqual(request.get_header("X-parkourforge-worker-proxy-token"), "shared-secret")
        self.assertEqual(json.loads(request.data.decode("utf-8")), {"job": job})

    def test_is_a_noop_when_callback_is_not_configured(self):
        with mock.patch.dict("os.environ", {"RENDER_ARTIFACT_CALLBACK_URL": ""}, clear=False):
            result = job_completion._sync_render_artifact_index({"id": "remix-finished"})
        self.assertTrue(result["skipped"])

    def test_callback_includes_historical_extraction_qa_flags(self):
        captured = {}

        def open_request(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return _Response()

        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            report = work_dir / "sample_v1_precise_report.json"
            report.write_text(
                json.dumps(
                    {
                        "final_qa_v4_summary": {
                            "issues": [
                                {
                                    "type": "background_leak",
                                    "start": 1.2,
                                    "end": 2.4,
                                    "severity": "high",
                                    "description": "Panel background remains.",
                                }
                            ]
                        },
                        "dense_keep_v4_summary": {
                            "issues": [{"type": "subtitle_leak", "start": 3, "end": 4}]
                        },
                        "final_qa_summary": {"pass": True, "issues": []},
                        "gate_result": {"release_ready": True},
                    }
                ),
                encoding="utf-8",
            )
            row = {"id": "remix-finished", "work_dir": str(work_dir)}
            with (
                mock.patch.dict(
                    "os.environ",
                    {
                        "RENDER_ARTIFACT_CALLBACK_URL": "http://127.0.0.1:3000/api/library/remix-sync",
                    },
                    clear=False,
                ),
                mock.patch.object(
                    job_completion,
                    "row_to_job",
                    return_value={"id": "remix-finished", "status": "COMPLETED"},
                ),
                mock.patch.object(
                    job_completion.urllib_request,
                    "urlopen",
                    side_effect=open_request,
                ),
            ):
                result = job_completion._sync_render_artifact_index(row)

        self.assertTrue(result["ok"])
        broll_qa = captured["payload"]["job"]["brollQa"]
        self.assertTrue(broll_qa["releaseReady"])
        self.assertEqual(broll_qa["issues"], [])
        self.assertEqual(
            [issue["type"] for issue in broll_qa["historicalIssues"]],
            ["background_leak", "subtitle_leak"],
        )

    def test_callback_includes_independent_publish_qa(self):
        captured = {}
        publish_qa = {
            "version": 1,
            "status": "completed",
            "providerReview": True,
            "fallback": False,
            "publishScore": 96,
            "decision": "pass",
            "issues": [],
        }

        def open_request(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return _Response()

        with (
            mock.patch.dict(
                "os.environ",
                {"RENDER_ARTIFACT_CALLBACK_URL": "http://127.0.0.1:3000/api/library/remix-sync"},
                clear=False,
            ),
            mock.patch.object(
                job_completion,
                "row_to_job",
                return_value={"id": "remix-finished", "status": "COMPLETED"},
            ),
            mock.patch.object(job_completion, "remix_publish_qa_snapshot", return_value=publish_qa),
            mock.patch.object(job_completion.urllib_request, "urlopen", side_effect=open_request),
        ):
            result = job_completion._sync_render_artifact_index({"id": "remix-finished"})

        self.assertTrue(result["ok"])
        self.assertEqual(captured["payload"]["job"]["publishQa"], publish_qa)

    def test_callback_serialization_failure_never_fails_completed_job(self):
        row = {"id": "remix-finished", "final_path": ""}
        with (
            mock.patch.object(job_completion, "get_job_row", return_value=row),
            mock.patch.object(job_completion, "cleanup_after_job_completed", return_value={"ok": True}),
            mock.patch.object(job_completion, "row_to_job", side_effect=RuntimeError("bad row")),
            mock.patch.object(job_completion.threading, "Thread", _ImmediateThread),
            mock.patch.dict("os.environ", {
                "RENDER_ARTIFACT_CALLBACK_URL": "http://127.0.0.1:3000/api/library/remix-sync",
            }, clear=False),
        ):
            result = job_completion.handle_job_completed("remix-finished")

        self.assertTrue(result["ok"])
        self.assertTrue(result["artifactIndex"]["scheduled"])
        self.assertTrue(result["cleanup"]["ok"])


if __name__ == "__main__":
    unittest.main()
