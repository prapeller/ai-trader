#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -m)" = x86_64 ]] || { echo "Ubuntu amd64 required"; exit 1; }

# Prefer the system toolchain. Also support dependencies staged inside the workspace.
if [[ -x "$PWD/.build/cargo/bin/cargo" ]]; then
  export CARGO_HOME="$PWD/.build/cargo" RUSTUP_HOME="$PWD/.build/rustup"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
libs="$PWD/.build/headers/usr/lib/x86_64-linux-gnu"
if [[ -d "$libs" ]]; then
  export PKG_CONFIG_PATH="$libs/pkgconfig:${PKG_CONFIG_PATH:-}"
  export LIBRARY_PATH="$libs:${LIBRARY_PATH:-}"
fi
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
if command -v uv >/dev/null; then
  if [[ ! -x .venv/bin/python ]]; then uv venv --python 3.12 .venv; fi
  uv pip install --python .venv/bin/python --require-hashes -r core/requirements.lock
else
  python3.12 -m venv .venv
  .venv/bin/python -m pip install --require-hashes -r core/requirements.lock
fi
(cd desktop && npm ci --no-audit --no-fund && npm run tauri icon mark.svg)
.venv/bin/python packaging/stage.py
(cd desktop && npm run tauri build -- --bundles deb)
.venv/bin/python packaging/release.py
