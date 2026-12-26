import { expect, test } from "bun:test";
import { withBack, withNext } from "./back.ts";
import { type Open, placeOf, withOpen } from "./open.ts";

const at = (name: string) => ({ pane: "p", at: `file/${name}` });
const shown = (all: readonly Open[]) => all.map((box) => box.at);

test("a box shows the next file in its place and leads back, and one that is pinned or being edited keeps its own", () => {
  let all = withOpen([], at("a"));
  all = withOpen(all, at("b"));
  expect(shown(all)).toEqual(["file/b"]);
  expect(withOpen(all, at("b"))).toBe(all);
  expect(shown(withBack(all, 1))).toEqual(["file/a"]);
  expect(withBack(withBack(all, 1), 1)).toEqual(withOpen([], at("a")));

  const pinned = all.map((box) => ({ ...box, pinned: true }));
  expect(shown(withOpen(pinned, at("c")))).toEqual(["file/b", "file/c"]);
  expect(shown(withOpen(all, at("c"), { busy: [1] }))).toEqual(["file/b", "file/c"]);

  // a page takes no file's place, and a click in a box leads on in that box
  const two = withOpen(withOpen(all, { pane: "p", at: "web/x" }), at("c"), { busy: [1] });
  expect(shown(two)).toEqual(["file/b", "web/x", "file/c"]);
  expect(shown(withOpen(two, at("d"), { from: 1 }))).toEqual(["file/d", "web/x", "file/c"]);
  expect(withOpen(all, { pane: "p", at: "changes" }, { instead: true })[0]!.was).toEqual(all[0]!.was);
});

test("a box that was opened by a short name goes on to the file, and one that was there already stays the only one", () => {
  const short = at("x%2Fb;b"), real = "file/x%2Fsrc%2Fb", found = (all: readonly Open[], box = all.at(-1)!) => withNext(all, box, real, true), first = found(withOpen([], short));
  expect(shown(first)).toEqual([real]);
  // it hears that a short name was pressed again, and what it goes back to stays
  const again = withOpen(first, at("x%2Fsrc%2Fb;src%2Fb"));
  expect([again, withOpen(again, at("x%2Fsrc%2Fb;src%2Fb")) === again]).toEqual([[{ ...first[0]!, at: `${real};src%2Fb` }], true]);
  expect(withOpen(first, at("x%2Fsrc%2Fb"))).toBe(first);
  // pressed once more: no step back to the same file
  expect(found(withOpen(first, short))).toEqual(first);
  // in another box, which keeps what it shows
  const pinned = first.map((box) => ({ ...box, pinned: true }));
  expect(found(withOpen(pinned, short))).toEqual(pinned);
  const two = withOpen(pinned, at("c"));
  expect(found(withOpen(two, short))).toEqual(two);
  // what it finds once something else was opened in its place changes nothing there
  const opened = withOpen(first, short), other = withOpen(opened, { pane: "p", at: "changes" });
  expect([found(other, opened[0]), withNext(other, opened[0]!, real)]).toEqual([other, other]);
});

test("only the address of a box is one", () => {
  expect(placeOf("/next/pc/mini/pane/w1%3Ap2/file/src%2Fa.ts")).toEqual({ pc: "/pc/mini", pane: "w1:p2", at: "file/src%2Fa.ts" });
  expect(placeOf("/next/pane/p/changes")).toEqual({ pc: "", pane: "p", at: "changes" });
  expect(placeOf("/next/pane/p/terminal")).toBeNull();
});
