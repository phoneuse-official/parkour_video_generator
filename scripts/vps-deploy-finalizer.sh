#!/usr/bin/env bash
# Independent fail-closed barrier for every mutating deployment phase. systemd
# starts this script in pfdeploy-finalizer@.service through both OnSuccess and
# OnFailure, so killing the phase cgroup cannot kill its recovery process.
# A phase writes its token-bound success receipt only after its final durable
# mutation. The finalizer separately records whether it accepted that receipt
# or completed the fail-closed stop path.
set -u

lock=${PARKOURFORGE_PHASE_LOCK:-}
token=${PARKOURFORGE_PHASE_TOKEN:-}
phase=${PARKOURFORGE_PHASE_NAME:-}
receipt=${PARKOURFORGE_PHASE_RECEIPT:-}
finalizer_receipt=${PARKOURFORGE_PHASE_FINALIZER_RECEIPT:-}
backup=${PARKOURFORGE_PHASE_UNIT_BACKUP:-}
authorization=${PARKOURFORGE_PHASE_AUTHORIZATION:-/run/parkourforge-deploy-authorized}
guard_source=${PARKOURFORGE_PHASE_GUARD_SOURCE:-}
guard_script=${PARKOURFORGE_PHASE_GUARD_SCRIPT:-}

[[ "$token" =~ ^[a-f0-9]{32}$ ]] || exit 1
case "$phase" in ""|*[!a-z0-9-]*) exit 1 ;; esac
receipt_name=${receipt##*/}
[[ "$receipt_name" =~ ^phase-${phase}-([a-f0-9]{16})\.success$ ]] || exit 1
attempt=${BASH_REMATCH[1]}
[ "$receipt" = "$lock/active/phase-$phase-$attempt.success" ] || exit 1
[ "$finalizer_receipt" = "$lock/active/phase-$phase-$attempt.finalized" ] || exit 1
if [ ! -d "$lock" ] || [ -L "$lock" ]; then exit 1; fi
if [ ! -f "$lock/token" ] || [ "$(cat "$lock/token" 2>/dev/null)" != "$token" ]; then exit 1; fi

terminal_receipt_complete() {
  outcome=$(python3 - "$finalizer_receipt" "$token" "$phase" <<'PY'
import os
import stat
import sys

path, token, phase = sys.argv[1:]
try:
    metadata = os.lstat(path)
except OSError:
    raise SystemExit(1)
if not stat.S_ISREG(metadata.st_mode):
    raise SystemExit(1)
if metadata.st_uid != os.geteuid() or stat.S_IMODE(metadata.st_mode) != 0o600:
    raise SystemExit(1)
if metadata.st_size > 512:
    raise SystemExit(1)
try:
    with open(path, "rb") as handle:
        content = handle.read()
except OSError:
    raise SystemExit(1)
for candidate in ("phase-success", "fail-closed"):
    expected = f"token={token}\nphase={phase}\noutcome={candidate}\n".encode()
    if content == expected:
        print(candidate, end="")
        raise SystemExit(0)
raise SystemExit(1)
PY
  ) || return 1
  case "$outcome" in phase-success|fail-closed) return 0 ;; *) return 1 ;; esac
}

# A terminal receipt proves the original finalizer already completed its own
# authorization cleanup. Check before touching the mutex so a delayed replay
# remains side-effect free even while a newer phase holds the deploy lock.
if terminal_receipt_complete; then
  exit 0
fi

write_completion() {
  outcome="$1"
  temporary="$finalizer_receipt.$$"
  umask 077
  printf 'token=%s\nphase=%s\noutcome=%s\n' "$token" "$phase" "$outcome" > "$temporary" \
    || return 1
  chmod 0600 "$temporary" || return 1
  mv -f "$temporary" "$finalizer_receipt" || return 1
  python3 - "$(dirname "$finalizer_receipt")" <<'PY' || return 1
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY
}

failed=0
mkdir -p "$lock"
touch "$lock/mutex" || failed=1
chmod 0600 "$lock/mutex" 2>/dev/null || failed=1
if command -v flock >/dev/null 2>&1; then
  if exec 9>"$lock/mutex"; then
    flock -x -w 30 9 || failed=1
  else
    failed=1
  fi
else
  failed=1
fi

# Recheck after the lock attempt. This covers a duplicate invocation that began
# before the original finalizer atomically published its terminal receipt.
# The check is deliberately unconditional: a receipt may appear while flock is
# waiting even if the 30-second acquisition itself ultimately times out.
if terminal_receipt_complete; then
  exit 0
fi

expected=$(printf 'token=%s\nphase=%s\n' "$token" "$phase")
if [ "$failed" -eq 0 ] \
  && [ -f "$receipt" ] && [ ! -L "$receipt" ] \
  && [ "$(cat "$receipt" 2>/dev/null)" = "$expected" ] \
  && [ ! -e "$lock/recovery-required" ] \
  && [ ! -L "$lock/recovery-required" ]; then
  # Success is monotonic only before any recovery barrier exists. This check,
  # authorization cleanup and the completion rename share the same mutex as
  # recovery/cleanup. Any failure falls through to the fail-closed path.
  if rm -f "$authorization" 2>/dev/null \
    && write_completion phase-success; then
    exit 0
  fi
fi

if [ "$failed" -eq 0 ]; then
  rm -f "$lock/.write-gate."* "$lock/.recovery-required."* 2>/dev/null || failed=1
fi

# These writes are monotonic. No failure finalizer ever removes a marker.
# Atomic rename plus directory fsync keeps the barrier durable across reboot.
write_marker() {
  name="$1"; message="$2"; temporary="$lock/.${name}.$$"
  umask 077
  printf 'token=%s phase=%s result=%s at=%s\n' \
    "$token" "$phase" "$message" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$temporary" \
    || return 1
  chmod 0600 "$temporary" || return 1
  mv -f "$temporary" "$lock/$name" || return 1
}
write_marker write-gate fail-closed || failed=1
write_marker recovery-required fail-closed || failed=1
python3 - "$lock" <<'PY' || failed=1
import os, sys
descriptor = os.open(sys.argv[1], os.O_RDONLY)
try:
    os.fsync(descriptor)
finally:
    os.close(descriptor)
PY

# The prefix drop-in protects every parkourforge-*.service, including future
# dynamically named workers. During first-install failure, complete this single
# reboot barrier before attempting to stop units.
if [ -n "$guard_source" ] || [ -n "$guard_script" ]; then
  if [ -f "$guard_source" ] && [ ! -L "$guard_source" ] \
    && [ -f "$guard_script" ] && [ ! -L "$guard_script" ]; then
    install -d -m 0755 /usr/local/libexec || failed=1
    script_tmp=/usr/local/libexec/.parkourforge-deploy-guard.$$
    install -m 0755 "$guard_script" "$script_tmp" \
      && mv -f "$script_tmp" /usr/local/libexec/parkourforge-deploy-guard \
      || failed=1
    rm -f "$script_tmp" 2>/dev/null || true
    prefix_dir=/etc/systemd/system/parkourforge-.service.d
    install -d -m 0755 "$prefix_dir" || failed=1
    guard_tmp="$prefix_dir/.90-parkourforge-deploy-guard.conf.$$"
    install -m 0644 "$guard_source" "$guard_tmp" \
      && mv -f "$guard_tmp" "$prefix_dir/90-parkourforge-deploy-guard.conf" \
      || failed=1
    rm -f "$guard_tmp" 2>/dev/null || true
    timeout --kill-after=5 30 systemctl daemon-reload || failed=1
  else
    failed=1
  fi
fi

units="parkourforge-render-scheduler.timer parkourforge-topic-harvester.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-job-cache-reclaimer.timer parkourforge-production-worker.service parkourforge-exclusive-worker.service parkourforge-render-scheduler.service parkourforge-topic-harvester.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-job-cache-reclaimer.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
if [ -n "$backup" ] && [ -f "$backup/extra-units.txt" ]; then
  while IFS= read -r extra; do
    case "$extra" in parkourforge-*.service) units="$units $extra" ;; esac
  done < "$backup/extra-units.txt"
fi
# Queue every stop before waiting for any one unit. A blocked first service can
# no longer prevent the remaining writers from receiving their stop request.
rm -f "$authorization" 2>/dev/null || failed=1
for unit in $units; do
  timeout --kill-after=5 15 systemctl stop --no-block "$unit" >/dev/null 2>&1 || true
done

read_unit_state() {
  target_unit="$1"
  properties=$(timeout --kill-after=5 15 systemctl show "$target_unit" \
    -p LoadState -p ActiveState -p MainPID 2>/dev/null) || return 1
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  if [ -z "$load_state" ] || [ -z "$active_state" ]; then return 1; fi
  case "$target_unit" in
    *.service) case "$main_pid" in ""|*[!0-9]*) return 1 ;; esac ;;
    *.timer) main_pid=0 ;;
    *) return 1 ;;
  esac
}

all_stopped=0
attempt=0
while [ "$attempt" -lt 60 ]; do
  remaining=0
  query_failed=0
  for unit in $units; do
    if ! read_unit_state "$unit"; then
      echo "FAIL-CLOSED FINALIZER: cannot query $unit" >&2
      query_failed=1
      continue
    fi
    if [ "$load_state" != not-found ]; then
      case "$active_state:$main_pid" in inactive:0|failed:0) ;; *) remaining=1 ;; esac
    fi
  done
  if [ "$query_failed" -ne 0 ]; then
    failed=1
    break
  fi
  if [ "$remaining" -eq 0 ]; then
    all_stopped=1
    break
  fi
  attempt=$((attempt + 1))
  sleep 1
done

if [ "$all_stopped" -ne 1 ] && [ "$failed" -eq 0 ]; then
  for unit in $units; do
    if read_unit_state "$unit" && [ "$load_state" != not-found ]; then
      case "$active_state:$main_pid" in
        inactive:0|failed:0) ;;
        *)
          timeout --kill-after=5 15 systemctl kill --kill-whom=all --signal=KILL "$unit" \
            >/dev/null 2>&1 || true
          timeout --kill-after=5 15 systemctl stop --no-block "$unit" >/dev/null 2>&1 || true
          ;;
      esac
    fi
  done
  attempt=0
  while [ "$attempt" -lt 30 ]; do
    remaining=0
    query_failed=0
    for unit in $units; do
      if ! read_unit_state "$unit"; then query_failed=1; continue; fi
      if [ "$load_state" != not-found ]; then
        case "$active_state:$main_pid" in inactive:0|failed:0) ;; *) remaining=1 ;; esac
      fi
    done
    if [ "$query_failed" -ne 0 ]; then failed=1; break; fi
    if [ "$remaining" -eq 0 ]; then all_stopped=1; break; fi
    attempt=$((attempt + 1))
    sleep 1
  done
fi

if [ "$all_stopped" -ne 1 ]; then
  echo "FAIL-CLOSED FINALIZER: one or more ParkourForge units remain active or unproven" >&2
  failed=1
fi

if [ "$failed" -eq 0 ]; then
  write_completion fail-closed || failed=1
fi

exit "$failed"
