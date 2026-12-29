#!/usr/bin/env bash
# Run from the fork's main checkout. Build the Git tree without executing candidate code.
set -euo pipefail
stack=.github/patch-stack
mode=${1:-}
case $mode in
  ""|--agy-only|--terminal-only|--chat-only) ;;
  *) echo "Usage: $0 [--agy-only|--terminal-only|--chat-only]" >&2; exit 2 ;;
esac
if [[ -z $mode ]]; then
  python3 -B "$stack/hermes/test_bridge.py"
  bash -n "$stack/dsh/herdr-dsh"
  python3 -B "$stack/dsh/test_install.py"
fi
upstream=ovis-sh/ovis
requested_base=${OVIS_UPSTREAM_BASE:-}
if [[ -n $requested_base && ! $requested_base =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Invalid upstream commit"
  exit 1
fi
refs=("${requested_base:-refs/heads/main}")
if [[ -z $mode && -n ${OVIS_OFFICIAL_MAIN:-} && $OVIS_OFFICIAL_MAIN != "$requested_base" ]]; then
  [[ $OVIS_OFFICIAL_MAIN =~ ^[0-9a-f]{40}$ ]]
  refs+=("$OVIS_OFFICIAL_MAIN")
fi
git fetch --quiet --no-tags --depth=1 "https://github.com/$upstream.git" "${refs[@]}"
base=$(git rev-parse 'FETCH_HEAD^{commit}')
[[ -z $requested_base || $base == "$requested_base" ]]
echo "Upstream main $base"
echo "### Upstream \`$base\`" >>"$GITHUB_STEP_SUMMARY"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git read-tree "$base"
# The pinned official tree may be newer than the compatible build base.
# Report its coverage separately, never use that result to drop a backport.
official=${OVIS_OFFICIAL_MAIN:-$base}
[[ $official =~ ^[0-9a-f]{40}$ ]]
if [[ -z $mode ]]; then
  coverage=$(bash "$stack/agy-resume.sh" status "$official")
  echo "agy_resume_official=$coverage" >> "$GITHUB_OUTPUT"
  echo "- Official main \`$official\` AGY resume (#8637) — $coverage" | tee -a "$GITHUB_STEP_SUMMARY"
fi
# Keep CI under fork control and avoid importing new upstream workflows.
git ls-files -z -- .github/workflows | git update-index -z --force-remove --stdin
git read-tree --prefix=.github/workflows/ HEAD:.github/workflows
# A public patch may be skipped after merging. Keep all local deltas last.
local_phase=false
seen=" "
runtime_match=(-C1 --ignore-space-change --exclude='*.test.ts' --exclude='*.test.tsx')
: > "$temp/recheck"

# Maintainers can carry #8405 through a different PR. Check the submitted reader blobs
# and their integration in the fetched main before retiring the local copy that way.
has_8405_reader() {
  [[ $(git rev-parse -q --verify :apps/host/agents/agy/native/agy-reader.c) == a487770dcf16eec038ba97ab5b3b7331c12dc5d2 ]] &&
    [[ $(git rev-parse -q --verify :apps/host/agents/agy/agy-page-reader.ts) == 41f91a5563db475ac699d62df80db4b2f8207113 ]] &&
    git grep --cached -Fq 'readAgyPages(AGY_READER' -- apps/host/agents/agy/agy.ts &&
    git grep --cached -Fq 'reader ? [...carried, reader] : carried' -- scripts/server-artifact.ts &&
    git grep --cached -Fq 'await buildServerBinary(platform, join(staging, binaryName(platform))' -- scripts/build-server.ts
}

while read -r id pin equivalent extra; do
  chat=false
  chat_regression=false
  case $id in
    agy-paged|host-discovery-limit|claude-process-reuse|agy-resume) chat=true ;;
    claude-shell-preview|claude-background-notice|agy-native-summary|agy-delivery-proof|pane-delivery-scope|submit-timing|\
    transcript-retention|web-cache|web-reopen|agy-model-label|agy-tab-echo|\
    claude-work-description|codex-tool-description|hermes-code-summary|agy-task-cards|claude-background-send|qwen-chat-parity|agy-policy-card|\
    agy-enter|agy-enter-legacy|claude-input|claude-input-redraw|claude-input-diagnostics|claude-input-notice)
      chat=true; chat_regression=true ;;
    legacy-qwen|usage-source|hermes-tool|usage-labels|agy-multi-account|dsh-host|hermes-redraw|dsh-summary|tui-model-picker|send-block-diagnostics) ;;
    *) [[ $id =~ ^[0-9]+$ ]] || exit 1 ;;
  esac
  if [[ -n $equivalent ]]; then
    if [[ $equivalent == pr:* ]]; then
      [[ $pin == local && ( $id:$equivalent == agy-paged:pr:8405 || $id:$equivalent == agy-resume:pr:8637 ) ]] || exit 1
    else
      [[ ( $id =~ ^[0-9]+$ || $id == agy-multi-account || $id == tui-model-picker || $chat == true ) && $equivalent =~ ^[0-9a-f]{40}$ ]] || exit 1
    fi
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
    --chat-only:qwen-chat-parity) git cat-file -e :apps/host/agents/qwen/qwen.ts 2>/dev/null || continue ;;
    --chat-only:*) [[ $chat == true ]] || continue ;;
    *) continue ;;
  esac
  # Qwen inserts an import immediately after the runtime type changed by #8637.
  if [[ $id == legacy-qwen ]] && git grep --cached -Fq 'import type { AgyDisplay, Running, Runtime }' -- apps/host/panes/next-held.ts; then
    sed 's/^ import type { Running, Runtime }/ import type { AgyDisplay, Running, Runtime }/' "$patch" > "$temp/qwen.patch"
    patch="$temp/qwen.patch"
  fi
  if [[ $id == agy-resume ]]; then
    [[ $equivalent == pr:8637 ]]
    bash "$stack/agy-resume.sh" apply
    continue
  fi
  if [[ $equivalent == pr:* ]]; then
    pr=${equivalent#pr:}
    metadata=$(gh api "repos/$upstream/pulls/$pr")
    merged=$(jq -er '.merged | if type == "boolean" then tostring else error("missing merge status") end' <<<"$metadata")
    adoption=""
    if [[ $merged == true ]]; then
      merge=$(jq -er '.merge_commit_sha | select(test("^[0-9a-f]{40}$"))' <<<"$metadata")
      included=$(gh api "repos/$upstream/compare/$merge...$base" --jq .status)
      case $included in
        ahead|identical)
          adoption="upstream #$pr ($merge)"
          ;;
        behind|diverged) ;; # The fetched main may predate the merge.
        *) echo "::error::Unexpected ancestry status for #$pr: $included"; exit 1 ;;
      esac
    fi
    if [[ -z $adoption ]] && has_8405_reader; then
      adoption="the #$pr implementation in upstream main"
    fi
    if [[ -n $adoption ]]; then
      # The original reader can arrive before its review fixes. Keep only those fixes
      # until main has both, without reapplying the reader or its build changes.
      fix="$stack/agy-paged-upstream-fix.patch"
      test -s "$fix"
      if ! git apply --cached --reverse --check "${runtime_match[@]}" "$fix" 2>/dev/null; then
        git apply --cached --whitespace=error "$fix" || {
          echo "::error::Cannot apply AGY replay fixes on top of #$pr"
          exit 1
        }
        git apply --cached --reverse --check "${runtime_match[@]}" "$fix"
        echo "- agy-paged replay fixes applied on top of $adoption" | tee -a "$GITHUB_STEP_SUMMARY"
      fi
      echo "agy_paged=upstream_pr" >>"$GITHUB_OUTPUT"
      echo "- $id reader covered by $adoption" | tee -a "$GITHUB_STEP_SUMMARY"
      continue
    fi
  elif [[ -n $equivalent ]]; then
    included=$(gh api "repos/$upstream/compare/$equivalent...$base" --jq .status)
    if [[ $included == ahead || $included == identical ]]; then
      if [[ $chat == true ]]; then echo "${id//-/_}=equivalent" >> "$GITHUB_OUTPUT"; fi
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
    agy-paged|host-discovery-limit|claude-process-reuse)
      # Match implementation hunks even if surrounding lines or test fixtures moved.
      reverse_args+=(-C1 --ignore-space-change --exclude='*.test.ts' --exclude='*/test-reader.py') ;;
  esac
  # #8745 targets the current server. The pinned build has a different
  # agent registration and a second, independently shipped web dispatcher.
  # Check runtime changes, not PR numbers, merge commits or test names.
  if [[ $id == agy-enter-legacy ]] && ! git cat-file -e :apps/web/src/components/ChatTurn.tsx 2>/dev/null; then
    echo "agy_enter_legacy=retired" >> "$GITHUB_OUTPUT"
    continue
  fi
  if [[ ( $id == claude-input* || $id == agy-enter ) && -z $mode ]]; then
    # The legacy client can be pinned behind main. Never skip a required
    # backport on that tree just because the newer official tree has it.
    if [[ ! -f $temp/official ]]; then
      GIT_INDEX_FILE="$temp/official" git read-tree "$official"
    fi
    if [[ $id == claude-input-notice ]] && ! git cat-file -e "$official:apps/web/src/lib/compose.ts" 2>/dev/null; then
      coverage=legacy_client_absent
    elif GIT_INDEX_FILE="$temp/official" git apply --cached --check --reverse "${runtime_match[@]}" "$patch" 2>/dev/null; then
      coverage=present
    elif GIT_INDEX_FILE="$temp/official" git apply --cached --check "${runtime_match[@]}" "$patch" 2>/dev/null; then
      coverage=missing
    else
      coverage=review
    fi
    echo "${id//-/_}_official=$coverage" >> "$GITHUB_OUTPUT"
    echo "- $id on official main — $coverage" >> "$GITHUB_STEP_SUMMARY"
  fi
  if [[ $id == agy-enter ]]; then
    for variant in "$stack/agy-enter.patch" "$stack/agy-enter-pinned.patch"; do
      if git apply --cached --reverse --check "${runtime_match[@]}" "$variant" 2>/dev/null ||
         git apply --cached --check "$variant" 2>/dev/null; then
        patch=$variant
        break
      fi
    done
  fi
  if [[ $chat_regression == true ]]; then
    reverse_args+=("${runtime_match[@]}")
    # A reviewed upstream implementation covers grouped tool activity but misses
    # ASCII dots. Keep only the missing case. Background notices are independent.
    if [[ $id == claude-shell-preview ]]; then
      preview=$(git show :apps/host/agents/claude/claude-preview-screen.ts)
      if grep -q '^const toolGroup =' <<<"$preview"; then
        grep -Fqx '  if (toolGroup.test((rows[end] ?? "").slice(2)) && (/^[●⏺] /u.test(rows[end]!) || !rows[end - 1])) return null;' <<<"$preview" || {
          echo "::error::Unknown Claude group filter. Review the upstream implementation."
          exit 1
        }
        patch="$stack/claude-shell-ascii.patch"
        echo "- $id upstream group filter detected, checking only ASCII dots" >> "$GITHUB_STEP_SUMMARY"
      fi
    fi
    echo "$patch" >> "$temp/recheck"
  fi
  if git apply "${reverse_args[@]}" "$patch" 2>/dev/null; then
    if [[ $chat == true ]]; then echo "${id//-/_}=present" >> "$GITHUB_OUTPUT"; fi
    echo "- $id already present" | tee -a "$GITHUB_STEP_SUMMARY"
  else
    git apply --cached --whitespace=error "$patch" || { echo "::error::Cannot apply $id"; exit 1; }
    if [[ $chat == true ]]; then
      git apply "${reverse_args[@]}" "$patch" 2>/dev/null || { echo "::error::Replay check failed for $id"; exit 1; }
      # Replaying an inserted block must not succeed a second time.
      if git apply --cached --check --exclude='*.test.ts' --exclude='*.test.tsx' --exclude='*/test-reader.py' "$patch" 2>/dev/null; then
        echo "::error::Duplicate runtime changes possible for $id"
        exit 1
      fi
    fi
    if [[ $chat == true ]]; then echo "${id//-/_}=applied" >> "$GITHUB_OUTPUT"; fi
    echo "- $id applied ($pin)" | tee -a "$GITHUB_STEP_SUMMARY"
  fi
done < "$stack/series"
# Verify the final combined tree too. A later patch touching the same file must
# not undo an earlier change or prevent its detection during the next sync.
while read -r patch; do
  git apply --cached --reverse --check "${runtime_match[@]}" "$patch" 2>/dev/null || {
    echo "::error::Combined tree no longer matches $patch"
    exit 1
  }
done < "$temp/recheck"
if [[ $seen == *" agy-resume "* && ( -z $mode || $mode == --chat-only ) ]]; then
  bash "$stack/agy-resume.sh" verify
fi
tree=$(git write-tree)
test "$(git rev-parse "$tree:.github/workflows")" = "$(git rev-parse HEAD:.github/workflows)"
echo "tree=$tree" >>"$GITHUB_OUTPUT"
echo "base=$base" >>"$GITHUB_OUTPUT"
echo "Candidate $tree"
