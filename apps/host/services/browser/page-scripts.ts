/**
 * Scripts that run inside the page, for an agent's control of it (browser-control.ts) and for a person who has it
 * (next-pages.ts), as source text: the host is typed without the DOM, and these see nothing of the host. Each is one
 * expression for the DevTools Protocol's Runtime.evaluate, with its arguments as JSON, and answers JSON.
 * scripts/browser-control-live.ts and scripts/browser-page-live.ts run them in a real Chrome.
 */
import { MAX_SELECTOR } from "../../../../packages/protocol/browser-control.ts";

const HELPERS = String.raw`
  // an ID that would make a selector longer than an action takes is passed over for the element's place
  const unique = (id) => ("#" + CSS.escape(id)).length <= 200 && document.querySelectorAll("#" + CSS.escape(id)).length === 1;
  const selectorOf = (element) => {
    if (element.id !== "" && unique(element.id)) return "#" + CSS.escape(element.id);
    const parts = [];
    for (let node = element; node !== null && node !== document.documentElement; node = node.parentElement) {
      if (node.id !== "" && unique(node.id)) { parts.unshift("#" + CSS.escape(node.id)); break; }
      let index = 1;
      for (let sibling = node.previousElementSibling; sibling !== null; sibling = sibling.previousElementSibling) if (sibling.tagName === node.tagName) index += 1;
      parts.unshift(node.tagName.toLowerCase() + ":nth-of-type(" + index + ")");
    }
    return parts.join(" > ");
  };
  const nameOf = (element) => {
    const button = element.type === "submit" || element.type === "button";
    const said = element.getAttribute("aria-label") ?? (element.labels && element.labels[0] ? element.labels[0].innerText : null)
      ?? (element.innerText || element.placeholder || (button ? element.value : "") || element.getAttribute("title") || element.getAttribute("alt") || "");
    return said.replace(/\s+/g, " ").trim().slice(0, 80);
  };
`;

const QUERY = "a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=''], [contenteditable=true]";

/** The page's text and the elements that can be clicked or typed into, under `selector` or the whole body. */
export const readPageScript = (selector: string | null, maxText: number, maxElements: number): string => `(() => {
  ${HELPERS}
  let root;
  try { root = ${JSON.stringify(selector)} === null ? document.body : document.querySelector(${JSON.stringify(selector)}); } catch { root = null; }
  if (root === null) return { error: "not_found" };
  const text = root.innerText ?? "";
  const shown = (element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const elements = [...root.querySelectorAll(${JSON.stringify(QUERY)})].filter(shown).map((element) => [element, selectorOf(element)])
    .filter(([, selector]) => selector.length <= ${MAX_SELECTOR}).slice(0, ${maxElements}).map(([element, selector]) => {
    const found = { selector, tag: element.tagName.toLowerCase(), name: nameOf(element) };
    const role = element.getAttribute("role"), type = element.getAttribute("type");
    if (role !== null) found.role = role;
    if (type !== null) found.type = type;
    if (element.getAttribute("href") !== null) found.href = element.href;
    return found;
  });
  return { url: location.href, title: document.title, text: text.slice(0, ${maxText}), cut: text.length > ${maxText}, elements };
})()`;

/** Where to click the element `selector` names: its centre, once scrolled into view, unless it is hidden or covered. */
export const findElementScript = (selector: string): string => `(() => {
  ${HELPERS}
  let element;
  try { element = document.querySelector(${JSON.stringify(selector)}); } catch { return { error: "not_found" }; }
  if (element === null) return { error: "not_found" };
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return { error: "hidden" };
  const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
  const top = document.elementFromPoint(x, y);
  if (top === null || (top !== element && !element.contains(top))) return { error: "covered" };
  return { x, y, name: nameOf(element) };
})()`;

/**
 * The text that is marked in the page, as a copy of it would have it: a page that writes a copy itself, as an editor does,
 * is asked for that. null where it has more than `most` characters, or stands in a frame of another site.
 */
export const markedScript = (most: number): string => `(() => {
  let view = window, at = document.activeElement;
  for (;;) {
    if (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    else if (at?.localName === "iframe" || at?.localName === "frame") {
      if (!at.contentDocument) return null;
      view = at.contentWindow;
      at = view.document.activeElement;
    } else break;
  }
  const marks = view.getSelection(), from = marks.rangeCount ? marks.getRangeAt(0).startContainer : null;
  const field = at?.localName === "input" || at?.localName === "textarea" ? at : null;
  if (field?.type === "password") return "";
  const copy = new view.ClipboardEvent("copy", { bubbles: true, cancelable: true, composed: true, clipboardData: new view.DataTransfer() });
  (field ?? (from?.nodeType === 1 ? from : from?.parentElement) ?? view.document.body).dispatchEvent(copy);
  const text = \`\${copy.defaultPrevented ? copy.clipboardData.getData("text/plain") : marks}\`;
  return text.length > ${most} ? null : text;
})()`;

/**
 * What the mouse looks like at a point of the page, as CSS names it: where the page leaves that to the browser, over text
 * that can be marked it is the one for text.
 */
export const shapeScript = (x: number, y: number): string => `(() => {
  let view = window, root = document, x = ${x}, y = ${y}, at = null;
  const shadowRoots = [];
  for (;;) {
    const hit = root.elementFromPoint(x, y);
    if (!hit || hit === at) break;
    at = hit;
    if (hit.shadowRoot) shadowRoots.push(root = hit.shadowRoot);
    else if (hit.localName === "iframe" && hit.contentDocument) {
      const { left, top } = hit.getBoundingClientRect();
      x -= left + hit.clientLeft;
      y -= top + hit.clientTop;
      view = hit.contentWindow;
      root = view.document;
    } else break;
  }
  if (!at) return "default";
  const { cursor, userSelect } = view.getComputedStyle(at), named = \`\${cursor}\`.split(",").at(-1).trim();
  if (named !== "auto") return named.length > 20 ? "default" : named;
  if (at.isContentEditable) return "text";
  const { offsetNode: node, offset: n } = view.document.caretPositionFromPoint?.(x, y, { shadowRoots }) ?? {};
  if (userSelect === "none" || node?.nodeType !== 3 || !at.contains(node)) return "default";
  const letters = view.document.createRange();
  letters.setStart(node, Math.max(0, n - 1));
  letters.setEnd(node, Math.min(node.length, n + 1));
  return [...letters.getClientRects()].some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom) ? "text" : "default";
})()`;
