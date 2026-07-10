#!/usr/bin/env bash
# Upload only files tracked by the exact Git revision into an isolated staging
# directory. This command never changes the active VPS release.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${PARKOURFORGE_VPS_SSH_KEY:-$HOME/.ssh/hetzner_parkour_worker}"
HOST="${PARKOURFORGE_VPS_HOST:-root@5.161.227.73}"
SOURCE_SHA="$(git -C "$ROOT" rev-parse HEAD)"
REMOTE_DEST="${PARKOURFORGE_VPS_STAGE:-/opt/parkourforge-release-staging/$SOURCE_SHA}"

REMOTE_PARENT="${REMOTE_DEST%/*}"
REMOTE_NAME="${REMOTE_DEST##*/}"
if [ "$REMOTE_PARENT" = "/opt/parkourforge-release-staging" ]; then
  [[ "$REMOTE_NAME" =~ ^[0-9a-f]{40}$ ]] || {
    echo "Unsafe release-staging name: $REMOTE_NAME" >&2
    exit 2
  }
elif [ "$REMOTE_PARENT" = "/opt/parkourforge-releases" ]; then
  [[ "$REMOTE_NAME" =~ ^\.staging-[0-9a-f]{40}-[0-9]{8}T[0-9]{6}Z$ ]] || {
    echo "Unsafe immutable-release staging name: $REMOTE_NAME" >&2
    exit 2
  }
else
  echo "Unsafe VPS staging parent: $REMOTE_PARENT" >&2
  exit 2
fi
if [ "${PARKOURFORGE_VALIDATE_STAGE_ONLY:-0}" = "1" ]; then
  echo "Validated safe VPS staging path: $REMOTE_DEST"
  exit 0
fi
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
  echo "Refusing to stage a revision with tracked changes. Commit first." >&2
  exit 2
fi

ssh -i "$SSH_KEY" "$HOST" bash -s -- "$REMOTE_PARENT" "$REMOTE_DEST" <<'REMOTE_PREPARE'
set -euo pipefail
parent="$1"
dest="$2"
mkdir -p "$parent"
[ ! -L "$parent" ]
[ "$(realpath -m "$parent")" = "$parent" ]
rm -rf -- "$dest"
mkdir -p -- "$dest"
REMOTE_PREPARE
REMOTE_DEST_QUOTED="$(printf '%q' "$REMOTE_DEST")"
git -C "$ROOT" archive --format=tar "$SOURCE_SHA" \
  | gzip -1 \
  | ssh -i "$SSH_KEY" "$HOST" "tar -xzf - -C $REMOTE_DEST_QUOTED"

REMOTE_FILE_COUNT="$(ssh -i "$SSH_KEY" "$HOST" "find $REMOTE_DEST_QUOTED -type f | wc -l")"
TRACKED_FILE_COUNT="$(git -C "$ROOT" ls-tree -r --name-only "$SOURCE_SHA" | wc -l | tr -d ' ')"
if [ "$REMOTE_FILE_COUNT" -ne "$TRACKED_FILE_COUNT" ]; then
  echo "Tracked archive count mismatch: local=$TRACKED_FILE_COUNT remote=$REMOTE_FILE_COUNT" >&2
  exit 3
fi

echo "Staged tracked source $SOURCE_SHA at $HOST:$REMOTE_DEST ($REMOTE_FILE_COUNT files)."
