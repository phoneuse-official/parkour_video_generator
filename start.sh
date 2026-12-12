#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:-full}"
PYTHON_BIN="$SCRIPT_DIR/.venv/bin/python"
ROOT_ENV_FILE="$SCRIPT_DIR/.env.local"

if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="python3"
fi

WORKER_PID=""
STUDIO_PID=""
WEB_PID=""

if [ "$MODE" = "--help" ] || [ "$MODE" = "help" ]; then
  echo "Usage: ./start.sh [full|web|worker|studio]"
  exit 0
fi

if [ "$MODE" != "full" ] && [ "$MODE" != "web" ] && [ "$MODE" != "worker" ] && [ "$MODE" != "studio" ]; then
  echo "Unknown mode: $MODE"
  echo "Usage: ./start.sh [full|web|worker|studio]"
  exit 1
fi

if [ -f "$ROOT_ENV_FILE" ]; then
  set -a
  . "$ROOT_ENV_FILE"
  set +a
fi

WEB_PORT="${PORT:-3000}"
WORKER_PORT="${VIDEO_WORKER_PORT:-8789}"
STUDIO_PORT="${PROJECTX_PORT:-8790}"

if [ "$MODE" = "full" ]; then
  HARD_AD_UPLOAD_TICKET_SECRET="${HARD_AD_UPLOAD_TICKET_SECRET:-$(node -p "require('node:crypto').randomBytes(32).toString('hex')")}"
  export HARD_AD_UPLOAD_TICKET_SECRET
  export HARD_AD_UPLOAD_ALLOWED_ORIGINS="${HARD_AD_UPLOAD_ALLOWED_ORIGINS:-http://127.0.0.1:$WEB_PORT,http://localhost:$WEB_PORT}"
fi

cleanup()
{
  if [ -n "$WORKER_PID" ]; then
    kill "$WORKER_PID" 2>/dev/null || true
  fi
  if [ -n "$STUDIO_PID" ]; then
    kill "$STUDIO_PID" 2>/dev/null || true
  fi
  if [ -n "$WEB_PID" ]; then
    kill "$WEB_PID" 2>/dev/null || true
  fi
}
trap "cleanup; exit 0" INT TERM EXIT

if [ "$MODE" = "full" ] || [ "$MODE" = "worker" ]; then
  cd "$SCRIPT_DIR/services/video-worker"
  mkdir -p .runtime/uploads .runtime/previews .runtime/jobs .runtime/page_captures .runtime/media_library
  "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port "$WORKER_PORT" &
  WORKER_PID=$!
fi

if [ "$MODE" = "full" ] || [ "$MODE" = "studio" ]; then
  cd "$SCRIPT_DIR/services/projectX"
  mkdir -p runtime/uploads runtime/page_captures runtime/page_clips runtime/reference_clips runtime/render_jobs runtime/renders runtime/tasks runtime/logs
  "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port "$STUDIO_PORT" &
  STUDIO_PID=$!
fi

if [ "$MODE" = "full" ] || [ "$MODE" = "web" ] || [ "$MODE" = "studio" ]; then
  cd "$SCRIPT_DIR"
  NEXT_TELEMETRY_DISABLED=1 PORT="$WEB_PORT" pnpm --filter @parkourforge/web dev &
  WEB_PID=$!
fi

echo "Web:           http://localhost:$WEB_PORT"
echo "Video worker:  http://localhost:$WORKER_PORT"
echo "Studio worker: http://localhost:$STUDIO_PORT"
wait
