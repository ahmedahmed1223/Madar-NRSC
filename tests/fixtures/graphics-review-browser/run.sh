#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
: "${MADAR_SYNTHETIC_OGRAF_RECEIPT:?Set the receipt path from the isolated OGraf fixture}"
: "${MADAR_SYNTHETIC_OGRAF_SOURCE:?Set the exact .ogs from that fixture}"
: "${MADAR_SYNTHETIC_OGRAF_BUILD:?Set the pinned OGraf build from the fixture}"
DATA_DIR=$(mktemp -d /tmp/madar89-host-e2e.XXXXXX)
export DATA_DIR
export E2E_GRAPHICS_STUDIO_REVIEW=true E2E_EXTERNAL_SERVER=true
export E2E_PORT="${E2E_PORT:-3973}" E2E_OUTPUT_DIR="${E2E_OUTPUT_DIR:-$DATA_DIR/results}"
export NODE_ENV=development HOST=127.0.0.1 PORT="$E2E_PORT" DATABASE_ENGINE=sqlite
export SEED_DEMO_DATA=true SESSION_SECRET=isolated-browser-fixture-only-0123456789abcdef COOKIE_SECURE=false
export WIRE_POLL_MINUTES=0 NOTIFY_DELIVERY_SECONDS=0 BACKUP_INTERVAL_HOURS=0
export MADAR_GRAPHICS_STUDIO_DRAFTS=true VITE_MADAR_GRAPHICS_STUDIO_DRAFTS=true
export VITE_MADAR_GRAPHICS_STUDIO_URL=http://127.0.0.1:4413/
node --import tsx tests/fixtures/graphics-review-browser/server.ts >"$DATA_DIR/server.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do
  if kill -0 "$pid" && curl -fsS --max-time 2 "http://localhost:$E2E_PORT/api/ready" >/dev/null 2>&1; then break; fi
  sleep .4
done
if ! kill -0 "$pid" || ! curl -fsS --max-time 2 "http://localhost:$E2E_PORT/api/ready" >/dev/null; then
  cat "$DATA_DIR/server.log"
  exit 1
fi
node_modules/.bin/playwright test graphics-studio-approval-pilot.spec.ts
