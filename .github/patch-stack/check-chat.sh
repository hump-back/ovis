#!/usr/bin/env bash
# Run on the candidate checkout, with the fork's script recovered from HEAD.
set -euo pipefail
export HERDR_TEST_MODE=unit
unset OVIS_AGY_READER
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
agy=apps/host/agents/agy
discovery=apps/host/agents/omo/omo-discovery.test.ts
switch=apps/host/panes/conversation-switch-perf.test.ts

# Resumed AGY with a stale prompt, task focus changes and folded pastes.
if [[ -s $agy/agy-paste.test.ts ]]; then bun test "./$agy/agy-paste.test.ts"; fi
bun test ./next/agents/agy/screen.test.ts ./next/server/talk.test.ts -t 'AGY (paste|footer|prompt|continuation)'

# Even if upstream chose different test filenames, keep the shared regression suites.
for suite in "$switch" "$agy/agy.test.ts" apps/host/panes/conversation.test.ts; do test -s "$suite"; done
if [[ ${DISCOVERY_PATCH:?} == applied ]]; then test -s "$discovery"; fi
# Exercise resume ownership, idle reads and the last check before Enter.
for suite in "$agy/agy-store.test.ts" "$agy/agy-owner.test.ts" apps/host/core/agy-owner-gate.test.ts next/agents/agy/records.test.ts; do
  test -s "$suite"
  bun test "./$suite"
done
for suite in apps/host/panes/next-held-agy*.test.ts; do
  if [[ -s $suite ]]; then bun test "./$suite"; fi
done
suites=("./$switch")
if [[ -s $discovery ]]; then suites+=("./$discovery"); fi
bun test "${suites[@]}"

if [[ ${AGY_PAGING_PATCH:?} != equivalent ]]; then
  # Before the upstream merge we carry a separate helper. #8405 embeds it in the server.
  bun scripts/build-server.ts linux-x64 "$tmp/server"
  test -x "$tmp/server/ovis-server"
  if [[ $AGY_PAGING_PATCH == upstream_pr ]]; then
    mkdir "$tmp/reader"
    bun -e '
      import { buildAgyReader } from "./scripts/server-artifact.ts";
      import { readFileSync } from "node:fs";
      const packed = await buildAgyReader(process.argv[1]);
      if (!readFileSync(process.argv[2]).includes(readFileSync(packed))) {
        throw new Error("The Linux x64 server is missing its embedded AGY reader");
      }
    ' "$tmp/reader" "$tmp/server/ovis-server"
    export OVIS_AGY_READER="$tmp/reader/ovis-agy-reader"
  else
    export OVIS_AGY_READER="$tmp/server/bin/ovis-agy-reader"
  fi
  test -x "$OVIS_AGY_READER"
  if [[ $AGY_PAGING_PATCH == applied || $AGY_PAGING_PATCH == upstream_pr ]]; then
    test -s "$agy/native/test-reader.py"
    test -s "$agy/agy-window.test.ts"
  fi
  if [[ -s $agy/native/test-reader.py ]]; then
    python3 -B "$agy/native/test-reader.py" "$OVIS_AGY_READER"
  fi
fi
suites=("./$agy/agy.test.ts")
if [[ -s $agy/agy-window.test.ts ]]; then suites+=("./$agy/agy-window.test.ts"); fi
bun test "${suites[@]}"
bun test ./apps/host/panes/conversation.test.ts -t 'Agy native ledger through shared paging'
if [[ $AGY_PAGING_PATCH == applied || $AGY_PAGING_PATCH == upstream_pr ]]; then
  env -u OVIS_AGY_READER bun test "./$agy/agy-window.test.ts" -t 'logical AGY step|ends a bare AGY compact'
fi

# Keep the host and DOM suites in separate processes: mocked modules must not
# leak between callers. These paths also exercise the upstream fallbacks.
for suite in \
  apps/host/agents/claude/claude-preview-screen.test.ts \
  apps/host/agents/claude/claude-input.test.ts \
  apps/host/core/claude-{dialog-send,redraw-send,input-ready}.test.ts \
  apps/host/panes/prompt.test.ts \
  apps/web/src/lib/compose.test.ts \
  apps/host/agents/common/start-screen.test.ts \
  apps/host/agents/agy/agy-delivery.test.ts \
  apps/host/core/pending-agy-send-now.test.ts \
  apps/web/src/components/{ChatWork.agy,SentWaiting,ChatView.scrollInput}.test.tsx \
  apps/web/src/lib/{toolVerbs,sentWaiting,sentWaiting.rows,conversationFetch}.test.ts; do
  test -s "$suite"
  bun test "./$suite"
done
# Standalone fork suites can retire with a differently implemented equivalent.
for suite in apps/host/core/delivery-pane.test.ts apps/host/platform/submit-timing.test.ts apps/host/panes/transcript-retention.test.ts; do
  if [[ -s $suite ]]; then bun test "./$suite"; fi
done

# Native request failures, tool descriptions, guarded delivery and sent attachments.
for suite in \
  apps/host/core/pending-dispatch-seam.test.ts \
  apps/host/agents/codex/codex.test.ts \
  apps/web/src/components/ChatTurn.test.ts; do
  test -s "$suite"
  bun test "./$suite"
done
# The tool-description change is covered by Hermes row parsing.
bun test ./apps/host/agents/hermes/hermes.test.ts --test-name-pattern 'hermes message rows parsing'
if [[ -s apps/host/agents/qwen/qwen.ts ]]; then
  for suite in \
    apps/host/agents/qwen/qwen.test.ts \
    next/agents/qwen/qwen.test.ts \
    apps/host/skills/qwen.test.ts \
    apps/host/panes/conversation.test.ts; do
    if [[ -s $suite ]]; then bun test "./$suite"; fi
  done
fi
