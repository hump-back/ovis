### Fixed
- "Yes, and don't ask again for these files" on a file change of Codex works from Chat where Codex
  runs on Ovis's own app server. It was refused with "The question on screen changed".
- Answering a question Codex asks while it goes on working no longer fails now and then with "The
  question on screen changed". Codex counts the seconds it has worked, and when the count moved on while
  Ovis checked which conversation the terminal shows, Ovis took it for another screen.
