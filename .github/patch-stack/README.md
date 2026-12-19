# Ovis patch maintenance

The fork's main branch holds the reviewed series and CI. The [workflow](https://github.com/hump-back/ovis/actions/workflows/patch-sync.yml) reads fresh ovis-sh/ovis main daily at 19:23 UTC (04:23 KST) and on manual dispatch.

    gh workflow run patch-sync.yml --ref main -R hump-back/ovis

Each run starts from upstream source and retains the fork's workflow definitions. It applies the saved diffs in series order. PRs merged into upstream main and changes already present are skipped. Closed but unmerged PRs stay in the series. The local Hermes reply indicator follows the public patches.

For changed PR heads, review the new diff against its merge base, refresh the numbered patch and head SHA in series together, then dispatch again. Resolve conflicts in the saved patches against the new base in order. Review test paths in check.sh when upstream moves suites.

Only a passing locked install, regression suites, typecheck and build can advance patched/verified. A separate runner reconstructs the tree and checks both hashes before publishing a fast-forward snapshot. A moving base or failed check leaves the previous snapshot intact. Inspect Actions for failures and schedule status. No deployment, agent access or PR branch updates occur.

The usage-source patch keeps device readings separate, distinguishes Claude quota refusals from expiry, and recognizes a Linux agy-pro wrapper with a separate ~/.agy-homes/pro home. The selector lists machines connected to the Ovis host. No provider credentials are included.

The Hermes tool patch provides a 30-second display fallback from the latest tool call in an open chat. It never sends input or changes agent controls.

The usage-labels patch reads Antigravity CLI 1.6.1+ login status for account labels.
Optional host-only tier overrides live in `$OVIS_STATE_DIR/antigravity-plans.json`
(default `~/.config/ovis`, file mode 0600). Map lowercase emails to confirmed tiers,
for example `{"user@example.com":"pro"}`. Update manually on subscription changes.
Keep real account data out of the repository.
