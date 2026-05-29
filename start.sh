#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MODE="${1:-full}"
PYTHON_BIN="$SCRIPT_DIR/.venv/bin/python"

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
  WORKER_ENV_FILE="$SCRIPT_DIR/services/video-worker/.env"
  if [ -f "$WORKER_ENV_FILE" ]; then
    set -a
    . "$WORKER_ENV_FILE"
    set +a
  fi
  mkdir -p .runtime/uploads .runtime/previews .runtime/jobs .runtime/page_captures .runtime/media_library
  "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8789 &
  WORKER_PID=$!
fi

if [ "$MODE" = "full" ] || [ "$MODE" = "studio" ]; then
  cd "$SCRIPT_DIR/services/projectX"
  mkdir -p runtime/uploads runtime/page_captures runtime/page_clips runtime/reference_clips runtime/render_jobs runtime/renders runtime/tasks runtime/logs
  "$PYTHON_BIN" -m uvicorn app.main:app --host 127.0.0.1 --port 8790 &
  STUDIO_PID=$!
fi

if [ "$MODE" = "full" ] || [ "$MODE" = "web" ] || [ "$MODE" = "studio" ]; then
  cd "$SCRIPT_DIR"
  NEXT_TELEMETRY_DISABLED=1 pnpm --filter @parkourforge/web dev &
  WEB_PID=$!
fi

echo "Web:           http://localhost:3000"
echo "Video worker:  http://localhost:8789"
echo "Studio worker: http://localhost:8790"
wait
