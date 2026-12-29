#!/usr/bin/env bash
# Recreate independent maintainer ports on temporary indexes without moving any refs.
set -euo pipefail
stack=$(dirname "$0")
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export GIT_INDEX_FILE="$dir/index" GITHUB_OUTPUT="$dir/output" GITHUB_STEP_SUMMARY="$dir/summary"
run() {
  : > "$GITHUB_OUTPUT"
  bash "$stack/agy-resume.sh" apply
  grep -qx "agy_resume=$1" "$GITHUB_OUTPUT"
  bash "$stack/agy-resume.sh" verify
}
for base in "${1:-d3520ef18915d094b5d4d33da63fe92bf2963188}" "${2:-3f99613288eb3fb512f3c4855587214955b862c1}"; do
  variant=
  if ! git grep -qF 'export const clearing =' "$base" -- next/server/chats.ts; then variant=-pinned; fi
  common=$stack/agy-resume-common.patch
  display=$stack/agy-resume$variant.patch
  send=$stack/agy-resume-send$variant.patch
  git read-tree "$base"
  run applied
  full=$(git write-tree)
  for tests in all runtime; do
    opts=(--cached)
    if [[ $tests == runtime ]]; then opts+=('--exclude=*.test.ts' '--exclude=*/agy-resume-fixture.py'); fi
    for mask in 1 2 3; do
      git read-tree "$base"
      git apply "${opts[@]}" "$common"
      if (( mask & 1 )); then git apply "${opts[@]}" "$display"; fi
      if (( mask & 2 )); then git apply "${opts[@]}" "$send"; fi
      carried=$(git -c user.name=Fixture -c user.email=fixture@localhost commit-tree "$(git write-tree)" -p "$base" -m 'Separate PR')
      case "$mask" in
        1) state=display; result=send_only ;;
        2) state=send; result=display_only ;;
        3) state=complete; result=present ;;
      esac
      [[ $(bash "$stack/agy-resume.sh" status "$carried") == "$state" ]]
      run "$result"
      git diff --cached --exit-code "$full" -- . ':!*.test.ts' ':!*/agy-resume-fixture.py'
      tree=$(git write-tree)
      run present
      [[ $(git write-tree) == "$tree" ]]
    done
  done
  git read-tree "$base"
  [[ $(bash "$stack/agy-resume.sh" status "$carried") == complete ]]
  run applied
  [[ $(git write-tree) == "$full" ]]
  git read-tree "$base"
  git apply --cached --include='*/agy-resume-stream.ts' "$send"
  if bash "$stack/agy-resume.sh" apply > "$dir/conflict" 2>&1; then exit 1; fi
  echo "AGY resume replay checks passed for $base"
done
