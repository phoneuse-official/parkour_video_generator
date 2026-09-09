#!/usr/bin/env bash
# Transactionally externalize the legacy public/generated/backgrounds pool.
set -Eeuo pipefail

MODE="${1:---verify}"
SOURCE=/opt/parkourforge/apps/web/public/generated/backgrounds
GENERATED=/data/parkourforge/generated/backgrounds
TARGET=/data/parkourforge/assets/backgrounds
MARKER=/data/parkourforge/assets/backgrounds.migration.json
# The production background pool was moved off the root disk after the
# original migration. Keep the logical TARGET stable for every consumer, but
# allow only the exact managed attached-volume directory as its indirection.
# An arbitrary symlink here would let a deploy fingerprint or publish files
# outside the operator-owned asset roots.
MANAGED_OFFLOAD_TARGET=/mnt/HC_Volume_106427494/parkourforge-migrated/assets-backgrounds

resolved_target() {
  resolved=$(readlink -f "$TARGET" 2>/dev/null || true)
  [ -n "$resolved" ] && [ -d "$resolved" ] && [ ! -L "$resolved" ] || {
    echo "background target does not resolve to a real directory: $TARGET" >&2
    return 1
  }
  if [ -L "$TARGET" ]; then
    [ "$resolved" = "$MANAGED_OFFLOAD_TARGET" ] || {
      echo "background target points outside the managed offload directory: $resolved" >&2
      return 1
    }
  else
    [ "$resolved" = "$TARGET" ] || {
      echo "background target resolved unexpectedly: $resolved" >&2
      return 1
    }
  fi
  printf '%s\n' "$resolved"
}

fingerprint() {
  root="$1"
  count=$(find "$root" -type f | wc -l | tr -d ' ')
  bytes=$(du -sb "$root" | awk '{print $1}')
  sample=$(cd "$root" && find . -type f -printf '%P\n' | LC_ALL=C sort | head -20 \
    | while IFS= read -r file; do sha256sum "$file"; done \
    | sha256sum | awk '{print $1}')
  printf '%s\t%s\t%s\n' "$count" "$bytes" "$sample"
}

write_marker() {
  canonical_target=$(resolved_target)
  values=$(fingerprint "$canonical_target")
  count=$(printf '%s' "$values" | cut -f1)
  bytes=$(printf '%s' "$values" | cut -f2)
  sample=$(printf '%s' "$values" | cut -f3)
  python3 - "$MARKER" "$count" "$bytes" "$sample" <<'PY'
import json, os, pathlib, sys
path = pathlib.Path(sys.argv[1])
payload = {
    "formatVersion": 1,
    "fileCount": int(sys.argv[2]),
    "totalBytes": int(sys.argv[3]),
    "sampleSha256": sys.argv[4],
}
temporary = path.with_suffix(path.suffix + ".partial")
temporary.write_text(json.dumps(payload, sort_keys=True) + "\n")
os.chmod(temporary, 0o600)
os.replace(temporary, path)
PY
}

verify() {
  canonical_target=$(resolved_target)
  [ "$(readlink -f "$SOURCE" 2>/dev/null)" = "$canonical_target" ] || { echo "legacy background path is not linked to target" >&2; return 1; }
  [ "$(readlink -f "$GENERATED" 2>/dev/null)" = "$canonical_target" ] || { echo "generated background path is not linked to target" >&2; return 1; }
  [ -f "$MARKER" ] || { echo "background migration marker is missing: $MARKER" >&2; return 1; }
  values=$(fingerprint "$canonical_target")
  python3 - "$MARKER" "$values" <<'PY'
import json, sys
marker = json.load(open(sys.argv[1]))
count, size, sample = sys.argv[2].split("\t")
expected = (int(marker["fileCount"]), int(marker["totalBytes"]), marker["sampleSha256"])
actual = (int(count), int(size), sample)
if expected != actual:
    raise SystemExit(f"background fingerprint mismatch: expected={expected} actual={actual}")
if actual[0] < 5:
    raise SystemExit(f"background pool is unexpectedly small: {actual[0]}")
PY
  echo "background migration verified: $values"
}

case "$MODE" in
  --verify)
    verify
    ;;
  --adopt-existing)
    canonical_target=$(resolved_target)
    [ "$(readlink -f "$SOURCE")" = "$canonical_target" ]
    [ "$(readlink -f "$GENERATED")" = "$canonical_target" ]
    write_marker
    verify
    ;;
  --apply)
    [ ! -e "$TARGET" ] && [ ! -L "$TARGET" ] || { echo "target already exists; use --verify or --adopt-existing" >&2; exit 2; }
    [ -d "$SOURCE" ] && [ ! -L "$SOURCE" ] || { echo "legacy source must be a real directory" >&2; exit 2; }
    mkdir -p "$(dirname "$TARGET")"
    [ "$(stat -c %d "$SOURCE")" = "$(stat -c %d "$(dirname "$TARGET")")" ] || {
      echo "source and target are on different filesystems; refusing non-atomic migration" >&2
      exit 2
    }
    before=$(fingerprint "$SOURCE")
    old_generated=$(readlink "$GENERATED" 2>/dev/null || true)
    moved=0
    rollback() {
      code=$?
      set +e
      rm -f "$SOURCE" "$GENERATED" "$MARKER"
      if [ "$moved" = "1" ] && [ -d "$TARGET" ]; then mv "$TARGET" "$SOURCE"; fi
      [ -n "$old_generated" ] && ln -s "$old_generated" "$GENERATED"
      echo "background migration rolled back (exit=$code)" >&2
      exit "$code"
    }
    trap rollback ERR INT TERM HUP
    mv "$SOURCE" "$TARGET"
    moved=1
    ln -s "$TARGET" "$SOURCE.next"
    mv -Tf "$SOURCE.next" "$SOURCE"
    ln -s "$TARGET" "$GENERATED.next"
    mv -Tf "$GENERATED.next" "$GENERATED"
    after=$(fingerprint "$TARGET")
    [ "$before" = "$after" ]
    write_marker
    verify
    trap - ERR INT TERM HUP
    ;;
  *)
    echo "Usage: $0 [--verify|--apply|--adopt-existing]" >&2
    exit 2
    ;;
esac
