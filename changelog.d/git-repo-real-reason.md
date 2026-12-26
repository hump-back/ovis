### Fixed
- The Pull request tab in Files and the Pull requests list ask for the GitHub CLI only when a repository can be on
  GitHub. For a repository on another host such as Gitee, one with no remote, or a folder outside git, they told you
  to install or sign in to `gh`, which would have changed nothing.
- A repository whose folder belongs to another account is now named as one git does not trust, with the command that
  makes git trust it. Changes only said "git could not compare these.", and Pull requests found no repository.
