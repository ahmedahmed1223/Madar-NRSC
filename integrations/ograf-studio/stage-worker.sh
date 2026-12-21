#!/usr/bin/env bash
# Run at repo root on a trusted build host after npm ci. Use a fresh, empty build path.
set -euo pipefail
stage="${1:?Specify the absolute path for a new read-only renderer stage}"
studio="${2:?Specify the absolute path for a new upstream checkout}"
[[ "$stage" == /* && "$studio" == /* && ! -e "$stage" && ! -e "$studio" ]]
build=218385a1d9d8c59ca439fb5941b490b224991cc3
fixture="$PWD/tests/fixtures/ograf-certification"
mkdir -p "$studio" "$stage/node_modules"
git -C "$studio" init
git -C "$studio" fetch --depth=1 https://github.com/zerodensity/ograf-studio.git "$build"
git -C "$studio" checkout --detach FETCH_HEAD
test "$(git -C "$studio" rev-parse HEAD)" = "$build"
cp -R node_modules/{playwright,playwright-core} "$stage/node_modules/"
cp "$fixture/run.mjs" "$stage"
cp tests/fixtures/ograf-output-rehearsal/arabic-two-items.ogs "$stage/probe.ogs"
cd "$studio"
npm ci --ignore-scripts --no-audit --no-fund
npm run build --workspace @ograf-editor/ograf-runtime
cd apps/editor
mkdir madar-smoke
cp "$fixture/index.html" madar-smoke/
cp "$fixture/probe.ts.txt" madar-smoke/probe.ts
../../node_modules/.bin/vite build madar-smoke --outDir "$stage/site"
echo "$build" > "$stage/revision"
