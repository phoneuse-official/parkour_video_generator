from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


WORKER_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER_ROOT))

from app import pipeline  # noqa: E402


class ChildProcessEnvTests(unittest.TestCase):
    def test_child_process_env_loads_fallback_provider_keys_from_root_env(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            env_file = Path(tmp_dir) / ".env.local"
            env_file.write_text(
                "\n".join(
                    [
                        "HEYTOKEN_API_BASE=https://root.example/v1",
                        "HEYTOKEN_API_KEY=root-heytoken-key",
                        "COMFLY_API_KEY=root-comfly-key",
                        "VECTORENGINE_API_KEY=root-vector-key",
                    ]
                ),
                encoding="utf-8",
            )

            with (
                mock.patch.object(pipeline, "ENV_FILE", env_file, create=True),
                mock.patch.dict(
                    os.environ,
                    {
                        "HEYTOKEN_API_BASE": "https://stale.example/v1",
                        "HEYTOKEN_API_KEY": "stale-heytoken-key",
                        "COMFLY_API_KEY": "",
                        "VECTORENGINE_API_KEY": "",
                    },
                    clear=False,
                ),
            ):
                env = pipeline.child_process_env()

        self.assertEqual(env["HEYTOKEN_API_BASE"], "https://root.example/v1")
        self.assertEqual(env["HEYTOKEN_API_KEY"], "root-heytoken-key")
        self.assertEqual(env["COMFLY_API_KEY"], "root-comfly-key")
        self.assertEqual(env["VECTORENGINE_API_KEY"], "root-vector-key")


if __name__ == "__main__":
    unittest.main()
