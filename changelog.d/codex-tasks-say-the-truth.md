### Changed
- An agent that gives work to Codex hears at once when this Ovis cannot hand it over (on Herdr, on
  Windows, or on herdr-core without `OVIS_CODEX_SHELL=1`), and no tab opens. Before, a Codex tab
  opened that could never get its task.

### Fixed
- A new Claude Code that opens with a question on Herdr, such as its offer to make auto mode the
  default, no longer fails its task. The task waits until you answered, then sends itself.
- `ovis sdk follow` no longer tells an agent to open a second tab when a task could not be sent to
  the first one. It names the next step in that same tab.
- The `ovis-workspace` skill and its guides say where a tab's name is, use an agent in their
  examples that can take a task, and say what each refusal of a task means.
