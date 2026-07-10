#!/usr/bin/env bash
# Provision the exact Node, pnpm, uv and Python runtime declared by a release.
# The resulting paths are content/version addressed and are never overwritten.
set -euo pipefail

SOURCE_ROOT="${1:-${PARKOURFORGE_SOURCE_ROOT:-/opt/parkourforge-current}}"
RUNTIME_ROOT="${PARKOURFORGE_RUNTIME_ROOT:-/opt/parkourforge-runtimes}"
UV_VERSION="${PARKOURFORGE_UV_VERSION:-0.11.21}"
NODE_SHA256_X64="55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742"
UV_SHA256_X64="8c88519b0ef0af9801fcdee419bbb12116bd9e6b18e162ae093c932d8b264050"

require_file() {
  if [ ! -f "$1" ]; then
    echo "Required release file is missing: $1" >&2
    exit 2
  fi
}

require_file "$SOURCE_ROOT/.node-version"
require_file "$SOURCE_ROOT/.python-version"
require_file "$SOURCE_ROOT/package.json"
require_file "$SOURCE_ROOT/uv.lock"

NODE_VERSION="$(tr -d '[:space:]' < "$SOURCE_ROOT/.node-version")"
PYTHON_VERSION="$(tr -d '[:space:]' < "$SOURCE_ROOT/.python-version")"
PNPM_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["packageManager"].split("@", 1)[1])' "$SOURCE_ROOT/package.json")"
PYTHON_LOCK_SHA="$(sha256sum "$SOURCE_ROOT/uv.lock" | awk '{print substr($1, 1, 16)}')"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    NODE_ARCH="linux-x64"
    NODE_SHA256="$NODE_SHA256_X64"
    UV_ARCH="x86_64-unknown-linux-gnu"
    UV_SHA256="$UV_SHA256_X64"
    ;;
  *)
    echo "Unsupported VPS runtime platform: $(uname -s)-$(uname -m)" >&2
    exit 2
    ;;
esac

mkdir -p "$RUNTIME_ROOT" "$SOURCE_ROOT/.runtime"
TMP="$(mktemp -d "$RUNTIME_ROOT/.provision.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

NODE_ROOT="$RUNTIME_ROOT/node/$NODE_VERSION"
if [ ! -x "$NODE_ROOT/bin/node" ]; then
  mkdir -p "$(dirname "$NODE_ROOT")" "$TMP/node"
  NODE_ARCHIVE="$TMP/node.tar.xz"
  curl --fail --location --silent --show-error \
    "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-$NODE_ARCH.tar.xz" \
    --output "$NODE_ARCHIVE"
  printf '%s  %s\n' "$NODE_SHA256" "$NODE_ARCHIVE" | sha256sum --check --status
  tar -xJf "$NODE_ARCHIVE" -C "$TMP/node" --strip-components=1
  mv "$TMP/node" "$NODE_ROOT"
fi
if [ "$($NODE_ROOT/bin/node --version)" != "v$NODE_VERSION" ]; then
  echo "Node runtime version mismatch under $NODE_ROOT" >&2
  exit 3
fi

PNPM_ROOT="$RUNTIME_ROOT/pnpm/$PNPM_VERSION"
if [ ! -x "$PNPM_ROOT/bin/pnpm" ]; then
  mkdir -p "$PNPM_ROOT"
  PATH="$NODE_ROOT/bin:$PATH" \
    "$NODE_ROOT/bin/npm" install --global --prefix "$PNPM_ROOT" "pnpm@$PNPM_VERSION"
fi
if [ "$(PATH="$NODE_ROOT/bin:$PATH" "$PNPM_ROOT/bin/pnpm" --version)" != "$PNPM_VERSION" ]; then
  echo "pnpm runtime version mismatch under $PNPM_ROOT" >&2
  exit 3
fi

UV_ROOT="$RUNTIME_ROOT/uv/$UV_VERSION"
UV_BIN="$UV_ROOT/bin/uv"
if [ ! -x "$UV_BIN" ]; then
  mkdir -p "$UV_ROOT/bin" "$TMP/uv"
  UV_ARCHIVE="$TMP/uv.tar.gz"
  curl --fail --location --silent --show-error \
    "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$UV_ARCH.tar.gz" \
    --output "$UV_ARCHIVE"
  printf '%s  %s\n' "$UV_SHA256" "$UV_ARCHIVE" | sha256sum --check --status
  tar -xzf "$UV_ARCHIVE" -C "$TMP/uv"
  install -m 0755 "$(find "$TMP/uv" -type f -name uv -print -quit)" "$UV_BIN"
  install -m 0755 "$(find "$TMP/uv" -type f -name uvx -print -quit)" "$UV_ROOT/bin/uvx"
fi
if [ "$($UV_BIN --version | awk '{print $2}')" != "$UV_VERSION" ]; then
  echo "uv runtime version mismatch under $UV_ROOT" >&2
  exit 3
fi

PYTHON_INSTALL_ROOT="$RUNTIME_ROOT/python/managed"
PYTHON_VENV="$RUNTIME_ROOT/python/venvs/$PYTHON_VERSION-$PYTHON_LOCK_SHA"
PYTHON_READY="$PYTHON_VENV/.parkourforge-ready"
mkdir -p "$PYTHON_INSTALL_ROOT" "$(dirname "$PYTHON_VENV")"
UV_PYTHON_INSTALL_DIR="$PYTHON_INSTALL_ROOT" \
  "$UV_BIN" python install "$PYTHON_VERSION"
if [ ! -f "$PYTHON_READY" ]; then
  rm -rf "$PYTHON_VENV"
  UV_PYTHON_INSTALL_DIR="$PYTHON_INSTALL_ROOT" \
    "$UV_BIN" venv --python "$PYTHON_VERSION" "$PYTHON_VENV"
  UV_PROJECT_ENVIRONMENT="$PYTHON_VENV" UV_PYTHON_INSTALL_DIR="$PYTHON_INSTALL_ROOT" \
    "$UV_BIN" sync --project "$SOURCE_ROOT" --frozen --no-dev --python "$PYTHON_VENV/bin/python"
  "$PYTHON_VENV/bin/python" -c 'import fastapi, uvicorn, cv2, numpy, PIL, requests, openpyxl'
  touch "$PYTHON_READY"
fi
if [ "$($PYTHON_VENV/bin/python -c 'import platform; print(platform.python_version())')" != "$PYTHON_VERSION" ]; then
  echo "Python runtime version mismatch under $PYTHON_VENV" >&2
  exit 3
fi
"$PYTHON_VENV/bin/python" -c 'import fastapi, uvicorn, cv2, numpy, PIL, requests, openpyxl'

rm -rf "$SOURCE_ROOT/.runtime/node-bin" "$SOURCE_ROOT/.runtime/python"
mkdir -p "$SOURCE_ROOT/.runtime/node-bin"
ln -s "$NODE_ROOT/bin/node" "$SOURCE_ROOT/.runtime/node-bin/node"
ln -s "$NODE_ROOT/bin/npm" "$SOURCE_ROOT/.runtime/node-bin/npm"
ln -s "$NODE_ROOT/bin/npx" "$SOURCE_ROOT/.runtime/node-bin/npx"
ln -s "$PNPM_ROOT/bin/pnpm" "$SOURCE_ROOT/.runtime/node-bin/pnpm"
ln -s "$PNPM_ROOT/bin/pnpx" "$SOURCE_ROOT/.runtime/node-bin/pnpx"
ln -s "$PYTHON_VENV" "$SOURCE_ROOT/.runtime/python"

printf 'node=%s pnpm=%s python=%s uv=%s python_lock=%s\n' \
  "$NODE_VERSION" "$PNPM_VERSION" "$PYTHON_VERSION" "$UV_VERSION" "$PYTHON_LOCK_SHA"
