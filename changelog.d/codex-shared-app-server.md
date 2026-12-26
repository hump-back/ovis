### Fixed
- Chat finds the conversation of a Codex tab started with `codex --remote` on an app server of the same
  PC, also when several tabs share that server or were started in another folder. It often showed only
  recent terminal output. This works on Linux, and on a Mac for a server on a `unix://` address.
- Chat keeps the conversation of a Codex tab while another Codex tab is working or after you interrupted
  a turn there, as long as the last question and a reply to it are on the screen and no other open
  conversation has the same question.
