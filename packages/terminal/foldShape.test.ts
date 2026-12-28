import { expect, it } from "bun:test";
import { shapeOf } from "./foldShape.ts";

const WIDE = 123, ROOM = 46;

/** The rows as a phone shows them: what gives way cut to what is left, what hangs under its text, nothing of a table broken. */
function onPhone(rows: string[]): string[] {
  return rows.flatMap((row, y) => {
    const shape = shapeOf(row, WIDE, ROOM, rows[y - 1], rows[y + 1]), text = row.trimEnd();
    if (shape.wide) return [`${text.slice(0, ROOM - 1)}…`];
    if (shape.gives) {
      const whole = shape.gives.reduce((sum, [from, to]) => sum + to - from, 0), left = ROOM - (text.length - whole);
      let line = "", at = 0;
      for (const [from, to] of shape.gives) { line += text.slice(at, from) + text.slice(from, from + Math.round(left * (to - from) / whole)); at = to; }
      return [line + text.slice(at)];
    }
    const { hang = 0, until = text.length } = shape, lines = [text.slice(0, hang)];
    for (const word of text.slice(hang, until).split(/(?<= )/)) {
      if ((lines.at(-1)! + word.trimEnd()).length > ROOM) lines.push(" ".repeat(hang));
      lines[lines.length - 1] += word;
    }
    return lines.map((line) => line.trimEnd());
  });
}
const box = (text: string): string => `│ ${text.padEnd(WIDE - 4)} │`;

it("keeps what agents and tools draw for a PC whole on a phone", () => {
  expect(onPhone([
    "─".repeat(WIDE),
    "● Payments now carry a key, so a second tap pays nothing and the old key stays valid for one day after that.",
    "  12. A list item whose number has two digits, with enough words behind it to need a second row on a phone.",
    "⎿  Read 214 lines of src/routes/payments.ts and found three places where the answer is written twice.",
    `╭${"─".repeat(WIDE - 2)}╮`,
    box("> Fix the double payment"),
    box(`${"Tests pass on this PC".padEnd(60)}${"main · 3 files".padStart(WIDE - 64)}`),
    box("  cd /home/dev/shop && bun test src/routes/payments.test.ts --timeout 20000 --bail 3 && git status"),
    `╰${"─".repeat(WIDE - 2)}╯`,
    `${"left side".padEnd(WIDE - 13)}right side ok`,
    "+    const receipt = await payments.once(key, () => charge(order.total, { currency: order.currency }));",
    " ❯ 1. Yes",
    "   2. Yes, and do not ask again for bun test commands in /home/dev/shop or in any folder under it today",
    `${"█".repeat(58)}${"░".repeat(30)} 64%`,
    "? for shortcuts".padStart(WIDE - 1),
  ])).toEqual([
    "──────────────────────────────────────────────",
    "● Payments now carry a key, so a second tap",
    "  pays nothing and the old key stays valid for",
    "  one day after that.",
    "  12. A list item whose number has two digits,",
    "      with enough words behind it to need a",
    "      second row on a phone.",
    "⎿  Read 214 lines of src/routes/payments.ts",
    "   and found three places where the answer is",
    "   written twice.",
    "╭────────────────────────────────────────────╮",
    "│ > Fix the double payment                   │",
    "│ Tests pass on this PC       main · 3 files │",
    "│   cd /home/dev/shop && bun test",
    "    src/routes/payments.test.ts --timeout",
    "    20000 --bail 3 && git status",
    "╰────────────────────────────────────────────╯",
    "left side                        right side ok",
    "+    const receipt = await payments.once(key,",
    "     () => charge(order.total, { currency:",
    "     order.currency }));",
    " ❯ 1. Yes",
    "   2. Yes, and do not ask again for bun test",
    "      commands in /home/dev/shop or in any",
    "      folder under it today",
    "████████████████████████████░░░░░░░░░░░░░░ 64%",
    "                               ? for shortcuts",
  ]);
});

it("breaks no table: its rows stay as wide as they are", () => {
  const table = [
    "┌──────────────────────┬────────────────────┬──────────────────────────────┬──────────────┐",
    "│ File                 │ Changed            │ What                         │ Tests        │",
    "├──────────────────────┼────────────────────┼──────────────────────────────┼──────────────┤",
    "│ payments.ts          │ 12 lines           │ One key for one payment      │ 8 pass       │",
    "└──────────────────────┴────────────────────┴──────────────────────────────┴──────────────┘",
  ];
  expect(table.map((row, y) => shapeOf(row, WIDE, ROOM, table[y - 1], table[y + 1]))).toEqual(table.map(() => ({ wide: true })));
  // a `|` in one line of a box makes none of it, and neither do the lines of a graph
  const piped = [`╭${"─".repeat(WIDE - 2)}╮`, box("cat a | grep b"), box("Run it"), "| * 9b1c0de Read the key from the header, and from nowhere else in the request", "| | * 3f2a91c Carry a key with every payment so that a second tap pays"];
  expect(piped.map((row, y) => shapeOf(row, WIDE, ROOM, piped[y - 1], piped[y + 1]).wide)).toEqual(piped.map(() => undefined));
});

it("leaves a row that fits, and one of plain text, as they are", () => {
  expect(shapeOf(box("").slice(0, ROOM), WIDE, ROOM)).toEqual({});
  expect(shapeOf("한\0글\0이\0 섞\0인\0 긴\0 줄\0입\0니\0다\0. ".repeat(4), WIDE, ROOM)).toEqual({ hang: 0 });
});
