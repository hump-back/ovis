### Fixed
- Sending a chat message to Codex no longer flashes "A screen is still open in the terminal", and in a
  narrow window that notice no longer stays and refuses every message. Codex 0.175 and later changes
  the hint under its message box while it writes an answer and where there is little room, and Ovis
  took that for an open screen. A menu left open in the terminal still holds the message.
  (by @dudedagger42)
- A message sent while Codex writes its answer goes into Codex's own queue instead of waiting in Ovis
  for the turn to end.
