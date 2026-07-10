#!/usr/bin/env bash
# ExecStopPost fail-closed barrier for every mutating deployment phase.
# A phase writes its token-bound success receipt only after its final durable
# mutation. If it exits, is killed, or loses its SSH client before that point,
# systemd runs this script outside the phase cgroup: re-arm the public/write
# gates first, then stop every ParkourForge state consumer and writer.
set -u

lock=${PARKOURFORGE_PHASE_LOCK:-}
token=${PARKOURFORGE_PHASE_TOKEN:-}
phase=${PARKOURFORGE_PHASE_NAME:-}
receipt=${PARKOURFORGE_PHASE_RECEIPT:-}
backup=${PARKOURFORGE_PHASE_UNIT_BACKUP:-}
authorization=${PARKOURFORGE_PHASE_AUTHORIZATION:-/run/parkourforge-deploy-authorized}
guard_source=${PARKOURFORGE_PHASE_GUARD_SOURCE:-}
guard_script=${PARKOURFORGE_PHASE_GUARD_SCRIPT:-}

case "$token" in ""|*[!a-f0-9]*) exit 1 ;; esac
case "$phase" in ""|*[!a-z0-9-]*) exit 1 ;; esac
case "$receipt" in "$lock"/active/phase-*.success) ;; *) exit 1 ;; esac
[ -d "$lock" ] && [ ! -L "$lock" ] || exit 1
[ -f "$lock/token" ] && [ "$(cat "$lock/token" 2>/dev/null)" = "$token" ] || exit 1

expected=$(printf 'token=%s\nphase=%s\n' "$token" "$phase")
if [ -f "$receipt" ] && [ ! -L "$receipt" ] \
  && [ "$(cat "$receipt" 2>/dev/null)" = "$expected" ]; then
  rm -f "$authorization" 2>/dev/null || exit 1
  exit 0
fi

failed=0
mkdir -p "$lock"
touch "$lock/mutex" || failed=1
chmod 0600 "$lock/mutex" 2>/dev/null || failed=1
if command -v flock >/dev/null 2>&1; then
  exec 9>"$lock/mutex"
  flock -x 9 || failed=1
else
  failed=1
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
    systemctl daemon-reload || failed=1
  else
    failed=1
  fi
fi

units="parkourforge-render-scheduler.timer parkourforge-sqlite-backup.timer parkourforge-cleanup.timer parkourforge-production-worker.service parkourforge-render-scheduler.service parkourforge-sqlite-backup.service parkourforge-cleanup.service parkourforge-web.service parkourforge-video-worker.service parkourforge-projectx.service"
if [ -n "$backup" ] && [ -f "$backup/extra-units.txt" ]; then
  while IFS= read -r extra; do
    case "$extra" in parkourforge-*.service) units="$units $extra" ;; esac
  done < "$backup/extra-units.txt"
fi
rm -f "$authorization" 2>/dev/null || failed=1
for unit in $units; do
  systemctl stop "$unit" >/dev/null 2>&1 || true
done
for unit in $units; do
  properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID 2>/dev/null) || {
    echo "FAIL-CLOSED FINALIZER: cannot query $unit" >&2
    failed=1
    continue
  }
  load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
  active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
  main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
  if [ -z "$load_state" ] || [ -z "$active_state" ]; then
    failed=1
    continue
  fi
  case "$unit" in
    *.service) case "$main_pid" in ""|*[!0-9]*) failed=1; continue ;; esac ;;
    *.timer) main_pid=0 ;;
    *) failed=1; continue ;;
  esac
  if [ "$load_state" != not-found ] \
    && { [ "$active_state" != inactive ] && [ "$active_state" != failed ]; }; then
    systemctl kill --kill-whom=all --signal=KILL "$unit" >/dev/null 2>&1 || true
    systemctl stop "$unit" >/dev/null 2>&1 || true
    properties=$(systemctl show "$unit" -p LoadState -p ActiveState -p MainPID 2>/dev/null) || {
      failed=1
      continue
    }
    load_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "LoadState" { print $2 }')
    active_state=$(printf '%s\n' "$properties" | awk -F= '$1 == "ActiveState" { print $2 }')
    main_pid=$(printf '%s\n' "$properties" | awk -F= '$1 == "MainPID" { print $2 }')
    case "$unit" in
      *.service) case "$main_pid" in ""|*[!0-9]*) failed=1; continue ;; esac ;;
      *.timer) main_pid=0 ;;
    esac
  fi
  if [ "$load_state" != not-found ]; then
    case "$active_state:$main_pid" in inactive:0|failed:0) continue ;; esac
    echo "FAIL-CLOSED FINALIZER: $unit remains load=$load_state active=$active_state pid=$main_pid" >&2
    failed=1
  fi
done

exit "$failed"
