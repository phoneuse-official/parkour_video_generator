from __future__ import annotations

import contextlib
import importlib.util
import os
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_PATH = REPO_ROOT / "workers" / "windows" / "worker.py"


def load_windows_worker(env: dict[str, str] | None = None):
    keys = {
        "PARKOURFORGE_API_BASE",
        "PARKOURFORGE_WORKER_TOKEN",
        "PARKOURFORGE_WORKER_ID",
        "PARKOURFORGE_WORKER_LANE",
        "PARKOURFORGE_RUNTIME_DIR",
        "PARKOURFORGE_POLL_SECONDS",
        "CODEX_VIDEO_RUNTIME_DIR",
        "VIDEO_WORKER_RUNTIME_DIR",
        "PROJECTX_ROOT_DIR",
        "CODEX_DISABLE_LOCAL_WORKERS",
    }
    old_values = {key: os.environ.get(key) for key in keys}
    try:
        for key in keys:
            os.environ.pop(key, None)
        if env:
            os.environ.update(env)
        spec = importlib.util.spec_from_file_location("windows_worker_under_test", WORKER_PATH)
        assert spec is not None
        module = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        spec.loader.exec_module(module)
        return module
    finally:
        for key, value in old_values.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


class WindowsWorkerTests(unittest.TestCase):
    def test_uses_parkourforge_env_names_and_current_service_paths(self) -> None:
        module = load_windows_worker(
            {
                "PARKOURFORGE_API_BASE": "https://worker.example/api",
                "PARKOURFORGE_WORKER_TOKEN": "token",
                "PARKOURFORGE_WORKER_ID": "win-01",
                "PARKOURFORGE_WORKER_LANE": "variant",
                "PARKOURFORGE_RUNTIME_DIR": ".worker-runtime-test",
                "PARKOURFORGE_POLL_SECONDS": "not-a-number",
            }
        )

        self.assertEqual(module.API_BASE, "https://worker.example/api")
        self.assertEqual(module.TOKEN, "token")
        self.assertEqual(module.WORKER_ID, "win-01")
        self.assertEqual(module.LANE, "variant")
        self.assertEqual(module.POLL_SECONDS, 5)
        self.assertEqual(module.VIDEO_WORKER_ROOT, REPO_ROOT / "services" / "video-worker")
        self.assertEqual(module.PROJECTX_ROOT, REPO_ROOT / "services" / "projectX")

    def test_delete_local_job_records_skips_missing_legacy_transactions_table(self) -> None:
        module = load_windows_worker()
        executed: list[str] = []

        class EmptyResult:
            def fetchall(self):
                return []

        class FakeConn:
            def execute(self, sql: str, params=()):
                executed.append(sql)
                return EmptyResult()

        @contextlib.contextmanager
        def fake_connect():
            yield FakeConn()

        with (
            mock.patch.object(module, "connect", fake_connect),
            mock.patch.object(module, "delete_job") as delete_job,
        ):
            module.delete_local_job_records("job_123")

        delete_job.assert_called_once_with("job_123")
        self.assertTrue(any("sqlite_master" in sql for sql in executed))
        self.assertFalse(any("DELETE FROM transactions" in sql for sql in executed))


if __name__ == "__main__":
    unittest.main()
