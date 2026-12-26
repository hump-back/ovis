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

# Even if upstream chose different test filenames, keep the shared regression suites.
for suite in "$switch" "$agy/agy.test.ts" apps/host/panes/conversation.test.ts; do test -s "$suite"; done
if [[ ${DISCOVERY_PATCH:?} == applied ]]; then test -s "$discovery"; fi
suites=("./$switch")
if [[ -s $discovery ]]; then suites+=("./$discovery"); fi
bun test "${suites[@]}"

if [[ ${AGY_PAGING_PATCH:?} != equivalent ]]; then
  # Verify the actual native source build. A missing companion silently selects the old snapshot path.
  bun scripts/build-server.ts linux-x64 "$tmp/server"
  test -x "$tmp/server/ovis-server"
  export OVIS_AGY_READER="$tmp/server/bin/ovis-agy-reader"
  test -x "$OVIS_AGY_READER"
  if [[ $AGY_PAGING_PATCH == applied ]]; then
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
