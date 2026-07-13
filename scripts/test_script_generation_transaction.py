#!/usr/bin/env python3
from __future__ import annotations

import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
WRAPPER = ROOT / "scripts" / "run-script-generation-transaction.sh"


class ScriptGenerationTransactionTest(unittest.TestCase):
    def test_term_restores_workbook_and_ledger_and_records_signal(self) -> None:
        with tempfile.TemporaryDirectory() as raw_tmp:
            tmp = Path(raw_tmp)
            web = tmp / "apps" / "web"
            (web / "scripts").mkdir(parents=True)
            local = web / ".local"
            local.mkdir()
            workbook = local / "workbook.json"
            ledger = local / "script-ledger.json"
            stage = local / "stage.json"
            txn = local / "transaction"
            ready = tmp / "child-ready"
            workbook.write_text('{"scripts":[{"number":1}]}\n')
            ledger.write_text('{"entries":[{"hook":"original"}]}\n')
            original_workbook = workbook.read_bytes()
            original_ledger = ledger.read_bytes()

            fake_bin = tmp / "bin"
            fake_bin.mkdir()
            fake_flock = fake_bin / "flock"
            fake_flock.write_text("#!/usr/bin/env bash\nexit 0\n")
            fake_flock.chmod(0o755)
            fake_node = fake_bin / "node"
            fake_node.write_text(
                """#!/usr/bin/env bash
set -eu
out=
append=
for arg in "$@"; do
  case "$arg" in
    --out=*) out=${arg#*=} ;;
    --append-to=*) append=${arg#*=} ;;
  esac
done
printf '%s\n' "$@" > "$FAKE_ARGS"
printf '{"scripts":[{"number":2}]}\\n' > "$out"
printf '{"scripts":[{"number":1},{"number":2}]}\\n' > "$append"
printf '{"entries":[{"hook":"mutated"}]}\\n' > "$FAKE_LEDGER"
: > "$FAKE_READY"
while :; do sleep 1; done
"""
            )
            fake_node.chmod(0o755)

            env = os.environ.copy()
            env.update(
                {
                    "PARKOURFORGE_WEB_ROOT": str(web),
                    "PARKOURFORGE_FLOCK_COMMAND": str(fake_flock),
                    "FAKE_LEDGER": str(ledger),
                    "FAKE_READY": str(ready),
                    "FAKE_ARGS": str(tmp / "node-args"),
                }
            )
            process = subprocess.Popen(
                [
                    "bash",
                    str(WRAPPER),
                    "--company=dapital",
                    "--count=1",
                    "--max-attempts=1",
                    f"--workbook={workbook}",
                    f"--stage={stage}",
                    f"--transaction-dir={txn}",
                    f"--ledger={ledger}",
                    f"--node={fake_node}",
                ],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,
            )
            deadline = time.monotonic() + 10
            while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertTrue(ready.exists(), process.stderr.read() if process.poll() is not None else "child did not start")

            os.killpg(process.pid, signal.SIGTERM)
            stdout, stderr = process.communicate(timeout=10)
            self.assertEqual(process.returncode, 143, (stdout, stderr))
            self.assertEqual(workbook.read_bytes(), original_workbook)
            self.assertEqual(ledger.read_bytes(), original_ledger)
            self.assertFalse(stage.exists())
            self.assertTrue((txn / "rejected-stage.json").is_file())
            self.assertIn("--max-attempts=1", (tmp / "node-args").read_text().splitlines())
            self.assertEqual(
                (txn / "status").read_text().strip(),
                "ROLLED_BACK_SIGNAL signal=TERM exit=143",
            )
            subprocess.run(
                ["sha256sum", "-c", str(txn / "pre.sha256")],
                check=True,
                stdout=subprocess.DEVNULL,
            )


if __name__ == "__main__":
    unittest.main()
