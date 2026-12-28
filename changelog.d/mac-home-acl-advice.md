### Fixed
- When a phone app does not trust the home folder of a Mac it reaches over SSH, because of an access list
  entry for an account that no longer exists, or for a group with a space in its name, it now gives the
  command that removes the list. The command it named changed nothing. Such an entry that only allows
  reading no longer stops the connection.
