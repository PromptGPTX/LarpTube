#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  echo "[SETUP] Copying .env.example to .env..."
  cp .env.example .env
fi

if [ ! -d "node_modules" ]; then
  echo "[SETUP] Installing Node dependencies..."
  npm install
fi

if [ "${1:-}" = "test" ]; then
  if ! curl -sf http://localhost:3000/api/health >/dev/null 2>&1; then
    node server.js &
    SRV_PID=$!
    trap 'kill "$SRV_PID" >/dev/null 2>&1 || true' EXIT
    for _ in $(seq 1 30); do
      if curl -sf http://localhost:3000/api/health >/dev/null 2>&1; then break; fi
      sleep 0.5
    done
  fi
  npm test
  exit 0
fi

echo "[START] Launching LarpTube (3000: Main | 3001: Kids | 3002: Music | 3003: Studio)..."
exec node server.js
