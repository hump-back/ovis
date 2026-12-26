### Changed
- While you use a page that an agent drives in the browser panel, the agent can no longer read it, take
  a screenshot of it or follow it with a tool such as Playwright, so it does not see a password or a code
  as you type it. Until now the agent was only kept from clicking, typing and running scripts. Nor can it
  end its control or close the panel under you. Once the page is the agent's again, its tool connects anew,
  and the agent can read what you left on the page.

### Fixed
- A page in the browser panel keeps its height after a tool that an agent connected to it, and that had
  set the page's size, disconnects.
- The browser panel no longer stays on an older picture of an agent's page that changed several times at
  once, as while it scrolls, and then stopped.
- A page that an agent's tool was still opening no longer comes in place of the one you took over.
- A program that uses the SDK under a name the host cannot record, such as `My Agent`, no longer passes for
  one of your windows, which alone may use such a page or hand it back.
