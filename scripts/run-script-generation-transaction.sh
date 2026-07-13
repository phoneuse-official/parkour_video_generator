#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat >&2 <<'EOF'
Usage: scripts/run-script-generation-transaction.sh \
  --company=<id> --count=<n> --workbook=<path> --stage=<path> \
  --transaction-dir=<path> [--max-attempts=<n>] [--ledger=<path>] \
  [--lock=<path>] [--node=<path>]

Runs the exclusive script generator while holding the shared generation lock.
The workbook and cross-company ledger are restored on command failure, TERM,
INT, or HUP. A successful standalone run is left in PENDING_MANUAL_REVIEW;
the automatic supply caller may commit that status only after its own gate.
EOF
  exit 2
}

arg_value() {
  local name=$1
  shift
  local arg
  for arg in "$@"; do
    case "$arg" in
      --"$name"=*) printf '%s\n' "${arg#*=}"; return 0 ;;
    esac
  done
  return 1
}

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd -P)"
WEB_ROOT="${PARKOURFORGE_WEB_ROOT:-$ROOT/apps/web}"

COMPANY="$(arg_value company "$@" || true)"
COUNT="$(arg_value count "$@" || true)"
WORKBOOK="$(arg_value workbook "$@" || true)"
STAGE="$(arg_value stage "$@" || true)"
TXN="$(arg_value transaction-dir "$@" || true)"
LEDGER="$(arg_value ledger "$@" || true)"
LOCK="$(arg_value lock "$@" || true)"
NODE="$(arg_value node "$@" || true)"
MAX_ATTEMPTS="$(arg_value max-attempts "$@" || true)"

[ -n "$COMPANY" ] || usage
[ -n "$COUNT" ] || usage
[ -n "$WORKBOOK" ] || usage
[ -n "$STAGE" ] || usage
[ -n "$TXN" ] || usage
[[ "$COMPANY" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo "Invalid --company." >&2; exit 2; }
[[ "$COUNT" =~ ^[0-9]+$ ]] || { echo "Invalid --count." >&2; exit 2; }
[ "$COUNT" -ge 1 ] && [ "$COUNT" -le 200 ] || { echo "--count must be between 1 and 200." >&2; exit 2; }
if [ -n "$MAX_ATTEMPTS" ]; then
  [[ "$MAX_ATTEMPTS" =~ ^[0-9]+$ ]] || { echo "Invalid --max-attempts." >&2; exit 2; }
  [ "$MAX_ATTEMPTS" -ge 1 ] || { echo "--max-attempts must be at least 1." >&2; exit 2; }
fi

LEDGER="${LEDGER:-$WEB_ROOT/.local/script-ledger.json}"
LOCK="${LOCK:-$WEB_ROOT/.local/.script-generation.lock}"
NODE="${NODE:-$ROOT/.runtime/node-bin/node}"
FLOCK="${PARKOURFORGE_FLOCK_COMMAND:-flock}"

[ -d "$WEB_ROOT" ] || { echo "Web root does not exist: $WEB_ROOT" >&2; exit 2; }
[ -x "$NODE" ] || { echo "Node executable does not exist: $NODE" >&2; exit 2; }
[ -f "$WORKBOOK" ] && [ ! -L "$WORKBOOK" ] || { echo "Workbook must be a regular, non-symlink file: $WORKBOOK" >&2; exit 2; }
[ -f "$LEDGER" ] && [ ! -L "$LEDGER" ] || { echo "Ledger must be a regular, non-symlink file: $LEDGER" >&2; exit 2; }
command -v "$FLOCK" >/dev/null 2>&1 || { echo "flock command not found: $FLOCK" >&2; exit 2; }
command -v sha256sum >/dev/null 2>&1 || { echo "sha256sum is required." >&2; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "python3 is required for durable transaction writes." >&2; exit 2; }

mkdir -p "$(dirname "$STAGE")" "$(dirname "$LOCK")" "$TXN"
canonical_file_path() {
  local input=$1
  local parent
  parent="$(cd "$(dirname "$input")" && pwd -P)"
  printf '%s/%s\n' "$parent" "$(basename "$input")"
}
WORKBOOK="$(canonical_file_path "$WORKBOOK")"
LEDGER="$(canonical_file_path "$LEDGER")"
STAGE="$(canonical_file_path "$STAGE")"
LOCK="$(canonical_file_path "$LOCK")"
TXN="$(cd "$TXN" && pwd -P)"

[ "$STAGE" != "$WORKBOOK" ] && [ "$STAGE" != "$LEDGER" ] || {
  echo "Stage path must differ from workbook and ledger." >&2
  exit 2
}
[ "$WORKBOOK" != "$LEDGER" ] || {
  echo "Workbook and ledger paths must differ." >&2
  exit 2
}
[ ! -e "$STAGE" ] && [ ! -L "$STAGE" ] \
  || { echo "Refusing to overwrite existing stage: $STAGE" >&2; exit 2; }
for state_file in workbook.before.json ledger.before.json pre.sha256 post.sha256 status rejected-stage.json supply-receipt.json; do
  { [ ! -e "$TXN/$state_file" ] && [ ! -L "$TXN/$state_file" ]; } || {
    echo "Transaction directory already contains $state_file: $TXN" >&2
    exit 2
  }
done

# Publish transaction evidence/authority durably. The source bytes are fsynced
# before atomic replace and both affected parent directories are fsynced after.
# Symlink/non-regular sources and targets fail closed. This function is only
# reached while this wrapper still owns FD 9's shared generation flock.
durable_publish() {
  local source=$1
  local target=$2
  local policy=$3
  python3 - "$source" "$target" "$policy" <<'PY'
import os
import stat
import sys

source, target, policy = sys.argv[1:]
if policy not in {"absent", "replace", "regular-or-absent"}:
    raise SystemExit(f"invalid durable publish policy: {policy}")

nofollow = getattr(os, "O_NOFOLLOW", 0)
source_fd = os.open(source, os.O_RDONLY | nofollow)
try:
    source_info = os.fstat(source_fd)
    if not stat.S_ISREG(source_info.st_mode):
        raise RuntimeError(f"durable publish source is not a regular file: {source}")
    os.fchmod(source_fd, 0o600)
    os.fsync(source_fd)
finally:
    os.close(source_fd)

target_exists = os.path.lexists(target)
if target_exists:
    target_info = os.lstat(target)
    if not stat.S_ISREG(target_info.st_mode) or stat.S_ISLNK(target_info.st_mode):
        raise RuntimeError(f"durable publish target is not a regular file: {target}")
if policy == "absent" and target_exists:
    raise RuntimeError(f"durable publish target already exists: {target}")
if policy == "replace" and not target_exists:
    raise RuntimeError(f"durable publish target does not exist: {target}")

os.replace(source, target)
published_info = os.lstat(target)
if not stat.S_ISREG(published_info.st_mode) or stat.S_ISLNK(published_info.st_mode):
    raise RuntimeError(f"durable publish result is not a regular file: {target}")

directory_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | nofollow
for directory in dict.fromkeys((os.path.dirname(source) or ".", os.path.dirname(target) or ".")):
    directory_fd = os.open(directory, directory_flags)
    try:
        if not stat.S_ISDIR(os.fstat(directory_fd).st_mode):
            raise RuntimeError(f"durable publish parent is not a directory: {directory}")
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
PY
}

assert_regular_file() {
  local file=$1
  [ -f "$file" ] && [ ! -L "$file" ] || {
    echo "Transaction evidence must be a regular, non-symlink file: $file" >&2
    return 1
  }
}

if [ -e "$LOCK" ] || [ -L "$LOCK" ]; then
  assert_regular_file "$LOCK"
fi
exec 9>"$LOCK"
"$FLOCK" -x 9

# Recheck mutable authorities after acquiring the lock, before snapshots or
# any provider work is allowed to begin.
assert_regular_file "$WORKBOOK"
assert_regular_file "$LEDGER"

SIGNAL_RC=0
SIGNAL_NAME=""
BACKUPS_READY=0
CHILD_PID=""

write_status() {
  local message=$1
  local partial="$TXN/status.$$.partial"
  printf '%s\n' "$message" > "$partial"
  durable_publish "$partial" "$TXN/status" regular-or-absent
}

restore_snapshot() {
  local backup=$1
  local target=$2
  local partial="$target.restore.$$"
  assert_regular_file "$backup" || return 1
  cp -p -- "$backup" "$partial" && durable_publish "$partial" "$target" replace
}

finalize() {
  local rc=$?
  local failed=0
  trap - EXIT
  trap '' INT TERM HUP
  set +e
  if [ "$SIGNAL_RC" -ne 0 ]; then rc=$SIGNAL_RC; fi
  if [ "$rc" -ne 0 ]; then
    if [ "$BACKUPS_READY" -eq 1 ]; then
      if [ -e "$STAGE" ]; then
        durable_publish "$STAGE" "$TXN/rejected-stage.json" absent || failed=1
      fi
      restore_snapshot "$TXN/workbook.before.json" "$WORKBOOK" || failed=1
      restore_snapshot "$TXN/ledger.before.json" "$LEDGER" || failed=1
      sha256sum -c "$TXN/pre.sha256" >/dev/null 2>&1 || failed=1
      if [ "$failed" -eq 0 ]; then
        if [ -n "$SIGNAL_NAME" ]; then
          write_status "ROLLED_BACK_SIGNAL signal=$SIGNAL_NAME exit=$rc" || failed=1
        else
          write_status "ROLLED_BACK_AUTOMATIC_FAILURE exit=$rc" || failed=1
        fi
      fi
    else
      write_status "ABORTED_BEFORE_BACKUP signal=${SIGNAL_NAME:-none} exit=$rc no_generation_started" || failed=1
    fi
    if [ "$failed" -ne 0 ]; then
      write_status "ROLLBACK_VERIFICATION_FAILED original_exit=$rc signal=${SIGNAL_NAME:-none}" 2>/dev/null || true
      rc=70
    fi
  fi
  exit "$rc"
}

on_signal() {
  SIGNAL_RC=$1
  SIGNAL_NAME=$2
  trap '' INT TERM HUP
  set +e
  if [ -n "$CHILD_PID" ] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$CHILD_PID" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$CHILD_PID" 2>/dev/null; then
      kill -KILL "$CHILD_PID" 2>/dev/null || true
    fi
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  CHILD_PID=""
  exit "$SIGNAL_RC"
}

trap 'on_signal 130 INT' INT
trap 'on_signal 143 TERM' TERM
trap 'on_signal 129 HUP' HUP
trap finalize EXIT

# Prepare complete snapshots before the generator is allowed to mutate either
# authority. Signals during this section record a safe pre-generation abort.
cp -p -- "$WORKBOOK" "$TXN/workbook.before.json.partial"
durable_publish "$TXN/workbook.before.json.partial" "$TXN/workbook.before.json" absent
cp -p -- "$LEDGER" "$TXN/ledger.before.json.partial"
durable_publish "$TXN/ledger.before.json.partial" "$TXN/ledger.before.json" absent
sha256sum "$WORKBOOK" "$LEDGER" > "$TXN/pre.sha256.partial"
durable_publish "$TXN/pre.sha256.partial" "$TXN/pre.sha256" absent
BACKUPS_READY=1

cd "$WEB_ROOT"
export SCRIPT_GENERATION_DEBUG_REJECTIONS="${SCRIPT_GENERATION_DEBUG_REJECTIONS:-1}"
export SCRIPT_GENERATION_LEDGER_PATH="$LEDGER"
GENERATOR_ARGS=(
  --conditions=react-server --import tsx scripts/generate-scripts.ts
  --company="$COMPANY" --count="$COUNT" --out="$STAGE" --append-to="$WORKBOOK"
  --supply-receipt="$TXN/supply-receipt.json"
)
if [ -n "$MAX_ATTEMPTS" ]; then
  GENERATOR_ARGS+=(--max-attempts="$MAX_ATTEMPTS")
fi
"$NODE" "${GENERATOR_ARGS[@]}" &
CHILD_PID=$!
wait "$CHILD_PID"
CHILD_PID=""

assert_regular_file "$STAGE" \
  || { echo "Generator exited successfully without a regular stage: $STAGE" >&2; exit 1; }
assert_regular_file "$TXN/supply-receipt.json" \
  || { echo "Generator exited successfully without a regular supply receipt." >&2; exit 1; }
sha256sum "$WORKBOOK" "$LEDGER" > "$TXN/post.sha256.partial"
durable_publish "$TXN/post.sha256.partial" "$TXN/post.sha256" absent
write_status "PENDING_MANUAL_REVIEW"
trap - EXIT INT TERM HUP
