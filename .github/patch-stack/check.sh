#!/usr/bin/env bash
set -euo pipefail
export HERDR_TEST_MODE=unit
tests=(
  apps/host/agents/dsh/dsh.test.ts
  scripts/changelog-fold.test.ts
  apps/host/core/{agent-input-send,hermes-input,pending-agent-only}.test.ts
  apps/host/routes/pane-routes.test.ts
  apps/host/agents/qwen/qwen.test.ts
  next/agents/qwen/qwen.test.ts
  apps/web/src/components/{ChatView.scrollback.test.ts,ChatView.sentWaiting.test.tsx,ChatTurn.test.ts,useHermesReplyWait.test.tsx}
  apps/web/src/lib/{workBlocks,conversationStream,sentWaiting,sentWaiting.rows}.test.ts
)
for file in "${tests[@]}"; do test -s "$file" || { echo "Missing regression suite $file"; exit 1; }; done
bun test "${tests[@]}"
bun test apps/host/services/usage/usage.test.ts apps/web/src/lib/usage.hook.test.ts apps/web/src/components/SettingsAgentTopics.usage.test.tsx
bun test apps/web/src/lib/sidebarActivity.hook.test.ts apps/web/src/components/Sidebar.appLayout.test.tsx
bun run typecheck
bun run build
test -s dist/index.html
