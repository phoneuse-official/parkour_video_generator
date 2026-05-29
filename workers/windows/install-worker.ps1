$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $Root

Write-Host "CreatorForge Windows worker installer" -ForegroundColor Cyan
Write-Host "Project: $Root"

function Test-Cmd($Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

if (-not (Test-Cmd git)) {
  Write-Host "Git is missing. Install Git for Windows, then run this script again." -ForegroundColor Yellow
}

if (-not (Test-Cmd node)) {
  Write-Host "Node.js is missing. Install Node.js LTS, then run this script again." -ForegroundColor Yellow
}

if (-not (Test-Cmd python)) {
  Write-Host "Python is missing. Install Python 3.11/3.12 and check 'Add Python to PATH'." -ForegroundColor Yellow
}

if (-not (Test-Cmd ffmpeg)) {
  Write-Host "ffmpeg is missing. Install ffmpeg and add it to PATH." -ForegroundColor Yellow
}

if (Test-Cmd corepack) {
  corepack enable
  corepack prepare pnpm@10.24.0 --activate
}

if (Test-Cmd pnpm) {
  pnpm install
} else {
  Write-Host "pnpm is missing. Run: corepack enable" -ForegroundColor Yellow
}

if (-not (Test-Path ".venv\Scripts\python.exe")) {
  python -m venv .venv
}

& ".venv\Scripts\python.exe" -m pip install --upgrade pip
& ".venv\Scripts\python.exe" -m pip install -r requirements.txt

if (-not (Test-Path ".env.worker")) {
  Copy-Item "workers\windows\.env.worker.example" ".env.worker"
  Write-Host "Created .env.worker. Fill it before starting the worker." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Done. Start with: workers\windows\start-worker.bat" -ForegroundColor Green

