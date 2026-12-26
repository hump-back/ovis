### Changed
- Alerts held back while you use Ovis go to your phone about 10 seconds after you leave, instead of at the end of the
  five minutes. A window counts as in use only after a key, a pointer move or a touch in the last two minutes, so one
  left open on the PC no longer keeps your phone quiet.
- A finish no longer rings your phone once you opened its pane in Ovis, or used the window that shows it.
- For a browser that was off for a while, the push service keeps only the last alert of a pane, for up to four panes. The
  phone app still gets each one.
- The push service drops a finish that a device did not get within an hour.

### Fixed
- An agent's error, an ended terminal or a lost terminal that comes while a window is open is held back and then told,
  instead of never reaching your phone.
