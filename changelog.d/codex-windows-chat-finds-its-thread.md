### Fixed
- Chat shows a Codex conversation on Windows again when several Codex tabs work in one folder. It showed
  only recent terminal output, because Codex keeps the lock files of all its tabs in one background
  process and Ovis took none of them for the tab's own. When two conversations read the same on screen,
  Chat still says that it cannot tell. (by @satelite54)
- Chat also finds the Codex conversation when the answer is taller than the terminal and Codex keeps
  the question in the top row. (by @satelite54)
- Chat no longer loses the conversations of two Codex tabs in one folder while a Codex tab or a
  `codex exec` run works in another folder.
- Ovis on Windows no longer stands still for a moment each time it looks which conversation a Codex or
  Antigravity tab has open. (by @dudedagger42)
