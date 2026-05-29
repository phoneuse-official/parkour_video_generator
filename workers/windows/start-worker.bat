@echo off
setlocal

cd /d "%~dp0\..\.."

if not exist ".env.worker" (
  echo Missing .env.worker
  echo Copy workers\windows\.env.worker.example to .env.worker and fill CREATORFORGE_API_BASE / CREATORFORGE_WORKER_TOKEN.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo Missing .venv. Run workers\windows\install-worker.ps1 first.
  pause
  exit /b 1
)

".venv\Scripts\python.exe" "workers\windows\worker.py"

pause

