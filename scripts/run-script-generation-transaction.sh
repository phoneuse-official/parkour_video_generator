#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat >&2 <<'EOF'
Usage: scripts/run-script-generation-transaction.sh \
  --company=<id> --count=<n> --workbook=<path> --stage=<path> \
  --transaction-dir=<path> [--max-attempts=<n>] [--ledger=<path>] \
  [--lock=<path>] [--node=<path>]

Runs the exclusive script generator while holding the shared generation lock.
The workbook and cross-company ledger are restored on command failure, TERM,
INT, or HUP. A successful run is left in PENDING_MANUAL_REVIEW state.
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
[ ! -e "$STAGE" ] || { echo "Refusing to overwrite existing stage: $STAGE" >&2; exit 2; }
for state_file in workbook.before.json ledger.before.json pre.sha256 post.sha256 status rejected-stage.json; do
  [ ! -e "$TXN/$state_file" ] || {
    echo "Transaction directory already contains $state_file: $TXN" >&2
    exit 2
  }
done

exec 9>"$LOCK"
"$FLOCK" -x 9

SIGNAL_RC=0
SIGNAL_NAME=""
BACKUPS_READY=0
CHILD_PID=""

write_status() {
  local message=$1
  local partial="$TXN/status.$$.partial"
  printf '%s\n' "$message" > "$partial"
  mv -f -- "$partial" "$TXN/status"
}

restore_snapshot() {
  local backup=$1
  local target=$2
  local partial="$target.restore.$$"
  cp -p -- "$backup" "$partial" && mv -f -- "$partial" "$target"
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
        mv -f -- "$STAGE" "$TXN/rejected-stage.json" || failed=1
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
mv -f -- "$TXN/workbook.before.json.partial" "$TXN/workbook.before.json"
cp -p -- "$LEDGER" "$TXN/ledger.before.json.partial"
mv -f -- "$TXN/ledger.before.json.partial" "$TXN/ledger.before.json"
sha256sum "$WORKBOOK" "$LEDGER" > "$TXN/pre.sha256.partial"
mv -f -- "$TXN/pre.sha256.partial" "$TXN/pre.sha256"
BACKUPS_READY=1

cd "$WEB_ROOT"
export SCRIPT_GENERATION_DEBUG_REJECTIONS="${SCRIPT_GENERATION_DEBUG_REJECTIONS:-1}"
GENERATOR_ARGS=(
  --conditions=react-server --import tsx scripts/generate-scripts.ts
  --company="$COMPANY" --count="$COUNT" --out="$STAGE" --append-to="$WORKBOOK"
)
if [ -n "$MAX_ATTEMPTS" ]; then
  GENERATOR_ARGS+=(--max-attempts="$MAX_ATTEMPTS")
fi
"$NODE" "${GENERATOR_ARGS[@]}" &
CHILD_PID=$!
wait "$CHILD_PID"
CHILD_PID=""

[ -f "$STAGE" ] || { echo "Generator exited successfully without writing stage: $STAGE" >&2; exit 1; }
sha256sum "$WORKBOOK" "$LEDGER" > "$TXN/post.sha256.partial"
mv -f -- "$TXN/post.sha256.partial" "$TXN/post.sha256"
write_status "PENDING_MANUAL_REVIEW"
trap - EXIT INT TERM HUP
