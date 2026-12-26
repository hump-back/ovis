/** The clipboard is there only on a page with HTTPS; elsewhere a hidden field does it. */
export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* the other way */ }
  const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  field.style.cssText = "position:fixed;opacity:0";
  document.body.append(field);
  field.focus();
  field.select();
  try { return document.execCommand("copy"); } finally { field.remove(); }
}

/** For a press after which nothing shows that it was copied, as one in a menu: a line says so, or that it was not. */
export async function copyTold(text: string, what: "link" | "path" | "text"): Promise<void> {
  const done = await copy(text);
  (await import("./copied.ts").catch(() => null))?.tell(done ? what : "not");
}
