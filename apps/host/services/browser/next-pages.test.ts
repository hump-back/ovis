import { expect, it } from "bun:test";
import { join } from "node:path";
import type { Deed, Pages } from "../../../../next/server/browser.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels } from "./browser-panels.ts";
import type { ControlledPage, InputCall, OpenPage } from "./headless-page.ts";
import { inputOf, nextPages } from "./next-pages.ts";
import { fakePage } from "./page-wire.test-helpers.ts";
import { pane, roster } from "./roster.test-helpers.ts";

const SITE = "https://example.com/";
/** What it comes to on a page of 700 by 500, on a PC that is no Mac or on one. */
const done = (deed: Parameters<typeof inputOf>[0], mac = false): Record<string, unknown> => {
  const [method, params] = inputOf(deed, { width: 700, height: 500 }, mac);
  return { method: method.slice("Input.".length), ...params };
};
const pointer = { type: "pointer", x: 0.5, y: 0.5, button: 0, buttons: 0, clicks: 0 } as const;
const key = (named: string, code: string, number: number, more: Partial<Extract<Deed, { type: "key" }>> = {}) => ({ type: "key", do: "down", key: named, code, number, ...more }) as const;

it("has the mouse where it is on the picture, with the buttons that are down and what is held with it", () => {
  const at = { method: "dispatchMouseEvent", x: 350, y: 250, modifiers: 0 };
  expect(done({ ...pointer, do: "move" })).toEqual({ ...at, type: "mouseMoved", buttons: 0, button: "none" });
  // what is dragged over the page is drawn along by the button that is down, which a browser counts otherwise than the one it names
  for (const [buttons, button] of [[1, "left"], [2, "right"], [4, "middle"]] as const) expect(done({ ...pointer, do: "move", buttons })).toMatchObject({ buttons, button });
  expect(done({ ...pointer, do: "down", buttons: 1, clicks: 2, held: ["shift", "ctrl"] })).toEqual({ ...at, type: "mousePressed", buttons: 1, button: "left", clickCount: 2, modifiers: 10 });
  expect(done({ ...pointer, do: "up", button: 2, clicks: 1 })).toEqual({ ...at, type: "mouseReleased", buttons: 0, button: "right", clickCount: 1 });
  // its last pixel is the edge of it: beyond that is no page
  expect(done({ ...pointer, do: "move", x: 1, y: 1 })).toMatchObject({ x: 699, y: 499 });
  expect(done({ type: "wheel", x: 0, y: 0.1, across: -3, down: 120, held: ["alt"] })).toEqual({ ...at, type: "mouseWheel", x: 0, y: 50, deltaX: -3, deltaY: 120, modifiers: 1 });
});

it("types what a key writes, and nothing where it is a shortcut, goes up or writes nothing", () => {
  expect(done(key("a", "KeyA", 65))).toEqual({ method: "dispatchKeyEvent", type: "keyDown", key: "a", code: "KeyA", modifiers: 0, windowsVirtualKeyCode: 65, isKeypad: false, text: "a", unmodifiedText: "a" });
  expect(done(key("A", "KeyA", 65, { held: ["shift"], again: true }))).toMatchObject({ type: "keyDown", text: "A", modifiers: 8, autoRepeat: true });
  expect(done(key("Enter", "NumpadEnter", 13))).toMatchObject({ type: "keyDown", text: "\r", isKeypad: true });
  // one letter, though it has two halves
  expect(done(key("𝒂", "KeyA", 65))).toMatchObject({ type: "keyDown", text: "𝒂" });
  for (const deed of [key("a", "KeyA", 65, { do: "up" }), key("Tab", "Tab", 9), key("Dead", "BracketLeft", 219), key("a", "KeyA", 65, { held: ["command"] }), key("a", "KeyA", 65, { held: ["alt", "shift"] })]) {
    const params = done(deed);
    expect([params["type"], "text" in params, "commands" in params]).toEqual([deed.do === "up" ? "keyUp" : "rawKeyDown", false, false]);
  }
  expect(done({ type: "text", text: "안녕\n" })).toEqual({ method: "insertText", text: "안녕\n" });
  expect(done({ type: "composing", text: "하" })).toEqual({ method: "imeSetComposition", text: "하", selectionStart: 1, selectionEnd: 1 });
});

it("takes the key for shortcuts for the one the PC has, and on a Mac says what its system would make of it", () => {
  const all = key("a", "KeyA", 65, { held: ["command"] });
  expect([done(all)["modifiers"], done(all)["commands"], done(all, true)["modifiers"], done(all, true)["commands"]]).toEqual([2, undefined, 4, ["selectAll"]]);
  const command = (named: string, code: string, number: number, held: readonly ("command" | "shift" | "alt")[] = ["command"], more = {}) => done(key(named, code, number, { held: [...held], ...more }), true)["commands"];
  expect([command("ArrowLeft", "ArrowLeft", 37), command("ArrowLeft", "ArrowLeft", 37, ["command", "shift"]), command("Backspace", "Backspace", 8), command("Z", "KeyZ", 90, ["shift", "command"])])
    .toEqual([["moveToLeftEndOfLine"], ["moveToLeftEndOfLineAndModifySelection"], ["deleteToBeginningOfLine"], ["redo"]]);
  // the letter on another layout, whose key is that of another letter on this one
  expect([command("a", "KeyQ", 65), command("q", "KeyA", 81)]).toEqual([["selectAll"], undefined]);
  // the browser knows by itself what these do, or they do nothing
  expect([command("ArrowLeft", "ArrowLeft", 37, []), command("ArrowLeft", "ArrowLeft", 37, ["alt"]), command("ArrowLeft", "ArrowLeft", 37, ["alt", "command"]), command("A", "KeyA", 65, ["command", "shift"]), command("a", "KeyA", 65, ["command"], { do: "up" })])
    .toEqual([undefined, undefined, undefined, undefined, undefined]);
});

/** A PC with the panes `w1:p1` and `w1:p2`, its pages as the new screens have them, and what each was given to do. */
async function pcOf(dir: string, open?: OpenPage) {
  const machines = [{ id: "local", name: "local", kind: "local" as const, enabled: true, state: "connected" as const, error: null, snapshot: roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b")]) }];
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines }), sent: string[] = [], calls: InputCall[] = [];
  let draw: ((frame: ControlFrame) => void) | undefined;
  const openPage: OpenPage = async ({ onFrame }) => {
    draw = onFrame;
    let url = "about:blank";
    const go: ControlledPage["go"] = async (to) => { sent.push(typeof to === "string" ? to : `go ${to.url}`); if (typeof to === "object") ({ url } = to); };
    return fakePage(url, (line) => sent.push(line), { url: () => url, go, way: () => ({ loading: false, back: true, forward: false }), input: async (given) => { calls.push(...given); } });
  };
  const controls = new BrowserControls({ panels, machines: () => machines, openPage: open ?? openPage });
  return { panels, controls, sent, calls, pages: nextPages(controls), draws: (picture: string) => draw?.({ data: `data:image/jpeg;base64,${Buffer.from(picture).toString("base64")}`, width: 1280, height: 800 }) };
}
const why = (pages: Pages, deed: Deed, pane = "w1:p1") => pages.does(pane, deed);

it("shows the page beside a pane as it is, its picture once for all, and one that is being opened as on its way", () => withTempDir("ovis-pages-", async (dir) => {
  const opening = Promise.withResolvers<ControlledPage>();
  const slow = nextPages((await pcOf(join(dir, "slow"), () => opening.promise)).controls), asked = why(slow, { type: "open", url: SITE });
  for (let turn = 0; turn < 50 && slow.of("w1:p1") === null; turn++) await Promise.resolve();
  expect(slow.of("w1:p1")).toMatchObject({ held: true, page: { url: "", title: "", loading: true, taken: true, driven: false }, picture: null });
  opening.resolve(fakePage("about:blank", () => undefined));
  expect(await asked).toBeUndefined();
  expect(slow.of("w1:p1")).toMatchObject({ page: { url: "", loading: false } });

  const { pages, draws } = await pcOf(dir);
  let changes = 0;
  pages.listen(() => { changes += 1; });
  expect(pages.of("w1:p1")).toBeNull();
  expect(await why(pages, { type: "open", url: SITE })).toBeUndefined();
  const { id } = pages.of("w1:p1")!;
  expect(pages.of("w1:p1")).toEqual({ id, held: true, page: { url: SITE, title: "App", loading: false, back: true, forward: false, taken: true, driven: false }, picture: null });
  expect(pages.of("w1:p2")).toBeNull();
  const before = changes;
  draws("one");
  expect(changes).toBeGreaterThan(before);
  const { picture } = pages.of("w1:p1")!;
  expect(Buffer.from(picture!).toString()).toBe("one");
  expect(pages.of("w1:p1")!.picture).toBe(picture);
  draws("two");
  expect(Buffer.from(pages.of("w1:p1")!.picture!).toString()).toBe("two");
}));

it("does in a page a person took what they do there, and in one its agent has nothing but take or close it", () => withTempDir("ovis-pages-", async (dir) => {
  const { panels, controls, sent, calls, pages } = await pcOf(dir);
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE });
  await controls.start(id, "w1:p1");
  await pages.size(id, { width: 700, height: 500, sharpness: 2 });
  const click = { ...pointer, do: "down", buttons: 1, clicks: 1 } as const;
  sent.length = 0;
  for (const deed of [click, { type: "reload" }, { type: "text", text: "not yet" }, { type: "open", url: "https://example.com/other" }] as const) expect(await why(pages, deed)).toBeUndefined();
  expect([sent, calls]).toEqual([[], []]);
  expect(pages.of("w1:p1")).toMatchObject({ held: false, page: { taken: false, driven: true } });
  for (const deed of [{ type: "take" }, click, { type: "back" }, { type: "forward" }, { type: "reload" }, { type: "open", url: "https://example.com/other" }] as const) expect(await why(pages, deed)).toBeUndefined();
  // where it is on the page by the size that this one has now
  expect(calls).toEqual([inputOf(click, { width: 700, height: 500 })]);
  expect(sent).toEqual(["back", "forward", "reload", "go https://example.com/other"]);
  await why(pages, { type: "give" });
  await why(pages, click);
  expect(calls).toHaveLength(1);
  expect(pages.of("w1:p1")).toMatchObject({ id, held: false, page: { taken: false, driven: true } });
  await why(pages, { type: "close" });
  expect([pages.of("w1:p1"), panels.list()]).toEqual([null, []]);
}));

it("is done with what a person asks of a page only once its browser has taken it, its size too", () => withTempDir("ovis-pages-", async (dir) => {
  const { promise, resolve } = Promise.withResolvers<void>(), over: string[] = [];
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: () => promise, go: () => promise, view: () => promise }));
  const asks = (what: string, asked: Promise<unknown>) => asked.then(() => over.push(what)), all = [asks("open", why(pages, { type: "open", url: SITE }))];
  for (let turn = 0; turn < 50 && pages.of("w1:p1")?.page.url !== SITE; turn++) await Promise.resolve();
  for (const deed of [{ type: "open", url: SITE }, { type: "reload" }, { type: "text", text: "a" }] as const) all.push(asks(deed.type, why(pages, deed)));
  all.push(asks("size", pages.size(pages.of("w1:p1")!.id, { width: 700, height: 500, sharpness: 1 })));
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  expect(over).toEqual([]);
  resolve();
  await Promise.all(all);
  expect(over).toHaveLength(5);
}));

it("says why it could not", () => withTempDir("ovis-pages-", async (dir) => {
  const { panels, pages } = await pcOf(dir), broken = await pcOf(join(dir, "broken"), () => Promise.reject(new Error("no Chrome found")));
  expect([
    await why(broken.pages, { type: "open", url: SITE }), await why(pages, { type: "open", url: "file:///etc/passwd" }), await why(pages, { type: "take" }), await why(pages, { type: "open", url: SITE }, "w9:p9"),
  ]).toEqual(["browser", "address", "gone", "gone"]);
  for (let n = 0; n < 8; n++) await panels.open({ machineId: "local", paneId: "w1:p1", url: `${SITE}${n}` });
  expect(await why(pages, { type: "open", url: SITE })).toBe("full");
  // but not of what they press or write, where the page has just gone, or its browser
  const crashed = await pcOf(join(dir, "crashed"), async () => fakePage(SITE, () => undefined, { input: () => Promise.reject(new Error("the browser ended")) }));
  await why(crashed.pages, { type: "open", url: SITE });
  expect([await why(crashed.pages, { type: "text", text: "a" }), await why(crashed.pages, { type: "text", text: "a" }, "w1:p2"), await why(crashed.pages, { type: "back" }, "w1:p2")]).toEqual([undefined, undefined, undefined]);
}));
