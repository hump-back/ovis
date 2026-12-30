import { expect, it } from "bun:test";
import { agyPasteGuard } from "./agy-paste.ts";

const rule = "─".repeat(80);
const screen = (draft: string, tray = "") => [
  rule, ">", "[1]+ Stopped", "$ agy", rule, draft ? "> " + draft : ">", rule,
  ...(tray ? [tray, rule] : []), (draft ? "" : "? for shortcuts").padEnd(60) + "Gemini Neon · medium",
].join("\n");

it("anchors a resumed AGY paste at the live empty prompt", () => {
  const words = "한글  test", ready = screen(words);
  const matches = agyPasteGuard(screen(""), words)!;
  expect(matches(ready)).toBe(true);
  expect(matches(ready.replace(words, "\x1b[37m" + words + "\x1b[0m"))).toBe(true);
  for (const other of [screen(""), screen(words + "!"), screen("한글 test"), screen(words + "\nmore"),
    ready.replace("Stopped", "Changed"), ready.replace("medium", "high"), ready.replace(rule, ""),
    screen(words, "> ● task"), ready + "\nConfirm?"]) expect(matches(other)).toBe(false);
});

it("refuses a tray pointer or matching AGY footer in place of the draft", () => {
  const tray = "  ● task", matches = agyPasteGuard(screen("", tray), "medium")!;
  expect(matches(screen("medium", tray))).toBe(true);
  expect(matches(screen("medium", "> ● task"))).toBe(false);
  expect(matches(screen("", tray))).toBe(false);
});

it("leaves other AGY layouts and folded pastes to existing checks", () => {
  for (const words of ["", "x".repeat(81), "a\nb\nc\nd\ne\nf", "x\ty"]) expect(agyPasteGuard(screen(""), words)).toBeUndefined();
  for (const before of [screen("draft"), screen("", "> ● task"), "menu"]) expect(agyPasteGuard(before, "x")).toBeUndefined();
});

it("matches only the exact resumed editor rows, including a separator and blank line", () => {
  const bar = "─".repeat(12), words = ["Check", bar, "", "  끝"].join("\n");
  const tray = "  ● task", idle = screen("", tray), ready = screen("Check\n  " + bar + "\n\n    끝", tray);
  const matches = agyPasteGuard(idle, words)!;
  expect(matches(ready)).toBe(true);
  expect(agyPasteGuard(idle, words.replaceAll("\n", "\r\n"))!(ready)).toBe(true);
  for (const changed of [ready.replace("    끝", "  끝"), ready.replace("  " + bar, rule), ready.replace(bar + "\n\n", bar + "\n"),
    ready.replace("    끝", ">   끝"), ready.replace("    끝", "    끝!"), ready.replace(tray, "> ● task"),
    ready.replace("medium", "high"), ready.replace("Stopped", "Changed")]) expect(matches(changed)).toBe(false);
  expect(agyPasteGuard(idle.replace("\n>\n", "\n"), words)).toBeUndefined();
});
