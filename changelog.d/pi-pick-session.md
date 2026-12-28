### Fixed
- A model or thinking level picked for Pi while Pi moves to another session is now refused with the
  reason: the agent in this pane changed. Before, it could say that Pi does not offer the model or
  the level. This needs Pi's Ovis extension installed again
  (`bun scripts/install-pi-integration.ts`); with the old one it works as before.
