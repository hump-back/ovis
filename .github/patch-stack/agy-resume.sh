#!/usr/bin/env bash
# #8637 can land via a maintainer branch, in two stages, with different tests.
# Inspect only the selected Git tree. Never trust the PR state or a commit title.
set -euo pipefail
stack=$(dirname "$0")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
input=${1:-apply}
if [[ $input == status ]]; then
  export GIT_INDEX_FILE="$work/official"
  git read-tree "${2:?missing upstream tree}"
fi
display=$work/display.patch
send=$work/send.patch
# Match the surrounding imports/readers on either side of the Qwen and OMO ports.
# Only context lines vary. Never edit the candidate's Qwen or OMO implementation.
held=apps/host/panes/next-held.ts
if git grep --cached -qF 'import { qwenFileKey }' -- "$held"; then
  sed 's|^ import { userHome } from "../../../packages/protocol/user-home.ts";| import { qwenFileKey } from "../../../next/agents/qwen/format.ts";|' "$stack/agy-resume.patch" > "$display"
else
  cp "$stack/agy-resume.patch" "$display"
fi
if git grep --cached -qF 'omo: (_, { folder, processes }) => omoHeldRecord(folder, processes),' -- "$held"; then
  sed 's|^   omo: (_, { folder, processes }, _kind, fresh) => omoHeldRecord(folder, processes, undefined, !fresh),|   omo: (_, { folder, processes }) => omoHeldRecord(folder, processes),|' "$stack/agy-resume-send.patch" > "$send"
else
  cp "$stack/agy-resume-send.patch" "$send"
fi
runtime=(--exclude='*.test.ts' --exclude='*/agy-resume-fixture.py')
apply=(git apply --cached -C1 --ignore-space-change)
# Send changes touch the display hunks. Peel them off a scratch index first.
state() (
  tree=$(git write-tree) || exit 1
  export GIT_INDEX_FILE="$work/probe"
  git read-tree "$tree" || exit 1
  if "${apply[@]}" --reverse "${runtime[@]}" "$send" 2>/dev/null; then
    "${apply[@]}" --reverse --check "${runtime[@]}" "$display" 2>/dev/null || { echo partial; exit 0; }
    echo complete
  elif "${apply[@]}" --reverse --check "${runtime[@]}" "$display" 2>/dev/null; then
    echo display
  else
    echo missing
  fi
)
before=$(state)
case "$input" in
  status) echo "$before"; exit 0 ;;
  verify) [[ $before == complete ]]; exit ;;
  apply) : "${GIT_INDEX_FILE:?use a temporary index}" ;;
  *) exit 2 ;;
esac
install_phase() {
  if "${apply[@]}" --check "$1" 2>/dev/null; then
    "${apply[@]}" --whitespace=error "$1"
  else
    # Upstream may omit or rename the tests. Keep runtime conflict checks strict.
    "${apply[@]}" --whitespace=error "${runtime[@]}" "$1"
  fi
}
case "$before" in
  complete) result=present ;;
  display) install_phase "$send"; result=send_only ;;
  missing) install_phase "$display"; install_phase "$send"; result=applied ;;
  partial) echo "::error::Incomplete #8637 display integration"; exit 1 ;;
esac
[[ $(state) == complete ]] || { echo "::error::Incomplete AGY resume replay"; exit 1; }
for patch in "$display" "$send"; do
  if "${apply[@]}" --check "${runtime[@]}" "$patch" 2>/dev/null; then
    echo "::error::Duplicate AGY resume patch possible"
    exit 1
  fi
done
echo "agy_resume=$result" >> "$GITHUB_OUTPUT"
echo "- agy-resume (#8637) on build base — $result" | tee -a "$GITHUB_STEP_SUMMARY"
