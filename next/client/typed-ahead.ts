import { composes, MAC } from "./keys.ts";
import { touch } from "./settings.ts";
import { screenAt } from "./way.ts";

/** So long at most a menu that closes hands the keyboard on by itself. */
const CLOSES_MS = 500;
/** A Hangul syllable may go on for as long as nobody pauses: Safari does not say while one is written, and elsewhere the last one of a word stays open until another key. */
const PAUSE_MS = 1_000, SYLLABLE = /[\u3131-\u318e\uac00-\ud7a3]$/;

/** `from`: the screen it was asked for at. `leads`: the pane it is for, by its address at its PC, once that is known, and `to` the screen that shows it. */
interface Ahead { field: HTMLTextAreaElement; from: string; leads?: string; to?: string; composes: boolean; put: number; /** Who had the keyboard before. */ before: Element | null; over: AbortController; /** Somebody went on elsewhere: what was typed still goes where it was meant for, but not the keyboard. */ left: boolean; give?: () => void }
let ahead: Ahead | undefined;

function end(): void { const own = ahead; ahead = undefined; own?.over.abort(); own?.field.remove(); }

/** What a shell gets for the keys that are no text, as long as no program has asked for something else. */
const KEYS: Readonly<Record<string, string>> = { Backspace: "\x7f", Tab: "\t", Enter: "\r", Escape: "\x1b", Delete: "\x1b[3~" };
const MOVES: Readonly<Record<string, string>> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F" };

/** The key as the shell gets it. undefined: it is text, which is left to the field with what composes it, or one for the browser. */
function bytesOf({ key, keyCode, ctrlKey, altKey, shiftKey, metaKey }: KeyboardEvent): string | undefined {
  const sign = key.length === 1, held = 1 + Number(shiftKey) + 2 * Number(altKey) + 4 * Number(ctrlKey), move = MOVES[key];
  // a sign of the third level, what pastes, and what the browser has with Shift
  if (metaKey || (sign && (ctrlKey === altKey || (altKey && MAC) || (ctrlKey && (shiftKey || keyCode === 86))))) return undefined;
  if (move) return held === 1 ? `\x1b[${move}` : `\x1b[1;${held}${move}`;
  if (key === "Tab" && shiftKey) return "\x1b[Z";
  // a word, as the terminal itself does it
  if (key === "Backspace" && ctrlKey && !altKey) return "\x17";
  // a keyboard that writes another script has the letter of the key
  const letter = key > "~" ? String.fromCharCode(keyCode).toLowerCase() : key;
  const bytes = !sign ? KEYS[key] : !ctrlKey ? letter : /[@-_a-z ]/.test(letter) ? String.fromCharCode(letter.charCodeAt(0) & 31) : undefined;
  return bytes && altKey ? `\x1b${bytes}` : bytes;
}

/**
 * Takes the keyboard while a terminal is made that somebody asked for at the screen `from`. What they type went into the
 * one they looked at or to the button, which a space or Enter pressed once more. The field is out of sight, and what
 * is typed there is mended by the shell itself.
 */
export function typeAhead(from: string): void {
  end();
  const field = document.createElement("textarea"), over = new AbortController(), { signal } = over, before = document.activeElement;
  const own: Ahead = ahead = { field, from, composes: false, put: 0, before, over, left: false };
  field.className = "fixed size-px opacity-0";
  // the keyboard of a touch screen stays if it is there, and else none comes
  field.inputMode = before instanceof HTMLTextAreaElement ? before.inputMode : "none";
  for (const [name, value] of [["autocapitalize", "none"], ["autocorrect", "off"], ["spellcheck", "false"]] as const) field.setAttribute(name, value);
  // where the keys end that are no text. Safari deletes within a syllable first and tells of the key afterwards, or the other way round
  let keysEnd = 0, pressed = false, deleted = false;
  field.addEventListener("keydown", (event) => {
    const late = deleted && event.key === "Backspace";
    deleted = false;
    if (composes(event)) { pressed = true; return; }
    if (late) return event.preventDefault();
    const keys = bytesOf(event);
    pressed = keys === "\x7f" && field.value.length > keysEnd;
    if (keys === undefined || pressed) return;
    event.preventDefault();
    field.setRangeText(keys, field.selectionStart, field.selectionEnd, "end");
    keysEnd = field.value.length;
  });
  field.addEventListener("keyup", () => { pressed = false; });
  // of a second space soon after the first a Mac makes a full stop and a space, in the place of the first: the shell gets the two that were pressed
  field.addEventListener("beforeinput", (event) => {
    const { value, selectionStart, selectionEnd } = field;
    if (!MAC || touch || event.data !== ". " || !/^\s$/.test(value.slice(selectionStart, selectionEnd))) return;
    event.preventDefault();
    field.setRangeText(" ", selectionEnd, selectionEnd, "end");
  });
  // each line of it would be a command at once, that nobody has seen there
  field.addEventListener("paste", (event) => { if (/[\r\n]/.test(event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault(); });
  field.addEventListener("compositionstart", () => { own.composes = true; });
  field.addEventListener("compositionend", () => { own.composes = false; });
  field.addEventListener("input", (event) => { own.put = performance.now(); deleted = !pressed && (event as InputEvent).inputType === "deleteContentBackward"; pressed = false; });
  // whoever presses or clicks something since may go elsewhere with it. Before that it is the menu this was chosen in, which
  // hands the keyboard back to where it was; and a window that comes to the front again gives it back here
  const began = performance.now();
  let used = false;
  for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, () => { used = true; }, { capture: true, signal });
  field.addEventListener("blur", () => {
    if (ahead !== own || !document.hasFocus()) return;
    if (!used && performance.now() - began <= CLOSES_MS) return queueMicrotask(() => { if (ahead === own) { own.before = document.activeElement; field.focus({ preventScroll: true }); } });
    if (own.leads === undefined) return end();
    own.left = true;
    own.give?.();
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
}

/** No terminal comes of what was asked for at `from`, or not to where somebody is now. What was typed goes nowhere, and who has typed nothing has the keyboard where it was. */
export function letGo(from: string): void {
  if (ahead?.from !== from || ahead.leads !== undefined) return;
  const { before, field } = ahead, back = field.value === "" && document.activeElement === field;
  end();
  if (back) (before as HTMLElement | null)?.focus({ preventScroll: true });
}

/** `pane` is the one that was asked for at `from`, shown at the screen `to`. Whether it may have the keyboard: somebody may type elsewhere by now. */
export function leadTo(pane: string, from: string, to: string): boolean {
  if (ahead?.from === from) Object.assign(ahead, { leads: pane, to });
  return ahead !== undefined || !document.activeElement?.matches("input, textarea, [contenteditable]");
}
export const typesAhead = (pane: string): boolean => ahead?.leads === pane;

/** Its terminal is not drawn any more: it may have ended before anybody could type in it. */
export function leave(pane: string): void { if (typesAhead(pane) && ahead?.to !== screenAt(location.href)) end(); }

/** Gives what was typed to the terminal, and the keyboard with it unless somebody has left with that, once that is `ready` and no word is in the middle of being written: it would come apart. Until then it can be called off. */
export function handOver(ready: () => boolean, take: (typed: string, keyboard: boolean) => void): () => void {
  const own = ahead!, { field } = own;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const give = (): void => {
    if (ahead !== own) return;
    if (!ready() || !own.left && (SYLLABLE.test(field.value) ? performance.now() - own.put < PAUSE_MS : own.composes)) { timer = setTimeout(give, 50); return; }
    ahead = undefined;
    own.over.abort();
    take(field.value, !own.left);
    field.remove();
  };
  // the keyboard is on its way elsewhere at that moment
  own.give = () => { clearTimeout(timer); timer = setTimeout(give); };
  give();
  return () => clearTimeout(timer);
}
