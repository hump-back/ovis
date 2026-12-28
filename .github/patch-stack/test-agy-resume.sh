#!/usr/bin/env bash
# Offline replay against the last unpatched legacy base. No worktree or refs change.
set -euo pipefail
stack=$(dirname "$0")
base=${1:-d3520ef18915d094b5d4d33da63fe92bf2963188}
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export GIT_INDEX_FILE="$dir/index" GITHUB_OUTPUT="$dir/output" GITHUB_STEP_SUMMARY="$dir/summary"
runtime=(--exclude='*.test.ts' --exclude='*/agy-resume-fixture.py')
run() {
  : > "$GITHUB_OUTPUT"
  bash "$stack/agy-resume.sh" apply
  grep -qx "agy_resume=$1" "$GITHUB_OUTPUT"
  bash "$stack/agy-resume.sh" verify
}
unchanged() {
  local tree
  tree=$(git write-tree)
  run present
  [[ $(git write-tree) == "$tree" ]]
}
git read-tree "$base"
run applied
full=$(git write-tree)
unchanged
git read-tree "$base"
git apply --cached "$stack/agy-resume.patch"
run send_only
[[ $(git write-tree) == "$full" ]]
# A maintainer carries only the implementation, under an unrelated commit.
git read-tree "$base"
git apply --cached "${runtime[@]}" "$stack/agy-resume.patch"
run send_only
git diff --cached --exit-code "$full" -- . ':!*.test.ts' ':!*/agy-resume-fixture.py'
carried=$(git -c user.name=Fixture -c user.email=fixture@localhost commit-tree "$(git write-tree)" -p "$base" -m 'Separate PR')
[[ $(bash "$stack/agy-resume.sh" status "$carried") == complete ]]
git read-tree "$carried"
unchanged
# A newer official tree does not supply code to an older pinned build.
git read-tree "$base"
[[ $(bash "$stack/agy-resume.sh" status "$carried") == complete ]]
run applied
[[ $(git write-tree) == "$full" ]]
# A broken partial port must block publication.
git read-tree "$base"
git apply --cached --include='*/agy-resume-stream.ts' "$stack/agy-resume-send.patch"
if bash "$stack/agy-resume.sh" apply > "$dir/conflict" 2>&1; then exit 1; fi
echo 'AGY resume replay checks passed'
