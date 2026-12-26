### Fixed
- A queued message no longer goes into a turn that has only just begun. When Ovis heard late that the turn before had
  ended, it could take that for the end of the new turn and send the next message at once. Ovis now asks Herdr again
  before the next message goes out.
