### Fixed
- A task given to a new Pi is sent by itself. Before, the new tab opened and the task waited until
  somebody wrote a first message there. `sessions.list` also gives such a Pi a `target`, so an SDK
  send can be its first message. Pi needs Ovis's current pi extension for this.
