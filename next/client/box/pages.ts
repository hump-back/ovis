/** `localhost` as this PC's own servers are named, on whatever port. */
const LOOPBACK = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/i;
type App = Pick<Location, "protocol" | "hostname" | "origin">;

// every word of code in a chat is asked about, and what a browser throws takes long
const read = (text: string): URL | null => { try { return text.includes(":") ? new URL(text) : null; } catch { return null; } };

/** Whether `href` is a page that a program on the PC of the text serves, and so nothing to be opened on this device as it stands. */
export function isLocalPage(href: string): boolean {
  const url = read(href);
  return url !== null && /^https?:$/.test(url.protocol) && LOOPBACK.test(url.hostname);
}

/** What somebody types for such a page: `5173`, `localhost:5173/app`, or the whole address. */
export function pageTyped(text: string): string | null {
  const typed = text.trim(), whole = /^https?:\/\//i.test(typed) ? typed : /^:?\d{1,5}(?:[/?#]|$)/.test(typed) ? `http://localhost:${typed.replace(/^:/, "")}` : `http://${typed}`;
  return isLocalPage(whole) ? read(whole)!.href : null;
}

/**
 * Where this device finds a page of the PC that gave it Ovis: under the name it reached the PC by, as `localhost` would
 * be the device itself. `framed` is false where the browser shows no such page inside this one: http in https.
 */
export function reached(href: string, app: App): { url: string; framed: boolean } | null {
  const url = read(href);
  if (!url || !isLocalPage(href)) return null;
  url.hostname = app.hostname;
  // Ovis in Ovis: its page there would be this one, with all its rights
  if (url.origin === app.origin) return null;
  return { url: url.href, framed: !(app.protocol === "https:" && url.protocol === "http:") };
}
