#!/usr/bin/env bash
# Formal ParkourForge VPS release. Run only from a clean main checkout after
# Vercel production has accepted the same commit.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${PARKOURFORGE_VPS_SSH_KEY:-$HOME/.ssh/hetzner_parkour_worker}"
HOST="${PARKOURFORGE_VPS_HOST:-root@5.161.227.73}"
REMOTE_ROOT="${PARKOURFORGE_VPS_ROOT:-/opt/parkourforge}"
SHA="$(git -C "$ROOT" rev-parse HEAD)"
BRANCH="$(git -C "$ROOT" branch --show-current)"

if [ "$BRANCH" != "main" ] && [ "${PARKOURFORGE_ALLOW_NON_MAIN_DEPLOY:-0}" != "1" ]; then
  echo "Refusing VPS production deploy from '$BRANCH'; merge to main first." >&2
  exit 2
fi
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ]; then
  echo "Refusing VPS production deploy from a dirty tracked worktree." >&2
  exit 2
fi

echo "Checking active workloads before deploying $SHA..."
ACTIVE="$(ssh -i "$SSH_KEY" "$HOST" "curl -fsS --max-time 10 http://127.0.0.1:3000/api/command-center/overview | /opt/pf-venv/bin/python -c 'import json,sys; p=json.load(sys.stdin); w=p.get(\"workload\") or {}; o=w.get(\"overall\") or {}; q=p.get(\"queueSummary\") or {}; s=p.get(\"scheduler\") or {}; lanes=w.get(\"lanes\") or []; counts=[int(o.get(\"running\",0))+int(o.get(\"waiting\",0)), int(q.get(\"processing\",0))+int(q.get(\"queued\",0)), int(s.get(\"running\",0))+int(s.get(\"queued\",0))+int(s.get(\"paused\",0)), sum(int(x.get(\"running\",0))+int(x.get(\"waiting\",0)) for x in lanes if isinstance(x,dict)), len(p.get(\"activeProductionJobs\") or [])]; print(max(counts))'" 2>/dev/null || echo unknown)"
if [ "$ACTIVE" = "unknown" ]; then
  echo "Could not prove the VPS queue is idle; deploy aborted." >&2
  exit 3
fi
if [ "$ACTIVE" -gt 0 ] && [ "${PARKOURFORGE_DEPLOY_WITH_ACTIVE_WORK:-0}" != "1" ]; then
  echo "VPS still has $ACTIVE running/waiting items. Let them drain before restart." >&2
  exit 3
fi
ACTIVE_RENDER_PROCESSES="$(ssh -i "$SSH_KEY" "$HOST" "ps -eo args= | grep -E 'cli-render-batch|remotion([^[:alnum:]]|$).*render|(^|/)ffmpeg ' | grep -v '[g]rep -E' | wc -l" 2>/dev/null || echo unknown)"
if [ "$ACTIVE_RENDER_PROCESSES" = "unknown" ]; then
  echo "Could not inspect VPS render processes; deploy aborted." >&2
  exit 3
fi
if [ "$ACTIVE_RENDER_PROCESSES" -gt 0 ] && [ "${PARKOURFORGE_DEPLOY_WITH_ACTIVE_WORK:-0}" != "1" ]; then
  echo "VPS still has $ACTIVE_RENDER_PROCESSES active render processes. Let them finish before restart." >&2
  exit 3
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="/opt/parkourforge-backups/pre-$SHA-$STAMP.tar.gz"
ssh -i "$SSH_KEY" "$HOST" "mkdir -p /opt/parkourforge-backups && tar -C '$REMOTE_ROOT' -czf '$BACKUP' --exclude=.git --exclude=.env.local --exclude=.local --exclude=node_modules --exclude=.venv --exclude=generated --exclude='*/.runtime' --exclude=services/projectX/runtime --exclude=output --exclude=tmp ."

rollback() {
  local restore_dir="/opt/parkourforge-backups/restore-$SHA-$STAMP"
  echo "Release failed; restoring source and build backup $BACKUP" >&2
  ssh -i "$SSH_KEY" "$HOST" "rm -rf '$restore_dir' && mkdir -p '$restore_dir' && tar -C '$restore_dir' -xzf '$BACKUP' && rsync -a --delete --safe-links --exclude=.env.local --exclude=.local --exclude=node_modules --exclude=.venv --exclude=generated --exclude='*/.runtime' --exclude=services/projectX/runtime --exclude=output --exclude=tmp '$restore_dir/' '$REMOTE_ROOT/' && rm -rf '$restore_dir' && if [ -f '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.service' ]; then install -m 0644 '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.service' /etc/systemd/system/parkourforge-render-scheduler.service; fi && if [ -f '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.timer' ]; then install -m 0644 '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.timer' /etc/systemd/system/parkourforge-render-scheduler.timer; fi && systemctl daemon-reload" || true
  for unit in parkourforge-web parkourforge-production-worker parkourforge-video-worker \
              parkourforge-projectx parkourforge-render-scheduler.timer; do
    ssh -i "$SSH_KEY" "$HOST" "systemctl restart '$unit'" || true
  done
}
trap rollback ERR

PARKOURFORGE_VPS_SSH_KEY="$SSH_KEY" \
PARKOURFORGE_VPS_DEST="$HOST:$REMOTE_ROOT/" \
  "$ROOT/scripts/sync-vps.sh"

ssh -i "$SSH_KEY" "$HOST" "cd '$REMOTE_ROOT' && pnpm install --frozen-lockfile && pnpm --filter @parkourforge/web build"
ssh -i "$SSH_KEY" "$HOST" "install -m 0644 '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.service' /etc/systemd/system/parkourforge-render-scheduler.service && install -m 0644 '$REMOTE_ROOT/deploy/systemd/parkourforge-render-scheduler.timer' /etc/systemd/system/parkourforge-render-scheduler.timer && systemctl daemon-reload && systemctl enable parkourforge-render-scheduler.timer"
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ssh -i "$SSH_KEY" "$HOST" "printf '%s\n' '{\"sha\":\"$SHA\",\"builtAt\":\"$BUILT_AT\",\"syncedAt\":\"$BUILT_AT\"}' > '$REMOTE_ROOT/.release-manifest.json'"

# Restart individually. A missing optional unit must never cancel the real restarts.
restart_and_verify() {
  local unit="$1"
  ssh -i "$SSH_KEY" "$HOST" "systemctl restart '$unit'; for attempt in \$(seq 1 20); do if systemctl is-active --quiet '$unit'; then sleep 2; systemctl is-active --quiet '$unit' && exit 0; fi; sleep 1; done; systemctl status '$unit' --no-pager -l; exit 1"
}
restart_and_verify parkourforge-web
restart_and_verify parkourforge-production-worker
restart_and_verify parkourforge-video-worker
restart_and_verify parkourforge-projectx
restart_and_verify parkourforge-render-scheduler.timer
ssh -i "$SSH_KEY" "$HOST" "bash '$REMOTE_ROOT/scripts/vps-smoke.sh'"

trap - ERR
echo "VPS release $SHA is active and passed smoke. Rollback archive: $BACKUP"
