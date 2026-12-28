### Changed
- An agent that clicks a point of a page (`browser.click` with `x` and `y`) is told to take a new screenshot
  when the page has another size than its last one had.

### Fixed
- What you press or type on a page that an agent drives reaches it at once, also while another page is on its
  way there, and no longer gets stuck for up to half a minute as that one comes.
- A page that draws the same picture again and again, as some that wait or blink do, takes less of the
  processor while an agent drives it.
