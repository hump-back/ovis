### Fixed
- In the phone apps, SSH connects again to a PC whose home folder is on an NFSv4 drive, as on many
  clusters. The apps refused it even when the folder was yours alone.
- When a phone app does refuse a PC's home folder, it names the command that helps there: for the
  permissions, for a Mac's access list, or one that shows who owns the folder. It no longer advises
  `chmod g-w,o-w ~` where that changes nothing.
