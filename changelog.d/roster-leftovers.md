### Fixed
- The next and previous workspace keys now reach a background workspace as soon as an agent in it waits for you, also
  while its PC is folded in the sidebar. They used to pass over it until something else in the list changed.
- A new tab on another PC of your account now shows its real name and state within a moment when that PC's own update
  does not come. It used to wait for that PC's next update, and the PC that serves the page was asked in its place.
- Two tabs made one right after the other no longer make the page read the whole list early.
- An agent's finished turn that you read just before the page locked now counts as read in your other browsers once
  you unlock it. It used to stay Done there when the first try to tell them had failed.
- Where a half of a split view cannot be drawn, its bar now follows the pane's title.
