### Fixed
- `ovis sdk call`, `ovis mcp` and the SDK, while they wait for an Ovis that restarts, no longer send its
  token to another program that took the port meanwhile: they first ask, without it, whether an Ovis answers.
