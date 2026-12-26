### Fixed
- `ovis sdk call`, `ovis sdk follow` and `ovis mcp` in an agent's sandbox without network, such as Codex's default one,
  say at once that nothing was sent and that the command needs approval to run outside the sandbox. They waited 30
  seconds or more for a restart of Ovis that was not happening. `ovis status` says `unknown` there, not `down`.
