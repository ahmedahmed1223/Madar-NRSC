#!/usr/bin/env bash
set -euo pipefail
phase="${1:?phase}"
root="$PWD/test-results/performance"
out="$root/$phase"
mkdir -p "$out"
right="$CANDIDATE_DIR"
export MADAR_BENCH_CANDIDATE_VERSION="$CANDIDATE_VERSION" MADAR_BENCH_CANDIDATE_SHA="$CANDIDATE_SHA"
case "$phase" in
  qualification)
    right="$BASE_DIR"
    export MADAR_BENCH_CANDIDATE_VERSION="$MADAR_BENCH_BASELINE_VERSION" MADAR_BENCH_CANDIDATE_SHA="$MADAR_BENCH_BASELINE_SHA"
    ;;
  comparison)
    if [[ "$QUALIFY" == true || "$RELEASE_MODE" == true ]]; then
      node scripts/workspace-evidence.mjs qualification "$root/qualification"
      cmp "$root/qualification/host.json" "$root/host.json"
      cmp "$root/qualification/identity.json" "$root/identity.json"
    fi
    ;;
  *) exit 2;;
esac
cp "$root"/{identity,host,baseline-rebuilt}.json "$out/"
python3 - "$SERVER_CPU" "$BROWSER_CPUS" > "$out/affinity.json" <<'PY'
import json, subprocess, sys
def actual(requested):
    probe = 'import os; print(",".join(map(str, sorted(os.sched_getaffinity(0)))))'
    result = subprocess.check_output(['taskset', '-c', requested, sys.executable, '-c', probe], text=True).strip()
    if result != requested:
        raise RuntimeError('Runner CPU affinity differs from requested mask')
    return result
print(json.dumps(dict(server=actual(sys.argv[1]), browser=actual(sys.argv[2]))))
PY
export MADAR_BENCH_BASELINE_URL=http://127.0.0.1:3981 MADAR_BENCH_URL=http://127.0.0.1:3982
pids=()
start_servers() {
  local stage="$1" port dir
  for port in 3981 3982; do
    dir="$BASE_DIR"
    if [[ "$port" == 3982 ]]; then dir="$right"; fi
    (cd "$dir" && exec taskset -c "$SERVER_CPU" env E2E_PORT="$port" E2E_OFFLINE_FIXTURE_READY=true DATABASE_ENGINE=sqlite node tests/e2e/server.mjs) > "$out/$port-$stage.log" 2>&1 &
    pids+=("$!")
  done
  for port in 3981 3982; do
    for attempt in $(seq 1 60); do
      if curl --silent --fail "http://127.0.0.1:$port/api/health" >/dev/null; then break; fi
      sleep 1
    done
    curl --silent --fail "http://127.0.0.1:$port/api/health" >/dev/null
  done
  for pid in "${pids[@]}"; do kill -0 "$pid"; done
}
stop_servers() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; done
  pids=()
}
trap stop_servers EXIT
bench() { taskset -c "$BROWSER_CPUS" ./node_modules/.bin/tsx "$@"; }
bench scripts/test-workspace-login.ts | tee "$out/login-control.log"
bench scripts/test-workspace-report-ready.ts | tee "$out/report-readiness-control.log"
bench scripts/test-workspace-filter-ready.ts | tee "$out/filter-control.log"
start_servers readiness
bench scripts/test-workspace-report-servers.ts | tee "$out/report-readiness-servers.log"
stop_servers
start_servers server
MADAR_BENCH_OUTPUT="$out" bench scripts/bench-workspace-ab.ts
stop_servers
node scripts/workspace-evidence.mjs "$phase" "$out"
