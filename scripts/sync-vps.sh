#!/usr/bin/env bash
# Safe source sync to the ParkourForge VPS.
#
# This intentionally does not copy operator env or Mac runtime symlinks. The VPS
# owns /opt/parkourforge/.env.local and the /data runtime paths.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${PARKOURFORGE_VPS_SSH_KEY:-$HOME/.ssh/hetzner_parkour_worker}"
DEST="${PARKOURFORGE_VPS_DEST:-root@5.161.227.73:/opt/parkourforge/}"

cd "$ROOT"

rsync -az --delete \
  --exclude '.git' \
  --exclude 'node_modules' \
  --exclude '.next' \
  --exclude 'apps/web/.next' \
  --exclude 'generated' \
  --exclude '.env.local' \
  --exclude '*/.runtime' \
  --exclude 'output' \
  -e "ssh -i $SSH_KEY" \
  ./ "$DEST"
