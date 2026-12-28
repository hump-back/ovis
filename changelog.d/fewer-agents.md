### Removed

- Support for Devin CLI, Gajae Code (`gjc`), Kimi Code, Muse Code, GitHub Copilot CLI, Kiro CLI, Gemini CLI and
  Command Code (`cmd`) is gone: their Chat, prompt cards, status, resume, install and sign-in rows, and the plan
  limits of Devin and Kimi. Each still runs as an ordinary terminal, and what you had set for them is ignored.
  GitHub Copilot's plan limits stay in **Settings → Usage**.
- An extension of Ovis you put into Gajae Code or Command Code yourself does nothing any more. To take it out, delete
  `~/.gjc/agent/extensions/herdr-web-ui.js` or `~/.commandcode/mods/ovis-session.ts`.
