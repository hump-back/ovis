### Fixed
- Codex on a Windows PC that this PC's herdr-core reaches takes a follow-up while it works and a reply to a
  quoted line from Chat, and an SDK `sessions.send` without a target. They were refused with "No agent is in front of
  this pane now". Once Codex has ended there, a message is no longer taken into the queue either.
- With `OVIS_CODEX_SHELL=1` on Windows, a message sent at once with a picture, an `@file`, a `$skill` or a slash
  command no longer stays in Codex's input box while Chat says it was sent.
- "Clear it and send" on a draft in Claude Code's box says why it was refused when nothing was typed, and no longer
  that the draft may have changed.
