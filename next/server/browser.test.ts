import { expect, it } from "bun:test";
import type { BrowserInput, BrowserWord } from "../protocol/v1.ts";
import { type Beside, Browsers, type Deed, type Pages, type Room } from "./browser.ts";

const PAGE = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: false, driven: true };
const picture = (size = 10): Uint8Array => new Uint8Array(size);
/** An answer comes a few turns later. */
const answered = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

/** The page beside `p`, which another window still knows as `before`, whoever has it, and what the windows here had done with it. */
function host(first: Partial<Beside> | null = {}) {
  let now: Beside | null = first && { id: "one", held: false, page: PAGE, picture: null, ...first }, changed = (): void => {}, waiting: (() => void)[] | undefined;
  const sizes: [string, Room | null][] = [], deeds: [string, Deed][] = [], taken = (): Promise<void> | undefined => waiting && new Promise((done) => { waiting!.push(done); });
  const pages: Pages = {
    of: (pane) => pane === "p" || pane === "before" ? now : null,
    listen: (hear) => { changed = hear; },
    size: async (page, room) => { sizes.push([page, room]); await taken(); },
    does: async (pane, deed) => { deeds.push([pane, deed]); await taken(); return deed.type === "open" ? { type: "failed", why: "address" } : deed.type === "copy" ? { type: "copied", n: deed.n, text: "marked" } : undefined; },
    left: () => [],
  };
  return {
    browsers: new Browsers(pages), sizes, deeds,
    /** Its browser takes nothing any more, but for so many as it `takes` then, the oldest first. */
    stops: (): void => { waiting = []; },
    takes: async (count = Infinity): Promise<void> => { for (const done of waiting!.splice(0, count)) done(); await answered(); },
    /** The page is another one now, and whoever listens has heard of it. */
    is: async (next: Partial<Beside> | null): Promise<void> => { now = next && { id: "one", held: false, page: PAGE, picture: null, ...now, ...next }; changed(); await Promise.resolve(); },
  };
}

/** A window that shows it. */
function open(browsers: Browsers, viewer: string, { width = 700, height = 800, sharpness = 2, ...more }: Partial<Room> & { watches?: "1"; may?: boolean; pane?: string } = {}) {
  const words: BrowserWord[] = [], pictures: Uint8Array[] = [], closed: (number | undefined)[] = [];
  const { may = true, pane = "p", ...asked } = more, query = new URLSearchParams({ viewer, width: `${width}`, height: `${height}`, sharpness: `${sharpness}`, ...asked });
  const wired = browsers.connect(pane, query, may);
  if (!wired) throw new Error("It was not let in");
  wired.bind({ send: (message) => void (typeof message === "string" ? words.push(JSON.parse(message) as BrowserWord) : pictures.push(message)), close: (code) => { closed.push(code); } });
  return { words, pictures, closed, wired, says: (word: BrowserInput) => wired.message(JSON.stringify(word)) };
}
const room = (width: number, height = 800, sharpness = 2): Room => ({ width, height, sharpness });

it("tells what the page is now, at first and whenever it is another one, and that there is none", async () => {
  const { browsers, is } = host(null), one = open(browsers, "a");
  expect(one.words).toEqual([{ type: "page", uses: true, page: null }]);
  await is({});
  await is({});
  await is({ page: { ...PAGE, loading: true } });
  await is(null);
  expect(one.words.slice(1)).toEqual([{ type: "page", uses: true, page: PAGE }, { type: "page", uses: true, page: { ...PAGE, loading: true } }, { type: "page", uses: true, page: null }]);
  expect(open(browsers, "b", { pane: "another" }).words).toEqual([{ type: "page", uses: true, page: null }]);
});

it("sends whoever reads slowly the newest picture, and never more than two that are not shown yet", async () => {
  const { browsers, is } = host({ picture: picture(1) }), one = open(browsers, "a"), sizes = () => one.pictures.map(({ length }) => length);
  for (const size of [2, 3, 4, 5]) await is({ picture: picture(size) });
  expect(sizes()).toEqual([1, 2]);
  one.says({ type: "seen", frames: 1 });
  expect(sizes()).toEqual([1, 2, 5]);
  // it can not have shown more than came, and says nothing new
  one.says({ type: "seen", frames: 9 });
  one.says({ type: "seen", frames: 1 });
  await is({ picture: picture(6) });
  expect(sizes()).toEqual([1, 2, 5]);
  one.says({ type: "seen", frames: 3 });
  expect(sizes()).toEqual([1, 2, 5, 6]);
  // one that is there already does not come again
  one.says({ type: "seen", frames: 4 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(sizes()).toEqual([1, 2, 5, 6]);
});

it("has no large picture wait behind another one, for which the host would close the connection", async () => {
  const { browsers, is } = host({ picture: picture(400_000) }), one = open(browsers, "a");
  await is({ picture: picture(300_000) });
  expect(one.pictures).toHaveLength(1);
  one.says({ type: "seen", frames: 1 });
  // however large it is, one alone goes
  await is({ picture: picture(900_000) });
  one.says({ type: "seen", frames: 2 });
  expect(one.pictures.map(({ length }) => length)).toEqual([400_000, 300_000, 900_000]);
});

it("gives the page the room of the window that was opened or used last", async () => {
  const { browsers, sizes, is } = host(), sized = async () => { await answered(); return sizes.splice(0); }, a = open(browsers, "a", { width: 700 });
  // one that knows its pane by another name shows the same page
  const b = open(browsers, "b", { width: 500, pane: "before" });
  expect(await sized()).toEqual([["one", room(700)], ["one", room(500)]]);
  // to look, to be made larger and to have the mouse pass over it is no use of it, and nor is what the page does
  a.says({ type: "seen", frames: 0 });
  a.says({ type: "there" });
  a.says({ type: "size", ...room(720) });
  a.says({ type: "pointer", do: "move", x: 0.5, y: 0.5, buttons: 0 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(await sized()).toEqual([]);
  a.says({ type: "pointer", do: "down", x: 0.5, y: 0.5, buttons: 1 });
  expect(await sized()).toEqual([["one", room(720)]]);
  a.says({ type: "size", ...room(730) });
  expect(await sized()).toEqual([["one", room(730)]]);
  // the one before it has it again, and with the last one it goes
  a.wired.close(1000);
  expect(await sized()).toEqual([["one", room(500)]]);
  b.wired.close(1000);
  expect(await sized()).toEqual([["one", null]]);
});

it("gives it to another page of the pane too, and takes it from the one before", async () => {
  const { browsers, sizes, is } = host(null), sized = async () => { await answered(); return sizes.splice(0); };
  open(browsers, "a");
  expect(await sized()).toEqual([]);
  await is({ id: "one" });
  expect(await sized()).toEqual([["one", room(700)]]);
  await is({ id: "two" });
  expect(await sized()).toEqual([["one", null], ["two", room(700)]]);
  await is(null);
  expect(await sized()).toEqual([["two", null]]);
});

it("keeps the place of a window whose connection was lost, and tells it all anew when it is back", async () => {
  const { browsers, sizes, is } = host({ picture: picture(1) }), a = open(browsers, "a", { width: 700 });
  open(browsers, "b", { width: 500 });
  a.says({ type: "pointer", do: "down", x: 0, y: 0, buttons: 1 });
  await answered();
  sizes.length = 0;
  a.wired.close();
  await answered();
  expect(sizes).toEqual([]);
  await is({ picture: picture(2) });
  const back = open(browsers, "a", { width: 710 });
  await answered();
  expect(sizes).toEqual([["one", room(710)]]);
  expect([back.words, back.pictures.map(({ length }) => length)]).toEqual([[{ type: "page", uses: true, page: PAGE }], [2]]);
  // nothing that still comes on a connection counts once another one has followed it
  const again = open(browsers, "a", { width: 720 });
  expect(back.closed).toEqual([1000]);
  back.says({ type: "size", ...room(100) });
  back.wired.close(1000);
  await answered();
  expect(sizes.at(-1)).toEqual(["one", room(720)]);
  again.says({ type: "there" });
  expect(again.words).toHaveLength(2);
});

it("does what a person says there, and tells the one who asked why it could not", async () => {
  const { browsers, deeds } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says({ type: "take" });
  one.says({ type: "open", url: "nowhere" });
  one.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  other.says({ type: "copy", n: 7 });
  one.wired.message("not a word");
  one.wired.message(JSON.stringify({ type: "another word" }));
  one.wired.message(new Uint8Array([1]));
  await answered();
  expect(deeds).toEqual([["p", { type: "take" }], ["p", { type: "open", url: "nowhere" }], ["p", { type: "key", do: "down", key: "a", code: "KeyA", number: 65 }], ["p", { type: "copy", n: 7 }]]);
  expect([one.words.slice(1), other.words.slice(1)]).toEqual([[{ type: "failed", why: "address" }], [{ type: "copied", n: 7, text: "marked" }]]);
});

it("lets a device that only watches hear of the page, with no picture of it, and not where it is while a person has it", async () => {
  const { browsers, sizes, deeds, is } = host({ picture: picture() });
  for (const [viewer, watching] of [["a", { may: false }], ["b", { watches: "1" }]] as const) {
    const { words, pictures, says } = open(browsers, viewer, watching);
    says({ type: "take" });
    says({ type: "size", ...room(100) });
    says({ type: "open", url: "https://example.com/" });
    await is({ held: true, page: { ...PAGE, taken: true, shape: "pointer" }, picture: picture() });
    // the last picture is still of where the person was
    await is({ held: false, page: { ...PAGE, pictured: "https://example.com/of-the-person" } });
    const { url: _, title: __, ...rest } = PAGE;
    expect(words).toEqual([{ type: "page", uses: false, page: PAGE }, { type: "page", uses: false, page: { ...rest, taken: true } }, { type: "page", uses: false, page: PAGE }]);
    expect(pictures).toEqual([]);
  }
  expect([sizes, deeds]).toEqual([[], []]);
});

it("is left when the right to it ends", async () => {
  const { browsers, sizes, deeds } = host();
  let end = (): void => {};
  const wired = browsers.connect("p", new URLSearchParams({ viewer: "a", width: "700", height: "800", sharpness: "1" }), true, (ends) => { end = ends; return () => {}; })!;
  wired.bind({ send: () => {}, close: () => {} });
  end();
  wired.message(JSON.stringify({ type: "take" }));
  await answered();
  expect([sizes.at(-1), deeds]).toEqual([["one", null], []]);
});

const moves = (x: number, buttons = 0) => ({ type: "pointer", do: "move", x, y: 0, buttons }) as const, turns = (down: number) => ({ type: "wheel", x: 0, y: 0, across: 1, down }) as const;
const presses = (what: "down" | "up") => ({ type: "pointer", do: what, x: 0.5, y: 0.5, buttons: what === "down" ? 1 : 0, clicks: 1 }) as const, writes = (text: string) => ({ type: "text", text }) as const;
/** What was done there, in short: where the mouse was, how far the wheel went, and the words themselves. */
const brief = (deeds: [string, Deed][]) => deeds.map(([, deed]) => deed.type === "pointer" ? `${deed.do} ${deed.x}` : deed.type === "wheel" ? `wheel ${deed.across} ${deed.down}` : deed.type === "text" ? deed.text : deed.type);

it("has the moves, the turns of the wheel and the sizes that wait for the page's browser be one, and no other word", async () => {
  const { browsers, sizes, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  await answered();
  sizes.length = 0;
  stops();
  for (const width of [710, 720, 730]) other.says({ type: "size", ...room(width) });
  for (const x of [0.1, 0.2, 0.3]) one.says(moves(x));
  for (const down of [10, -3, 5]) other.says(turns(down));
  expect([brief(deeds), sizes]).toEqual([["move 0.1"], [["one", room(710)]]]);
  // what is pressed or written goes at once, and after them
  other.says(presses("down"));
  for (const text of ["a", "b"]) other.says(writes(text));
  expect(brief(deeds.splice(0))).toEqual(["move 0.1", "move 0.3", "wheel 3 12", "down 0.5", "a", "b"]);
  for (const x of [0.4, 0.5]) other.says(moves(x, 1));
  expect(deeds).toEqual([]);
  await takes();
  expect([brief(deeds), sizes]).toEqual([["move 0.5"], [["one", room(710)], ["one", room(730)]]]);
});

it("has a move wait only so long for one that the page's browser does not take", async () => {
  const { browsers, deeds, stops } = host(), one = open(browsers, "a"), from = performance.now();
  stops();
  one.says(moves(0.1));
  one.says(moves(0.2));
  for (let tries = 0; tries < 300 && deeds.length < 2; tries++) await Bun.sleep(10);
  expect(brief(deeds)).toEqual(["move 0.1", "move 0.2"]);
  // a clock that counts whole milliseconds may show one less
  expect(performance.now() - from).toBeGreaterThanOrEqual(498);
});

it("takes no more than so many words for a page whose browser takes none, from all who use it together, says so, and goes on once half of them are done", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says(presses("down"));
  await answered();
  stops();
  for (let n = 0; n < 2_000; n++) (n % 2 ? one : other).says(writes("a"));
  expect([deeds.length, one.words.length, other.words.length]).toEqual([2_001, 1, 1]);
  other.says(writes("too much"));
  other.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  expect([deeds.length, one.words.length, other.words.splice(1)]).toEqual([2_001, 1, [{ type: "failed", why: "stuck" }, { type: "failed", why: "stuck" }]]);
  // where it is sent and who has it waits for none of that, and a button that is down comes up
  one.says(presses("up"));
  one.says({ type: "reload" });
  for (const type of ["give", "take"] as const) other.says({ type });
  expect(brief(deeds.splice(0).slice(2_001))).toEqual(["up 0.5", "reload", "give", "take"]);
  await takes(990);
  other.says(writes("not yet"));
  await takes(20);
  other.says(writes("again"));
  expect([brief(deeds), other.words.splice(1)]).toEqual([["again"], [{ type: "failed", why: "stuck" }]]);
});

it("takes no more letters than so many either, however few words they are", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), long = writes("a".repeat(100_000));
  stops();
  for (let n = 0; n < 12; n++) one.says(long);
  one.says({ type: "open", url: "https://example.com/" });
  expect([deeds.length, one.words.splice(1).length]).toEqual([10, 3]);
  await takes();
  one.says(long);
  expect([deeds.length, one.words.slice(1)]).toEqual([11, [{ type: "failed", why: "address" }]]);
});

it("lets go of a button that a window held down as it went, and presses nothing by that", async () => {
  const gone = { type: "pointer", do: "up", x: -1, y: -1, button: 0, buttons: 0, clicks: 0 }, does = (deeds: [string, Deed][]) => deeds.splice(0).map(([, deed]) => deed);
  for (const goes of ["is lost", "leaves", "is followed by another one", "sees the page given back"] as const) {
    const { browsers, deeds, stops } = host(), one = open(browsers, "a"), other = open(browsers, "b");
    stops();
    one.says(presses("down"));
    one.says(moves(0.6, 1));
    one.says(moves(0.7, 1));
    if (goes === "is lost") one.wired.close();
    else if (goes === "leaves") one.wired.close(1000);
    else if (goes === "sees the page given back") other.says({ type: "give" });
    else open(browsers, "a");
    // after the last place where the mouse was
    expect(does(deeds).slice(2), goes).toMatchObject([{ do: "move", x: 0.7 }, gone, ...goes === "sees the page given back" ? [{ type: "give" }] : []]);
    // and once is enough
    one.wired.close(1000);
    expect(does(deeds), goes).toEqual([]);
  }
  const { browsers, deeds } = host(), one = open(browsers, "a");
  one.says(presses("down"));
  one.says(presses("up"));
  one.wired.close();
  expect(brief(deeds)).toEqual(["down 0.5", "up 0.5"]);
});

it("lets nobody in who does not say who looks and with what room", () => {
  const { browsers } = host(), asks = (query: Record<string, string>) => browsers.connect("p", new URLSearchParams(query), true) !== null, all = { viewer: "a", width: "700", height: "800", sharpness: "1.25" };
  expect([asks(all), asks({ width: "700", height: "800", sharpness: "1" }), asks({ ...all, width: "0" }), asks({ ...all, height: "99999" }), asks({ ...all, sharpness: "0" }), asks({ ...all, width: "7.5" })]).toEqual([true, false, false, false, false, false]);
});
