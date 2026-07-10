#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash -n \
  scripts/deploy-vps.sh \
  scripts/sync-vps.sh \
  scripts/vps-smoke.sh \
  scripts/provision-vps-runtime.sh \
  scripts/migrate-vps-backgrounds.sh \
  deploy/nginx/install-parkourforge-nginx.sh \
  deploy/nginx/verify-parkourforge-edge.sh

safe_sha=918d9488a26a41b29049e6db7f2a14f138e6b916
PARKOURFORGE_VALIDATE_STAGE_ONLY=1 \
  PARKOURFORGE_VPS_STAGE="/opt/parkourforge-release-staging/$safe_sha" \
  scripts/sync-vps.sh >/dev/null
PARKOURFORGE_VALIDATE_STAGE_ONLY=1 \
  PARKOURFORGE_VPS_STAGE="/opt/parkourforge-releases/.staging-$safe_sha-20260710T090000Z" \
  scripts/sync-vps.sh >/dev/null
for unsafe in \
  /opt/parkourforge-releases/a/../../parkourforge \
  /opt/parkourforge-releases/.. \
  "/opt/parkourforge-releases/x';touch-pwn" \
  /opt/parkourforge; do
  if PARKOURFORGE_VALIDATE_STAGE_ONLY=1 PARKOURFORGE_VPS_STAGE="$unsafe" scripts/sync-vps.sh >/dev/null 2>&1; then
    echo "Unsafe VPS stage path was accepted: $unsafe" >&2
    exit 1
  fi
done

uv lock --check
exported="$(mktemp)"
trap 'rm -f "$exported"' EXIT
uv export --frozen --no-dev --no-emit-project --no-hashes > "$exported"
diff -u <(tail -n +3 requirements.lock) <(tail -n +3 "$exported")

python3 - <<'PY'
import json
from pathlib import Path

root = Path(".")
package = json.loads((root / "package.json").read_text())
node = (root / ".node-version").read_text().strip()
python = (root / ".python-version").read_text().strip()
assert package["engines"]["node"] == "24.x"
assert node == "24.18.0"
assert package["packageManager"] == "pnpm@10.34.0"
assert python == "3.12.13"

runtime_env = root / "deploy/systemd/parkourforge-runtime.env"
assert runtime_env.is_file()
deploy = (root / "scripts/deploy-vps.sh").read_text()
for required in (
    "transaction-active",
    "recovery-required",
    "trap 'rollback 130' INT",
    "trap 'rollback 143' TERM",
    "trap 'rollback 129' HUP",
    "PREACTIVATION_LOCAL_SNAPSHOT",
    'recorded_owner=$(cat "$release/.deploy-owner"',
    '"$recorded_owner" = "$release_owner"',
):
    assert required in deploy, required
for unit in root.glob("deploy/systemd/*.service"):
    text = unit.read_text()
    assert "EnvironmentFile=/opt/parkourforge-current/deploy/systemd/parkourforge-runtime.env" in text, unit
for name in ("parkourforge-web", "parkourforge-production-worker", "parkourforge-video-worker", "parkourforge-projectx"):
    text = (root / f"deploy/systemd/{name}.service").read_text()
    assert "/opt/parkourforge-current" in text
PY

git diff --check
echo "release governance checks passed"
