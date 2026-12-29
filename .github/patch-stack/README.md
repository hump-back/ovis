# Ovis patch maintenance

The fork's main branch holds the reviewed series and CI. The [workflow](https://github.com/hump-back/ovis/actions/workflows/patch-sync.yml) reads fresh ovis-sh/ovis main daily at 19:23 UTC (04:23 KST) and on manual dispatch.

    gh workflow run patch-sync.yml --ref main -R hump-back/ovis

Each run starts from upstream source and retains the fork's workflow definitions. It applies the saved diffs in series order. PRs merged into upstream main and changes already present are skipped. Closed but unmerged PRs stay in the series. The third column records an upstream replacement when a maintainer confirms the same change landed through another PR. The stack skips the saved diff only when that replacement is in the fetched upstream base. The numbered patches include #7120–#7124. Their reviewed changes are applied before the fork-only differences. A merged PR is skipped only after its merge commit is confirmed in the fetched main. If main moves during a run, rerun against the new base.

Keep the local patches relative to the tree **after** all numbered patches. Do not restore the old combined sidebar-menu or hermes-wait patches. When refreshing, compare the final candidate with the previous verified tree to check that local features survive. A conflict stops publication.

For changed PR heads, review the new diff against its merge base, port it to the current upstream tree, and refresh the numbered patch and head SHA in series together. Then dispatch verification again. Resolve conflicts in the saved patches against the new base in order. Review test paths in check.sh when upstream moves suites.

Only a passing locked install, regression suites, typecheck and build can advance patched/verified. A separate runner reconstructs the tree and checks both hashes before publishing a fast-forward snapshot. A moving base or failed check leaves the previous snapshot intact. Inspect Actions for failures and schedule status. No deployment, agent access or PR branch updates occur.

The usage-source patch keeps device readings separate, avoids local fallback on remote failure and clarifies Claude usage renewal. The selector lists machines connected to the Ovis host. No provider credentials are included.

The Hermes tool patch provides a 90-second display fallback from the latest tool call in an open chat. It never sends input or changes agent controls.

The agy-multi-account patch reads the default CLI profile and discovers additional profiles under `~/.agy-homes/`.
It queries each profile independently with the installed AGY CLI. Exact upstream implementation matches skip the local patch even when upstream carries different tests. For an independently implemented equivalent, verify that it covers those profiles and add its upstream commit SHA as the third field of the `agy-multi-account` series entry. The runner verifies that the commit is included in the fetched upstream base before skipping.
The AGY verification job checks the same two AGY entries against clean upstream even when another patch blocks the full series.
The usage-labels patch remains a separate fork-only tier override.
Optional host-only tier overrides live in `$OVIS_STATE_DIR/antigravity-plans.json`
(default `~/.config/ovis`, file mode 0600). Map lowercase emails to confirmed tiers,
for example `{"user@example.com":"pro"}`. Update manually on subscription changes.
Keep real account data out of the repository.

### Hermes CLI status on Linux

The separate host plugin is maintained in `hermes/` on the fork's main branch.
It mirrors Hermes CLI program status (OSC 7501) to the title markers recognized by Herdr 0.9.5.
It preserves the original sequence and session reporting. It never forwards prompt text into titles.
The CLI must load the plugin with display.program_status enabled in a Herdr terminal.
Already running CLIs keep their loaded version until they are closed normally.

Run `python3 -B test_bridge.py` from this folder's hermes subdirectory before staging a change.
The daily verification runs the same checks. The verified Ovis web tree does not include host plugins.
For a host install, save the unmodified integration outside the plugins directory, put bridge.py
and install.py in ~/.local/share/ovis-patched/hermes-status, and install the supplied user units
in ~/.config/systemd/user. Run install.py and verify with --check. Enable the path unit to
restore the extension after a stock integration reinstall. It only recognizes the tested v5 hash.
On an unknown file, inspect the user service log and retest with the new integration before repinning.
Do not restart existing agents. To roll back, disable and stop the path unit before restoring
the original file. Code changes from the fork require verification on the target before rollout.

### Linux DSH
Set OVIS_DSH_ENTRY to the absolute Node entry file for a source build. Only a live verified binding can retain a one-shot answer in the same shell. The cache is in memory.
Install dsh/herdr-dsh as an executable at a stable private path. Run python3 -B dsh/install.py LAUNCHER ABSOLUTE_REPORTER ABSOLUTE_ENTRY to wrap a known headless launcher. Add --check for read-only verification. The installer refuses unexpected launch lines. Re-run after replacing the launcher. CI tests the integration without contacting Herdr. Deployment stays manual.

### Hermes input redraws
The hermes-redraw patch rechecks the visible composer after 80 ms and 160 ms only for transient frames. It never repeats a write. A draft, attachment, scroll offset or unverified final screen blocks sending. Keep the Hermes input suite in check.sh.

### DSH work rows
The dsh-summary patch renders the description from the call, falling back to command or file targets. DSH tests cover malformed arguments and patch targets.

### TUI model picker and send refusals

The `tui-model-picker` patch retains the terminal action for the same pane and agent while model controls reload.
The stack skips it when the runtime diff is already present. For an independently implemented equivalent, verify the
terminal action survives session changes and failed reads, then pin its upstream commit in the third field of the
`tui-model-picker` entry in `series`. The stack verifies that the pinned commit is included in the fetched base.

The separate `send-block-diagnostics` patch stays in the stack and must carry the refusal labels forward when the
host code moves. It adds code-owned `check` values to `submit.refused` for regular and Send now refusals. It does
not write message text, drafts, pane IDs, or session data to the log. It does not change any refusal conditions.
The terminal verification job checks both patches even when an unrelated patch blocks the full series.

### Large AGY histories and pane switching

Keep the following changes independent so that upstream can absorb each one separately.

- `agy-resume local pr:8637` tracks [#8637](https://github.com/ovis-sh/ovis/pull/8637) through `5026e116de28c598fb68637bc46d6ceb514a7716`. The first patch recovers read-only history. The second proves the foreground stream before sending, including SQLite idle periods, and retains the latest page. No machine-specific recovery pins are included.
- Check the actual build tree independently of the official main status. A complete runtime match skips both patches even for a squash or another PR with different tests. A display-only match applies only the second phase. Reversing both runtime phases in a scratch index verifies the result. Conflicting partial ports stop publication for review. The old client still needs its backport while pinned to a base without these changes.
- Run `bash .github/patch-stack/test-agy-resume.sh` with the compatible base available locally. Check both chat and full lanes, including Qwen's adjacent import and reader. The Linux tests use temporary PTYs and fixture processes.
- `agy-paged` reads recent history through a read-only SQLite companion on native Linux x64 builds. While [#8405](https://github.com/ovis-sh/ovis/pull/8405) is pending, keep `bin/ovis-agy-reader` with the source-built server. The local patch needs a C compiler, sqlite3.h and libsqlite3.so.0.
- The `pr:8405` entry retires the local patch once GitHub reports a merge and that merge commit is in the fetched main. It also recognizes the submitted reader and its wiring if maintainers bring the change in through another PR. The native check then verifies the reader embedded in the Linux x64 server, uses the SQLite static library to build a matching test executable, and runs the paging tests against it. Builds without the helper still use the snapshot reader.
- The local patch includes the repeat and compact checkpoint fixes from the #8405 review. If main first adopts the original reader, apply only those fixes until main also contains them. The chat check exercises both regressions with the helper and with the snapshot reader.
- `host-discovery-limit` bounds background TUI discovery to six concurrent probes and a shared ten-second budget. A server switch cancels queued probes.
- `claude-process-reuse` shares process information within one pane check. The checks before and after reading remain separate. Missing evidence requires a fresh lookup.

The `verify-chat` job checks these patches against upstream on their own. The combined job repeats the checks with all fork changes. Both verify the Linux server and its reader while the local reader implementation is in use.

The stack tests for all runtime hunks before applying a patch, independently of upstream test filenames. A partially applied patch that conflicts stops publication. For a different implementation, verify equivalent behavior and record its full upstream commit SHA as the third field of that patch's `local` line. The next run checks ancestry before skipping it. When replacing the reader, update the native checks for the new implementation as well. A verified branch update does not deploy a server.

### Chat fixes from the source builds

The remaining chat changes run on clean upstream in the chat lane and again after
the numbered and local patches in the full lane. No public PR head is needed to
keep a local entry alive.

| Group | Independent entries |
| --- | --- |
| Claude preview | `claude-shell-preview`, `claude-background-notice` |
| Antigravity native narration | `agy-native-summary` |
| Delivery and retention | `agy-delivery-proof`, `pane-delivery-scope`, `submit-timing`, `transcript-retention`, `web-cache`, `web-reopen` |
| Antigravity queue | `agy-model-label`, `agy-tab-echo` |
| Antigravity completion and request failures | `agy-task-cards`, `agy-policy-card` |
| Native tool descriptions | `claude-work-description`, `codex-tool-description`, `hermes-code-summary` |
| Claude delivery during a background completion | `claude-background-send` |
| Qwen chat history, command catalog and attachments | `qwen-chat-parity` |

Keep pane scope before optional timing, and delivery proof before tab reconciliation.
The timing and AGY diagnostics are off by default. The native narration patch
uses supplied text and keeps the existing fallback when there is none.
The AGY request card groups native retry failures within the affected turn. A successful
retry clears the failure, and a safety label requires a provider-reported policy reason.
Command and subagent cards reuse recorded titles and durations. The Claude recovery patch
requires the same pasted input and foreground target before sending its one commit key.
Qwen parity runs in the full stack after the saved 0.5.19 Qwen patch. It also runs in the chat-only lane when
the base already carries Qwen’s transcript reader. The saved legacy Qwen patch stays with this stack while #7109 targets the new client.

The index check ignores test hunks and tolerates changes around the implementation.
A matching runtime is marked present. A different upstream implementation can be
marked equivalent with its reviewed upstream SHA in column three, subject to the
same ancestry check as paging. For Ovis #7731's known group filter the stack
selects only the missing three-dot variant. A different unreviewed group filter
or an incomplete conflicting update stops publication. The final tree must still
contain every detected or replayed runtime change.

The workflow pins official main once per run and uses that commit for every
verification lane and publication. Official main removed the earlier web client
in #8599. While this stack still contains patches for that client, the workflow
uses the last tested legacy baseline when it detects the removal, and states
that choice in the run summary. The publish job still reconstructs and
compares the verified tree and checks that the fork's main is current.

Before publishing a revision, run prepare.sh in a disposable clone with
GITHUB_OUTPUT and GITHUB_STEP_SUMMARY pointing to new files, first with
`--chat-only` and then without a filter. Check both trees using the scripts
from the fork as in patch-sync.yml. Replaying against either already-patched
source or its implementation without test edits should not add code. Keep
diagnostics separate when upstream replaces the behavior they measure.

### Claude input checks

The chat and full builds track four independent patches. `claude-input` handles
narrow titled boxes across draft, preview and dialog detection.
`claude-input-redraw` rechecks a stable grey suggestion after a resize.
`claude-input-diagnostics` labels the kind of evidence without recording text.
`claude-input-notice` describes an unconfirmed empty box in the legacy client.

Replay checks the runtime hunks on the selected build base, regardless of
PR number, commit ID or test changes. Keep missing components even when
another has landed. Inspect any conflicts before refreshing a patch. For a
reviewed rewrite, use the equivalent commit column in the series. The full
run also reports coverage on official main. A removed legacy client there
does not retire the notice from a build which still contains that client.

With the unpatched legacy base available locally, run
`bash .github/patch-stack/test-claude-input.sh` from the repository root.
It runs prepare.sh against local Git fixtures for all 16 combinations of
runtime changes with and without test edits, plus a conflicting fragment.

### AGY Enter after resume

The full and chat builds carry #8745 as `agy-enter`. The current server and
the pinned server have different agent registrations and test fixtures.
Replay selects the matching variant and checks its runtime hunks again in
the combined tree. The full run also reports `agy_enter_official` separately
from coverage on the actual build base. A squash or a maintainer's independent
port can satisfy the check even when the submitted PR stays open.

The older web client uses a separate dispatcher. `agy-enter-legacy` checks
short, single-line pastes in an idle, previously empty AGY prompt and keeps
the conversation and input ledger checks. First messages, working queues
and folded input keep their existing handling. The dispatcher patch retires
with that client or when its runtime changes are present. Review partial or
rewritten ports before updating the series.

Run `bash .github/patch-stack/test-agy-enter.sh` from the repository root
with the two fixture revisions named in the script available locally. This
exercises the real replay on independent commits with and without test
changes and checks that incomplete ports stop publication.
