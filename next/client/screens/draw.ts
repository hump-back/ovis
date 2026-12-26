/** So far a mouse goes before a press becomes a drag, and so near to an end of what scrolls it draws that along. */
const SLOP = 6, EDGE = 28, STEP = 8;

/** Where one of several goes: before another one of them, or behind the `last` that is shown of all. */
export interface There { before: HTMLElement | undefined; last: HTMLElement }
/** `one` goes to the place that `place` names among its `peers`: undefined where it stands there. */
export function goes(one: HTMLElement, peers: readonly HTMLElement[], last: HTMLElement | undefined, place: number): There | undefined {
  const from = peers.indexOf(one);
  return !last || from < 0 || place < 0 || place > peers.length || place === from || place === from + 1 ? undefined : { before: peers[place], last };
}

/** What is drawn: `way` they stand in, what scrolls, and the `room` in which letting go counts. `peers` are asked for anew at each look. */
interface Drawing { way: "x" | "y"; scrolls: HTMLElement; room: Element; peers: () => { peers: readonly HTMLElement[]; last: HTMLElement | undefined }; put: (there: There) => void }

/**
 * `one`, on which the button of a mouse was pressed, is drawn to another place among its peers once the mouse goes. It
 * has `data-drawn` meanwhile, and the one beside which it would come `data-line`. What this gives ends it.
 */
export function draw(press: PointerEvent, one: HTMLElement, { way, scrolls, room, peers, put }: Drawing): () => void {
  const begun = new AbortController(), held = { signal: begun.signal, capture: true };
  let x = press.clientX, y = press.clientY, frame = 0, there: There | undefined, lined: HTMLElement | undefined;
  const clear = (): void => { delete lined?.dataset["line"]; lined = undefined; };
  const ends = (): void => { begun.abort(); cancelAnimationFrame(frame); clear(); delete one.dataset["drawn"]; };
  /** Where it would go now; what scrolls moves under a mouse that rests at its end. */
  const aim = (): void => {
    const { left, right, top, bottom } = scrolls.getBoundingClientRect(), all = room.getBoundingClientRect(), over = one.isConnected && x > all.left - EDGE && x < all.right + EDGE && y > all.top - EDGE && y < all.bottom + EDGE;
    const [at, from, to] = way === "x" ? [x, left, right] : [y, top, bottom], step = at < from + EDGE ? -STEP : at > to - EDGE ? STEP : 0;
    if (over && step) { if (way === "x") scrolls.scrollLeft += step; else scrolls.scrollTop += step; }
    const now = peers();
    there = over ? goes(one, now.peers, now.last, now.peers.filter((peer) => { const box = peer.getBoundingClientRect(); return (way === "x" ? box.x + box.width / 2 : box.y + box.height / 2) < at; }).length) : undefined;
  };
  const look = (): void => {
    aim();
    clear();
    if (there) { lined = there.before ?? there.last; lined.dataset["line"] = there.before ? "before" : "after"; }
    frame = requestAnimationFrame(look);
  };
  window.addEventListener("pointermove", (move) => {
    ({ clientX: x, clientY: y } = move);
    if (frame || Math.hypot(x - press.clientX, y - press.clientY) < SLOP) return;
    one.dataset["drawn"] = "";
    // also over the page of somebody else, in a box beside the pane
    scrolls.setPointerCapture(press.pointerId);
    // whatever becomes of it, what is pressed is not opened as well
    const none = (click: Event): void => { click.preventDefault(); click.stopPropagation(); }, pressed = (): void => removeEventListener("click", none, true);
    addEventListener("click", none, true);
    for (const over of ["pointerup", "pointercancel"]) addEventListener(over, () => setTimeout(pressed), { once: true, capture: true });
    look();
  }, held);
  window.addEventListener("pointerup", () => {
    ends();
    if (!frame) return;
    aim();
    if (there) put(there);
  }, held);
  // of the window, and not of the field that had the focus
  for (const over of ["pointercancel", "blur"]) addEventListener(over, ({ type, target }) => { if (type !== "blur" || target === window) ends(); }, held);
  window.addEventListener("keydown", (event) => { if (frame && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); ends(); } }, held);
  return ends;
}
