#!/usr/bin/env bash
# Exercise the real replay offline against independent upstream commits.
set -euo pipefail
unset GIT_INDEX_FILE GIT_WORK_TREE GIT_DIR OVIS_OFFICIAL_MAIN
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@localhost
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@localhost
base=d3520ef18915d094b5d4d33da63fe92bf2963188
stack=.github/patch-stack
ids=(claude-input claude-input-redraw claude-input-diagnostics claude-input-notice)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tmp=$(cd "$tmp" && pwd)
git init -q "$tmp/source"
git init -q "$tmp/fork"
mkdir -p "$tmp/fork/$stack" "$tmp/fork/.github/workflows"
touch "$tmp/fork/.github/workflows/fixture"
cp "$stack"/{prepare.sh,claude-input*.patch} "$tmp/fork/$stack/"
grep '^claude-input' "$stack/series" > "$tmp/fork/$stack/series"
# Only copy the preimages. The new box parser has no preimage.
paths=$(awk '/^--- a\// {print substr($2,3)}' "$stack"/claude-input*.patch | sort -u)
git archive "$base" -- $paths | tar xf - -C "$tmp/source"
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
clean=$(git -C "$tmp/source" write-tree)
# Low four bits choose components. Bit 4 also imports the matching tests.
for mask in {0..31}; do
  git -C "$tmp/source" read-tree "$clean"
  for i in 0 1 2 3; do
    if (( mask & (1 << i) )); then
      args=(--cached)
      if (( mask < 16 )); then args+=('--exclude=*.test.ts'); fi
      git -C "$tmp/source" apply "${args[@]}" "$tmp/fork/$stack/${ids[i]}.patch"
    fi
  done
  replay || { cat "$tmp/log"; exit 1; }
  for i in 0 1 2 3; do
    expected=applied
    if (( mask & (1 << i) )); then expected=present; fi
    id=${ids[i]}
    grep -qx "${id//-/_}=$expected" "$GITHUB_OUTPUT" || { cat "$tmp/log"; exit 1; }
  done
  tree=$(sed -n 's/^tree=//p' "$GITHUB_OUTPUT")
  test -n "$tree"
  if (( mask == 0 )); then gold=$tree; fi
  if (( mask < 16 )); then
    git diff --exit-code "$gold" "$tree" -- apps ':!*.test.ts'
  else
    test "$tree" = "$gold"
  fi
done

# A fragment of a component is neither missing nor safely adopted.
git -C "$tmp/source" read-tree "$clean"
git -C "$tmp/source" apply --cached --include='*/claude-box.ts' "$tmp/fork/$stack/claude-input.patch"
if replay || grep -q '^tree=' "$GITHUB_OUTPUT"; then exit 1; fi
grep -q 'Cannot apply claude-input' "$tmp/log"
echo 'Claude input replay passed (32 combinations and one incomplete port)'
