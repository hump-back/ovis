#!/usr/bin/env bash
# Run from the fork's main checkout. Build the Git tree without executing candidate code.
set -euo pipefail
stack=.github/patch-stack
mode=${1:-}
case $mode in
  ""|--agy-only|--terminal-only) ;;
  *) echo "Usage: $0 [--agy-only|--terminal-only]" >&2; exit 2 ;;
esac
if [[ -z $mode ]]; then
  python3 -B "$stack/hermes/test_bridge.py"
  bash -n "$stack/dsh/herdr-dsh"
  python3 -B "$stack/dsh/test_install.py"
fi
upstream=ovis-sh/ovis
git fetch --quiet --no-tags --depth=1 "https://github.com/$upstream.git" refs/heads/main
base=$(git rev-parse 'FETCH_HEAD^{commit}')
echo "Upstream main $base"
echo "### Upstream \`$base\`" >>"$GITHUB_STEP_SUMMARY"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git read-tree "$base"
# Keep CI under fork control and avoid importing new upstream workflows.
git ls-files -z -- .github/workflows | git update-index -z --force-remove --stdin
git read-tree --prefix=.github/workflows/ HEAD:.github/workflows
# A public patch may be skipped after merging. Keep all local deltas last.
local_phase=false
seen=" "
while read -r id pin equivalent extra; do
  [[ $id =~ ^([0-9]+|usage-source|hermes-tool|usage-labels|agy-multi-account|dsh-host|hermes-redraw|dsh-summary|tui-model-picker|send-block-diagnostics)$ ]] || exit 1
  if [[ -n $equivalent ]]; then
    [[ ( $id =~ ^[0-9]+$ || $id == agy-multi-account || $id == tui-model-picker ) && $equivalent =~ ^[0-9a-f]{40}$ ]] || exit 1
  fi
  [[ -z $extra ]] || exit 1
  [[ $seen != *" $id "* ]] || { echo "::error::Repeated patch $id"; exit 1; }
  seen+="$id "
  if [[ $id =~ ^[0-9]+$ ]]; then
    [[ $local_phase == false && $pin =~ ^[0-9a-f]{40}$ ]] || { echo "::error::Invalid pin or order for #$id"; exit 1; }
  else
    [[ $pin == local ]] || exit 1
    local_phase=true
  fi
  patch="$stack/$id.patch"
  test -s "$patch"
  case "$mode:$id" in
    :*|--agy-only:agy-multi-account|--agy-only:usage-labels|--terminal-only:tui-model-picker|--terminal-only:send-block-diagnostics) ;;
    *) continue ;;
  esac
  if [[ -n $equivalent ]]; then
    included=$(gh api "repos/$upstream/compare/$equivalent...$base" --jq .status)
    if [[ $included == ahead || $included == identical ]]; then
      echo "- $id covered by upstream $equivalent" | tee -a "$GITHUB_STEP_SUMMARY"
      continue
    fi
  fi
  if [[ $pin != local ]]; then
    metadata=$(gh api "repos/$upstream/pulls/$id")
    if [[ $(jq -r .merged <<<"$metadata") == true ]]; then
      merge=$(jq -er .merge_commit_sha <<<"$metadata")
      included=$(gh api "repos/$upstream/compare/$merge...$base" --jq .status)
      [[ $included == ahead || $included == identical ]] || { echo "::error::Merge for #$id missing from main"; exit 1; }
      echo "- #$id merged upstream" | tee -a "$GITHUB_STEP_SUMMARY"
      continue
    fi
    [[ $(jq -er .head.sha <<<"$metadata") == "$pin" ]] || {
      echo "::error::PR #$id changed. Review and refresh the saved patch and pin."
      exit 1
    }
  fi
  # Check runtime changes even when the upstream tests differ.
  reverse_args=(--cached --reverse --check)
  case $id in
    agy-multi-account|tui-model-picker|send-block-diagnostics) reverse_args+=(--exclude='*.test.ts' --exclude='*.test.tsx') ;;
  esac
  if git apply "${reverse_args[@]}" "$patch" 2>/dev/null; then
    echo "- $id already present" | tee -a "$GITHUB_STEP_SUMMARY"
  else
    git apply --cached --whitespace=error "$patch" || { echo "::error::Cannot apply $id"; exit 1; }
    echo "- $id applied ($pin)" | tee -a "$GITHUB_STEP_SUMMARY"
  fi
done < "$stack/series"
tree=$(git write-tree)
test "$(git rev-parse "$tree:.github/workflows")" = "$(git rev-parse HEAD:.github/workflows)"
echo "tree=$tree" >>"$GITHUB_OUTPUT"
echo "base=$base" >>"$GITHUB_OUTPUT"
echo "Candidate $tree"
