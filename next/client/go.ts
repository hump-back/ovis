import { HOME, screenAt } from "./way.ts";

/** The screen this one was opened from, kept with its place in the browser's history: to go there is to go back, so that a phone's own back leads out and not through the list again. */
export const cameFrom = (): string | undefined => place().from;
/** `over`: how many things lie over the screen. `under`: which screen the settings lie over, `deep` how many places back that is, and `is` what has come in its place. */
const place = (): { from?: string; over?: number; under?: string; deep?: number; is?: string } => (history.state ?? {}) as object;

/** The settings lie over a screen, which stays as it is. */
const SETTINGS = `${HOME}/settings`, areSettings = (screen: string): boolean => `${screen}/`.startsWith(`${SETTINGS}/`);
/** What has come under them since they were opened over `over`, as the pane beside one that ended. */
let since: { over: string | undefined; is: string } | undefined;
/** Where they lead that are on their way out. */
let closes: string | undefined;
let opener: Element | null = null;
/** What had the keyboard when they were opened. Safari leaves it on the page when a link is pressed, and then it is that link. */
export const openedFrom = (): HTMLElement | null => opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>(`a[href="${SETTINGS}"]`);
export const isSet = (): boolean => areSettings(screenAt(location.href));
/** The screen that is drawn: the one of the address, or the one under the settings. Whoever opened them by their address has the list there. */
export function drawn(): string {
  if (!isSet()) return screenAt(location.href);
  keepSince();
  return since?.is ?? place().under ?? `${HOME}/`;
}
/** They lead back to what they lie over, past their own places in the history. */
export function closeSettings(): void {
  if (leaving || !isSet()) return;
  const to = closes = drawn(), places = (place().deep ?? 0) + overlays();
  if (places) return back(places, () => { history.replaceState({ ...history.state, over: 0 }, "", to); });
  late = undefined;
  dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
}
/** Each of their places in the history has it, for whoever loads the page again there. */
function keepSince(): void {
  const { under, is } = place();
  if (!since || since.over !== under) since = is === undefined ? undefined : { over: under, is };
  else if (is !== since.is) history.replaceState({ ...history.state, is: since.is }, "");
}
/** On the way back, which takes the browser a moment: a second click in it must not lead out of the app. */
let leaving = false;
/** It leads only from what lay over the screen to the screen. */
let uncovering = false;
/** Where somebody goes, or is led, after such a step: in the order in which it was asked for. */
const waiting: (() => void)[] = [];
/** Another page is on its way in place of these screens. */
let ending = false;
let changed = (): void => {};
/** The step that is on its way. */
let step: object | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Synthetic popstate dispatched by `miss()` so the capture handler knows it is count #1. */
let missed: Event | undefined;
/** Destination already reached by `miss()`; a real popstate arriving late at this same place must not count twice. */
let late: { screen: string; over: number } | undefined;
// whoever draws the screens may come later than the first of these; capture runs before back.ts and queued listeners
addEventListener("popstate", (event) => {
  if (event === missed) {
    missed = undefined;
  } else if (late && screenAt(location.href) === late.screen && overlays() === late.over) {
    late = undefined;
    event.stopImmediatePropagation();
    return;
  } else {
    late = undefined;
  }
  clearTimeout(timer);
  step = undefined;
  if (!leaving) alone = false;
  leaving = uncovering = false;
  if (closes || !isSet()) {
    const here = screenAt(location.href), to = closes ?? (since?.over === here ? since.is : here);
    closes = since = undefined;
    if (to !== here) history.replaceState(history.state, "", to);
  }
  changed();
}, true);

/** How many things lie over the screen that a phone's back closes first (`useBack`). */
export const overlays = (): number => place().over ?? 0;

/** So long a step takes at most where the browser does not say what became of it, as in the old client. */
const STEP_MS = 1_000;
/**
 * Where the browser does say it, a step may take longer than that: a phone that wakes, a heavy page. Who gives up sooner goes on
 * to the next screen, and the step still arrives and leads away from it. `SAID_MS` after the step is done, no popstate comes any more.
 */
const TOLD_STEP_MS = 10_000, SAID_MS = 100;
/**
 * So many of these screens' own places back. The pages that somebody followed in the box of a web page have places in the same
 * history: where the browser can, it passes them by, and else the first step goes back in that box and nobody here hears of it.
 * Then `other` leads there, and all go on as after a step.
 */
function back(places: number, other: () => void): void {
  leaving = true;
  late = undefined;
  clearTimeout(timer);
  const mine = step = {}, miss = (mayArrive = true): void => {
    if (step !== mine) return;
    clearTimeout(timer);
    other();
    if (mayArrive) late = { screen: screenAt(location.href), over: overlays() };
    dispatchEvent(missed = new PopStateEvent("popstate", { state: history.state }));
  };
  const { navigation } = window as { navigation?: { currentEntry: { index: number } | null; entries(): { key: string }[]; traverseTo(key: string): Record<"committed" | "finished", Promise<unknown>> } };
  // Safari 27.3 has a place twice in a row, by one key, once a link has opened the same page again there
  const past = navigation?.currentEntry && navigation.entries().slice(0, navigation.currentEntry.index + 1).filter(({ key }, i, all) => key !== all[i + 1]?.key);
  const to = past?.at(-1 - places);
  timer = setTimeout(miss, to ? TOLD_STEP_MS : STEP_MS);
  if (to) {
    try {
      const { committed, finished } = navigation!.traverseTo(to.key);
      committed.catch(() => miss(false));
      // Safari 27.3 can resolve committed and finished without moving or sending popstate
      finished.then(() => { setTimeout(miss, SAID_MS); }, () => miss(false));
    } catch { miss(false); }
  } else {
    history.go(-places);
  }
}

export const isLeaving = (): boolean => leaving || ending || waiting.length > 0;
/** Pushes a place for an overlay over the current screen. */
export function cover(): void {
  late = undefined;
  history.pushState({ ...history.state, over: overlays() + 1 }, "", location.href);
}
/** Takes so many of them out of the history. */
export function uncover(places: number): void {
  const over = Math.max(0, overlays() - places);
  uncovering = true;
  back(places, () => { history.replaceState({ ...history.state, over }, ""); });
}

/** Leaves these screens for another page. That takes the place of what lies over the screen: to give it back first would call the page off. */
export function exit(href: string, replace = overlays() > 0): void {
  ending = true;
  setTimeout(() => { ending = false; }, 1_000);
  if (replace) location.replace(href); else location.assign(href);
}

/** Whether the screen shown came by itself, to somebody who may type elsewhere: it takes no keyboard. */
export const cameAlone = (): boolean => alone;
let alone = false;
/** When somebody was led on together with their keyboard, whose next keys may be meant for where they were. */
export const led = { at: -Infinity };

/** Goes to a screen; with `replace` it is another face of the same place. `byItself`: nobody asked for it. `still`: whether it is to go there yet once a step that is on its way has been waited for. */
export function go(href: string, replace = false, byItself = false, still = (): boolean => true): void {
  const screen = screenAt(href), here = screenAt(location.href), set = isSet(), opens = areSettings(screen), { under, deep = 0 } = place();
  if ((leaving && !uncovering) || screen === here) return;
  if (set && !opens && !uncovering) {
    const is = drawn();
    // what lies under the settings leads on by itself, and they stay
    if (replace && screen !== is) { alone = true; since = { over: under, is: screen }; changed(); }
    if (!replace && screen === is) closeSettings();
    if (replace || screen === is) return;
  }
  // what lies over this screen goes first, and its places in the history with it
  if (!leaving && overlays()) uncover(overlays());
  if (uncovering || waiting.length) {
    // one listener for all: between two of them the browser lets the page be drawn, which would lead on by itself from where nobody is to stay
    if (!waiting.length) addEventListener("popstate", () => { for (const goes of waiting.splice(0)) goes(); }, { once: true });
    waiting.push(() => { if (still()) go(href, replace, byItself, still); });
    return;
  }
  alone = byItself;
  if (opens && !set) { since = undefined; opener = document.activeElement; }
  const next = { from: here, ...opens && { under: set ? under : here, deep: set ? deep + 1 : 1, is: since?.is } };
  if (screen === cameFrom()) return back(1, () => { if (screenAt(location.href) !== screen) history.pushState(next, "", href); });
  late = undefined;
  if (replace) history.replaceState(history.state, "", href); else history.pushState(next, "", href);
  changed();
}

/** The addresses of the PCs that somebody removes here, until the list is told that they are gone: whoever looks at one leaves it then. */
export const removed = new Set<string>();

/** A link to a screen is a plain `<a href={`${HOME}/…`}>`: it changes the address and not the page. `data-replace` replaces it. Whoever is quick presses one before the screens listen (`onNavigate`). */
addEventListener("click", (event: MouseEvent) => {
  const link = (event.target as Element).closest?.<HTMLAnchorElement>("a[href]"), leadsOut = !link?.getAttribute("href")!.startsWith(`${HOME}/`);
  if (!link || (leadsOut && (!overlays() || !link.matches("[href^='/']:not([target], [download])"))) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (leadsOut) exit(link.href); else go(link.href, link.dataset["replace"] !== undefined);
});
/** Tells of each new address, for whoever draws the screens. */
export function onNavigate(tell: () => void): () => void {
  changed = tell;
  return () => { changed = () => {}; };
}
