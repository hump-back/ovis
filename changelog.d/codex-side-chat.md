### Fixed
- Chat of a Codex with a side chat open shows the chat that is in front in the terminal, also in a
  narrow pane, while an agent works and with `--no-alt-screen`. It was empty most of that time.
- A message reaches the Codex chat it was written in. After a switch between the main chat and a side
  chat in the terminal, Ovis no longer sends it to the other one, and it no longer loses a message
  sent while Codex asks whether to archive a side chat.
