/**
 * The pages of the agent's browser as the new Ovis shows them beside its panes (next/server/browser.ts), and what a person
 * does there, in the words of next/protocol/v1.ts, as input of the DevTools Protocol. Who has a page is
 * browser-control.ts's to say: what a person does reaches one they took and no other.
 */
import type { Deed, Pages } from "../../../../next/server/browser.ts";
import { type ControlFrame, ONE_CHARACTER } from "../../../../packages/protocol/browser-control.ts";
import type { BrowserControls } from "./browser-control.ts";
import { BrowserPanelRefused, type PanelRefusal } from "./browser-panels.ts";
import type { InputCall } from "./headless-page.ts";

const WHY: Partial<Record<PanelRefusal, Awaited<ReturnType<Pages["does"]>>>> = {
  browser_control_unavailable: "browser", browser_panels_full: "full", browser_not_web: "address", browser_control_ended: "gone", pane_not_found: "gone",
};
/** A mouse's buttons, as a browser numbers them; the bits of those that are down go by the second list. */
const BUTTONS = ["left", "middle", "right", "back", "forward"], DOWN = ["left", "right", "middle", "back", "forward"];
const SHIFT = 8, COMMAND = 4, MODIFIERS = { alt: 1, ctrl: 2, shift: SHIFT };
/**
 * What a Mac makes of these with its command key where somebody writes, and with shift besides. Its system says that to the
 * windows of its own screen alone, so a browser without one is told it with the key; the others it knows by itself. The
 * names are WebKit's, of its editor's commands. A letter goes by its number: that is the same however its keys are laid out.
 */
const ON_A_MAC: Record<string, readonly [string, string?]> = {
  ArrowLeft: ["moveToLeftEndOfLine", "moveToLeftEndOfLineAndModifySelection"], ArrowRight: ["moveToRightEndOfLine", "moveToRightEndOfLineAndModifySelection"],
  ArrowUp: ["moveToBeginningOfDocument", "moveToBeginningOfDocumentAndModifySelection"], ArrowDown: ["moveToEndOfDocument", "moveToEndOfDocumentAndModifySelection"],
  Backspace: ["deleteToBeginningOfLine"], A: ["selectAll"], C: ["copy"], X: ["cut"], Z: ["undo", "redo"],
};

/** What a person does with the mouse, the wheel and the keyboard, in a page of that size on a PC with that system. */
export function inputOf(deed: Extract<Deed, { type: "pointer" | "wheel" | "key" | "text" | "composing" }>, { width, height }: { width: number; height: number }, mac = process.platform === "darwin"): InputCall {
  switch (deed.type) {
    case "text": return ["Input.insertText", { text: deed.text }];
    case "composing": return ["Input.imeSetComposition", { text: deed.text, selectionStart: deed.text.length, selectionEnd: deed.text.length }];
    case "pointer": case "wheel": case "key":
  }
  const held = deed.held ?? [], modifiers = held.reduce((all, one) => all | (one === "command" ? mac ? COMMAND : MODIFIERS.ctrl : MODIFIERS[one]), 0);
  if (deed.type === "key") {
    const { key, code, number, again } = deed, down = deed.do === "down";
    // a key with one of the others is a shortcut and types nothing
    const text = !down || modifiers & ~SHIFT ? undefined : key === "Enter" ? "\r" : ONE_CHARACTER.test(key) ? key : undefined;
    const command = mac && down && (modifiers & ~SHIFT) === COMMAND ? (ON_A_MAC[code] ?? ON_A_MAC[String.fromCharCode(number)])?.[modifiers & SHIFT ? 1 : 0] : undefined;
    return ["Input.dispatchKeyEvent", {
      type: !down ? "keyUp" : text === undefined ? "rawKeyDown" : "keyDown", key, code, modifiers, windowsVirtualKeyCode: number, isKeypad: code.startsWith("Numpad"),
      ...text !== undefined && { text, unmodifiedText: text }, ...again && down && { autoRepeat: true }, ...command !== undefined && { commands: [command] },
    }];
  }
  const at = { x: Math.min(deed.x * width, width - 1), y: Math.min(deed.y * height, height - 1), modifiers };
  if (deed.type === "wheel") return ["Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: deed.across, deltaY: deed.down }];
  const { buttons } = deed, moves = deed.do === "move";
  return ["Input.dispatchMouseEvent", {
    type: moves ? "mouseMoved" : deed.do === "down" ? "mousePressed" : "mouseReleased", ...at, buttons,
    button: moves ? DOWN.find((_, bit) => buttons & 1 << bit) ?? "none" : BUTTONS[deed.button], ...!moves && { clickCount: deed.clicks },
  }];
}

export function nextPages(controls: BrowserControls): Pages {
  /** Each picture once, for all who are shown it. */
  const pictures = new WeakMap<ControlFrame, Uint8Array>();
  const bytes = (frame: ControlFrame): Uint8Array => {
    const known = pictures.get(frame) ?? Buffer.from(frame.data.slice(frame.data.indexOf(",") + 1), "base64");
    pictures.set(frame, known);
    return known;
  };
  async function done(pane: string, deed: Deed): Promise<void> {
    if (deed.type === "open") return await controls.openBeside(pane, deed.url);
    const id = controls.beside(pane)?.id ?? "", page = controls.takenBy(id);
    switch (deed.type) {
      case "take": controls.take(id); return;
      case "give": controls.handBack(id); return;
      case "close": controls.close(id); return;
      case "back": case "forward": case "reload": return await page?.go(deed.type);
      // whoever presses or writes hears no answer: what came of it is what the page shows
      case "pointer": case "wheel": case "key": case "text": case "composing": await page?.input([inputOf(deed, page.size())]).catch(() => undefined);
    }
  }
  return {
    of(pane) {
      const beside = controls.beside(pane);
      if (!beside) return null;
      const { id, page, frame, taken, held, driven } = beside, url = page?.url() ?? "";
      // one that is being opened is on its way, and the empty page that every one begins as is no address
      return { id, held, page: { url: url === "about:blank" ? "" : url, title: page?.title() ?? "", ...page?.way() ?? { loading: true, back: false, forward: false }, taken, driven }, picture: frame && bytes(frame) };
    },
    listen: (changed) => void controls.listen(changed),
    size: (page, room) => controls.resize(page, room),
    does: (pane, deed) => done(pane, deed).then(() => undefined, (error: unknown) => error instanceof BrowserPanelRefused ? WHY[error.code] ?? "failed" : "failed"),
  };
}
