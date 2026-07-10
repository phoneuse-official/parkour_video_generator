#!/usr/bin/env bash
# Safe source sync to the ParkourForge VPS.
#
# This intentionally does not copy operator env or Mac runtime symlinks. The VPS
# owns /opt/parkourforge/.env.local, .local batch state, and /data runtime paths.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${PARKOURFORGE_VPS_SSH_KEY:-$HOME/.ssh/hetzner_parkour_worker}"
DEST="${PARKOURFORGE_VPS_DEST:-root@5.161.227.73:/opt/parkourforge/}"
SOURCE_SHA="$(git -C "$ROOT" rev-parse HEAD)"

cd "$ROOT"

if [ "${PARKOURFORGE_ALLOW_DIRTY_SYNC:-0}" != "1" ] && [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Refusing to sync a dirty tracked worktree. Commit first or set PARKOURFORGE_ALLOW_DIRTY_SYNC=1." >&2
  exit 2
fi

rsync -az --delete \
  --safe-links \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude '.venv' \
  --exclude '.next' \
  --exclude 'apps/web/.next' \
  --exclude 'generated' \
  --exclude '.env.local' \
  --exclude '.local' \
  --exclude '**/.runtime' \
  --exclude 'services/projectX/runtime' \
  --exclude '/output' \
  --exclude 'tmp' \
  -e "ssh -i $SSH_KEY" \
  ./ "$DEST"

REMOTE_HOST="${DEST%%:*}"
REMOTE_ROOT="${DEST#*:}"
REMOTE_ROOT="${REMOTE_ROOT%/}"
ssh -i "$SSH_KEY" "$REMOTE_HOST" \
  "printf '%s\n' '{\"sha\":\"$SOURCE_SHA\",\"builtAt\":null,\"syncedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}' > '$REMOTE_ROOT/.release-manifest.json'"

echo "Synced source $SOURCE_SHA to $DEST (operator env and runtime paths preserved)."
