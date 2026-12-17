#!/usr/bin/env bash
# Start the Rust filesystem bridge and the Vite dev server together.
# Use this to run the UI in a browser. For the real desktop window use `npm run app`.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! curl -sf -m 1 http://127.0.0.1:5184/api/volumes >/dev/null 2>&1; then
  echo "→ building the Rust bridge…"
  cargo build --release --manifest-path rust-core/Cargo.toml --bin finder-devserver
  ./rust-core/target/release/finder-devserver 5184 &
  BRIDGE_PID=$!
  trap 'kill "$BRIDGE_PID" 2>/dev/null || true' EXIT INT TERM
  echo "→ bridge on http://127.0.0.1:5184 (pid $BRIDGE_PID)"
else
  echo "→ using the bridge already running on :5184"
fi

npx vite
