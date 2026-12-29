#!/usr/bin/env bash
# The two independent PRs share lock evidence and the profile boundary.
# Check executable changes on the build tree, including maintainer ports
# with unrelated SHAs or omitted tests, before adding any missing part.
set -euo pipefail
stack=$(dirname "$0")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
input=${1:-apply}
case "$input" in
  status) export GIT_INDEX_FILE="$work/official"; git read-tree "${2:?missing upstream tree}" ;;
  apply|verify) : "${GIT_INDEX_FILE:?use a temporary index}" ;;
  *) exit 2 ;;
esac
runtime=(--exclude='*.test.ts' --exclude='*/agy-resume-fixture.py')
apply=(git apply --cached -C1 --ignore-space-change)
common="$stack/agy-resume-common.patch"
display="$stack/agy-resume.patch"
send="$stack/agy-resume-send.patch"
# The pinned server predates clearing() and uses a different message API.
if ! git grep --cached -qF 'export const clearing =' -- next/server/chats.ts; then
  display="$stack/agy-resume-pinned.patch"
  send="$stack/agy-resume-send-pinned.patch"
fi
present() { "${apply[@]}" --reverse --check "${runtime[@]}" "$1" 2>/dev/null; }
state() {
  if ! present "$common"; then
    if present "$display" || present "$send"; then echo partial; else echo missing; fi
  elif present "$display"; then
    if present "$send"; then echo complete; else echo display; fi
  elif present "$send"; then echo send
  else echo common
  fi
}
before=$(state)
case "$input" in
  status) echo "$before"; exit 0 ;;
  verify) [[ $before == complete ]]; exit ;;
esac
install_phase() {
  if [[ $1 != "$common" ]] && ! git cat-file -e :apps/host/agents/agy/agy-resume-fixture.py 2>/dev/null; then
    "${apply[@]}" --whitespace=error "${runtime[@]}" "$1"
  elif "${apply[@]}" --check "$1" 2>/dev/null; then
    "${apply[@]}" --whitespace=error "$1"
  else
    "${apply[@]}" --whitespace=error "${runtime[@]}" "$1"
  fi
}
case "$before" in
  complete) result=present ;;
  display) install_phase "$send"; result=send_only ;;
  send) install_phase "$display"; result=display_only ;;
  missing|common)
    if [[ $before == missing ]]; then install_phase "$common"; fi
    install_phase "$display"
    install_phase "$send"
    result=applied ;;
  partial) echo "::error::Incomplete AGY resume proof"; exit 1 ;;
esac
[[ $(state) == complete ]] || { echo "::error::Incomplete AGY resume replay"; exit 1; }
for patch in "$common" "$display" "$send"; do
  if "${apply[@]}" --check "${runtime[@]}" "$patch" 2>/dev/null; then
    echo "::error::Duplicate AGY resume patch possible"
    exit 1
  fi
done
echo "agy_resume=$result" >> "$GITHUB_OUTPUT"
echo "- agy-resume (#8637 + #8742) on build base — $result" | tee -a "$GITHUB_STEP_SUMMARY"
