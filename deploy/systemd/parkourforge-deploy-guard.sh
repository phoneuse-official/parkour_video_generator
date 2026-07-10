#!/bin/sh
# Fail closed when a deploy/recovery marker survives a lost SSH session or a
# reboot.  A live deploy shell may grant itself a short-lived, boot-bound
# authorization lease in /run while it deliberately starts guarded units.
set -eu

lock=${PARKOURFORGE_DEPLOY_LOCK:-/opt/parkourforge-deploy-lock}
authorization=${PARKOURFORGE_DEPLOY_AUTHORIZATION:-/run/parkourforge-deploy-authorized}
proc_root=${PARKOURFORGE_PROC_ROOT:-/proc}
boot_id_file=${PARKOURFORGE_BOOT_ID_FILE:-$proc_root/sys/kernel/random/boot_id}
expected_uid=${PARKOURFORGE_GUARD_EXPECTED_UID:-0}

[ -d "$lock" ] && [ ! -L "$lock" ] || exit 1

if [ ! -e "$lock/transaction-active" ] \
  && [ ! -e "$lock/recovery-required" ] \
  && [ ! -e "$lock/write-gate" ] \
  && [ ! -e "$lock/activation-committed" ]; then
  exit 0
fi

[ -f "$lock/token" ] && [ ! -L "$lock/token" ] || exit 1
[ -f "$authorization" ] && [ ! -L "$authorization" ] || exit 1
authorization_metadata=$(stat -c '%u:%a' "$authorization" 2>/dev/null \
  || stat -f '%u:%Lp' "$authorization" 2>/dev/null) || exit 1
[ "$authorization_metadata" = "$expected_uid:600" ] || exit 1

pid=
start=
boot=
token=
while IFS='=' read -r key value; do
  case "$key" in
    pid) pid=$value ;;
    start) start=$value ;;
    boot) boot=$value ;;
    token) token=$value ;;
    *) exit 1 ;;
  esac
done < "$authorization"

case "$pid:$start" in
  *[!0-9:]*|:|*:) exit 1 ;;
esac
[ -n "$boot" ] && [ -n "$token" ] || exit 1
[ "$boot" = "$(cat "$boot_id_file" 2>/dev/null)" ] || exit 1
[ "$token" = "$(cat "$lock/token" 2>/dev/null)" ] || exit 1
[ -r "$proc_root/$pid/stat" ] || exit 1

# /proc/PID/stat's second field is parenthesized and may itself contain spaces.
# Strip through the final ") "; starttime is then field 20 of the remainder.
stat_line=$(cat "$proc_root/$pid/stat" 2>/dev/null) || exit 1
stat_tail=${stat_line##*) }
set -- $stat_tail
[ "$#" -ge 20 ] || exit 1
shift 19
[ "$1" = "$start" ] || exit 1

exit 0
