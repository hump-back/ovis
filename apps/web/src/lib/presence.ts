import { PAGE_USE_LASTS_MS } from "../../../../packages/protocol/notify-policy.ts";

/** Whether somebody uses this page: visible, with focus, and a key or a pointer in it within PAGE_USE_LASTS_MS. The server holds back alerts meanwhile. */

const listeners = new Set<(active: boolean) => void>();
const useListeners = new Set<() => void>();
let usedAt = -Infinity;
let pointer: { readonly x: number; readonly y: number } | null = null;
let told = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let unwatch: (() => void) | null = null;

/** On screen with focus, with somebody there or nobody. */
export function pageInFront(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
}

export function pageInUse(): boolean {
  return pageInFront() && Date.now() - usedAt < PAGE_USE_LASTS_MS;
}

function update(): void {
  const active = pageInUse();
  clearTimeout(timer);
  // one timer for all keys: it looks again where a later one moved the end
  timer = active ? setTimeout(update, usedAt + PAGE_USE_LASTS_MS - Date.now()) : undefined;
  if (active === told) return;
  told = active;
  for (const listener of [...listeners]) listener(active);
}

function used(event: Event): void {
  if (event.type === "pointermove") {
    // a browser also reports a pointer that lies still, on a page that loads and where what is under it moves
    const { screenX: x, screenY: y } = event as PointerEvent;
    const moved = pointer !== null && (pointer.x !== x || pointer.y !== y);
    pointer = { x, y };
    if (!moved) return;
  }
  usedAt = Date.now();
  if (!told) update();
  if (pageInFront()) for (const listener of [...useListeners]) listener();
}

const USES = ["keydown", "pointerdown", "pointermove", "wheel"] as const;

function watch(): () => void {
  // in the capture phase: the terminal and dialogs keep keys to themselves
  for (const type of USES) window.addEventListener(type, used, { capture: true, passive: true });
  for (const type of ["focus", "blur", "pagehide"] as const) window.addEventListener(type, update);
  document.addEventListener("visibilitychange", update);
  return () => {
    for (const type of USES) window.removeEventListener(type, used, { capture: true });
    for (const type of ["focus", "blur", "pagehide"] as const) window.removeEventListener(type, update);
    document.removeEventListener("visibilitychange", update);
    clearTimeout(timer);
    told = false;
    usedAt = -Infinity;
    pointer = null;
  };
}

function unwatchIfUnheard(): void {
  if (listeners.size + useListeners.size > 0) return;
  unwatch?.();
  unwatch = null;
}

/** Runs `listener` at each key or pointer in the page, after those of `watchPageInUse` heard that it came into use by it. */
export function onPageUse(listener: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  unwatch ??= watch();
  useListeners.add(listener);
  return () => { useListeners.delete(listener); unwatchIfUnheard(); };
}

/** What a page knows of the person at it, for what it says of a finish in front (sidebarActivity.tsx). */
export const PAGE_USE = { inUse: pageInUse, onUse: onPageUse };

/** Tells `listener` whether the page is in use, now and at each change. */
export function watchPageInUse(listener: (active: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  unwatch ??= watch();
  update();
  listeners.add(listener);
  listener(told);
  return () => { listeners.delete(listener); unwatchIfUnheard(); };
}
