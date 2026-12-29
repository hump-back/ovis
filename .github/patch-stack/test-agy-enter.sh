#!/usr/bin/env bash
# Exercise the real replay offline against independent upstream commits.
set -euo pipefail
unset GIT_INDEX_FILE GIT_WORK_TREE GIT_DIR OVIS_OFFICIAL_MAIN
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@localhost
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@localhost
# The pinned dispatcher's preimage includes the earlier local patches.
base=29d51c535d205738be5d580979e60caa37b2c293
current=e470668b713ce6050a99021f9297b708bfedaa96
stack=.github/patch-stack
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tmp=$(cd "$tmp" && pwd)
git init -q "$tmp/source"
git init -q "$tmp/fork"
mkdir -p "$tmp/fork/$stack" "$tmp/fork/.github/workflows"
touch "$tmp/fork/.github/workflows/fixture"
cp "$stack"/{prepare.sh,agy-enter*.patch} "$tmp/fork/$stack/"
grep '^agy-enter' "$stack/series" > "$tmp/fork/$stack/series"
# Use an independent commit for each combination, including runtime-only ports.
paths=$(awk '/^--- a\// {print substr($2,3)}' "$stack"/agy-enter*.patch | sort -u)
git archive "$base" -- $paths apps/web/src/components/ChatTurn.tsx | tar xf - -C "$tmp/source"
mkdir "$tmp/current"
git archive "$current" -- next/agents/agent.ts next/agents/agy/{agent,screen,screen.test}.ts next/server/{talk,talk.test}.ts | tar xf - -C "$tmp/current"
cd "$tmp/fork"
git add .
git commit -qm fork
git config url."file://$tmp/source".insteadOf https://github.com/ovis-sh/ovis.git
export GITHUB_OUTPUT="$tmp/output" GITHUB_STEP_SUMMARY="$tmp/summary"

replay() {
  local commit
  commit=$(git -C "$tmp/source" commit-tree "$(git -C "$tmp/source" write-tree)" -m port)
  git -C "$tmp/source" update-ref refs/heads/main "$commit"
  : > "$GITHUB_OUTPUT"
  OVIS_UPSTREAM_BASE="$commit" bash "$stack/prepare.sh" --chat-only >"$tmp/log" 2>&1
}

git -C "$tmp/source" add .
for layout in pinned current; do
  if [[ $layout == pinned ]]; then
    primary=agy-enter-pinned
    count=4
  else
    git -C "$tmp/source" read-tree --empty
    git -C "$tmp/source" --work-tree="$tmp/current" add next
    primary=agy-enter
    count=2
  fi
  clean=$(git -C "$tmp/source" write-tree)
  for tests in all runtime; do
    opts=(--cached)
    if [[ $tests == runtime ]]; then opts+=("--exclude=*.test.ts"); fi
    for (( mask=0; mask<count; mask++ )); do
      git -C "$tmp/source" read-tree "$clean"
      expected=applied
      legacy=applied
      if (( mask & 1 )); then
        git -C "$tmp/source" apply "${opts[@]}" "$tmp/fork/$stack/$primary.patch"
        expected=present
      fi
      if [[ $layout == current ]]; then
        legacy=retired
      elif (( mask & 2 )); then
        git -C "$tmp/source" apply "${opts[@]}" "$tmp/fork/$stack/agy-enter-legacy.patch"
        legacy=present
      fi
      replay || { cat "$tmp/log"; exit 1; }
      grep -qx "agy_enter=$expected" "$GITHUB_OUTPUT"
      grep -qx "agy_enter_legacy=$legacy" "$GITHUB_OUTPUT"
      tree=$(sed -n 's/^tree=//p' "$GITHUB_OUTPUT")
      test -n "$tree"
      if ((mask == 0)); then gold=$tree; fi
      git diff --exit-code "$gold" "$tree" -- apps next ':!*.test.ts'
    done
  done
  git -C "$tmp/source" read-tree "$clean"
  git -C "$tmp/source" apply --cached --include=next/agents/agy/screen.ts "$tmp/fork/$stack/$primary.patch"
  if replay || grep -q '^tree=' "$GITHUB_OUTPUT"; then exit 1; fi
  grep -q 'Cannot apply agy-enter' "$tmp/log"
  echo "$layout replay passed including partial port refusal"
done
