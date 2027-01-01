#!/usr/bin/env bash
set -euo pipefail
mode="${1:?mode}"
case "$mode" in
  qualification) limit=2400 ;;
  measurements) limit=180 ;;
  *) exit 2 ;;
esac
root="test-results/$mode"
prefix="$mode-$GITHUB_RUN_ATTEMPT-"
mkdir -p "$root"
# Each worker must stay on its original VM until the joint A/A decision.
# Only wait for artifact publication. Never retry a measurement or use a prior attempt.
until (( SECONDS >= limit )); do
  count=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/artifacts?per_page=100" \
    --jq "[.artifacts[]|select(.expired==false and (.name|startswith(\"$prefix\")))]|length")
  if [[ "$count" == 8 ]]; then break; fi
  sleep 30
done
test "$count" == 8
gh run download "$GITHUB_RUN_ID" -R "$GITHUB_REPOSITORY" --pattern "$prefix*" --dir "$root"
for index in {1..8}; do
  target="$root/block-$index"
  if [[ "$mode" == qualification ]]; then
    mkdir "$target"
    target="$target/qualification"
  fi
  mv "$root/$prefix$index" "$target"
done
if [[ "$QUALIFY" == true ]]; then
  node scripts/workspace-blocks.mjs qualification "$root"
fi
if [[ "$mode" == measurements ]]; then
  node scripts/workspace-blocks.mjs comparison "$root"
fi
