### Removed
- **Settings → Alerts → Also send to** is gone: Ovis no longer posts alerts to ntfy, Slack, Discord, Telegram or an
  address of your own. Alerts on phones and in browsers stay as they were, so turn them on there if you relied on it.
  The address or bot token you saved is no longer read or sent; to erase it, delete `alert-webhook.json` in the state
  folder (`~/.config/ovis`, or `~/.config/herdr-web-ui` on an older install).
