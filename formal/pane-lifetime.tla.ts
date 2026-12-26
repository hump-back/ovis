/**
 * Formal TLA-ts model of what a message box holds as snapshots name its herdr, name none, or name another one
 * (`PaneLifetimes`, `apps/web/src/lib/paneLifetime.ts`).
 *
 * Imports and drives the production `PaneLifetimes` directly, over a storage kept in memory: one PC, one pane, and a person
 * who types words into its box. Each word belongs to the herdr the page was drawn under as it was typed: the one the last
 * snapshot named, or none where that named none. A read can fail to name the herdr at any moment (a Windows marker file
 * that does not read), herdr can be replaced at any moment (its pane IDs then name other panes, and the read that fails
 * can be of those), and the page can load again.
 *
 * Verifies:
 * - `noWordIsLost`: a typed word is in the box, in storage, or in Recover unsent text.
 * - `aHerdrKeepsItsWords`: the words typed under the herdr the page is drawn under stand in the box, whatever reads that
 *   named none came between.
 * - `anotherHerdrGetsNone`: no word typed under another herdr stands in the box, nor in that of panes no read has named the
 *   herdr of, nor a word typed into those in the box of a herdr named since.
 * - `aMovedWordIsTold`: the page says that words went to recovery until the person has read so.
 *
 * Bounds: 3 words, 2 herdrs (3 with `--full`), 1 load.
 *
 * Left out: a second tab, the runtime switched by hand (`runtimeSwitched`), a page the app replaces while the read names no
 * herdr (`carry`), a herdr replaced between two such reads, storage that refuses, the stores that keep a copy of the box
 * (`composerDraft.ts`), and the send, which the PC checks. While the read names no herdr the box starts empty: the words
 * wait in storage.
 *
 * Traceability: `apps/web/src/lib/paneLifetime.ts`, `apps/web/src/components/PaneTerminalBanners.tsx`
 */
import { PaneLifetimes } from "../apps/web/src/lib/paneLifetime.ts";
import type { Machine } from "../packages/protocol/machines.ts";
import { FULL } from "./bounds.ts";

const PC = "local";
const BOX = "ovis:composer-draft:p1";
const HERDRS = FULL ? 3 : 2;
const WORDS = 3;

const stored = new Map<string, string>();
const storage = {
  get length() { return stored.size; },
  key: (index: number) => [...stored.keys()][index] ?? null,
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
} as Storage;

// written out: tla-ts compares text (`unsent` sorts the records by ID) only where it stands in the model
const IDS = ["a", "b", "c", "d"];
let ids = 0;
const opened = (): PaneLifetimes => new PaneLifetimes(() => storage, () => 0, () => { ids += 1; return IDS[ids - 1]!; }, { setTimeout: () => 0, clearTimeout: () => {} });
let page = opened();

let herdr = 1;
/** the herdr the page is drawn under: the one its last snapshot named, 0 where that named none */
let drawn = 0;
let loads = 0;
/** the herdr each typed word belongs to, by its place; a word is its place, as a digit */
const words: number[] = [];

/** what the person sees, read again after each step */
let box = "";
let kept = "";
let left = "";
let told = false;
/** the words in recovery that the person was told of, or that an earlier page told */
let known = "";

function look(): void {
  box = page.paneStorage.getItem(BOX) ?? "";
  kept = storage.getItem(BOX) ?? "";
  left = page.unsent().map((item) => item.text).join("");
  told = page.movedFrom(PC);
}

function snapshot(names: boolean): void {
  const machine = { id: PC, snapshot: { panes: [], ...(names ? { herdr_lifetime: `herdr-${herdr}` } : {}) } } as unknown as Machine;
  page.observe([machine]);
  drawn = names ? herdr : 0;
  look();
}

export const read = (names: boolean): void => { snapshot(names); };

export const types = (): void => {
  if (loads === 0 && page.generation(PC) === undefined) return;
  if (words.length >= WORDS) return;
  page.paneStorage.setItem(BOX, `${box}${words.length}`);
  words.push(drawn);
  look();
};

export const herdrIsReplaced = (): void => { if (herdr < HERDRS) herdr += 1; };

/** A new page of the same browser, whose first snapshot may name no herdr. One whose last read named none keeps its words to itself. */
export const loadsAgain = (names: boolean): void => {
  if (loads === 1 || drawn === 0) return;
  loads = 1;
  known = left;
  page = opened();
  drawn = 0;
  snapshot(names);
};

export const readsTheNotice = (): void => {
  if (!told) return;
  page.movedRead(PC);
  known = left;
  look();
};

const has = (text: string, word: number): boolean => text.includes(String(word));

export const noWordIsLost = (): boolean => words.every((_, word) => has(box, word) || has(kept, word) || has(left, word));
export const aHerdrKeepsItsWords = (): boolean => drawn === 0 || words.every((under, word) => under !== drawn || has(box, word));
export const anotherHerdrGetsNone = (): boolean => words.every((under, word) => under === drawn || !has(box, word));
export const aMovedWordIsTold = (): boolean => told || words.every((_, word) => !has(left, word) || has(known, word));
