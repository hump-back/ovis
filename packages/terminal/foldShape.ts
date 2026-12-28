import type { ScreenCell, ScreenLine } from "./terminalScreen.ts";

/*
 * How a row that is wider than the screen is drawn there (terminalFold.ts). Agents and tools draw for the width of the
 * PC: a rule across it, a box with a right side, a bar, a list whose second line stands under the text of its first.
 * Broken wherever the screen ends, each of them falls apart. Nothing is taken out of a row: what repeats in it is
 * drawn cut off, so a tap, a link and a copy still find the text that is there.
 */

/** Columns are the grid's. A row with none of these is broken where the screen ends, as text is. */
export interface RowShape {
  /** It stays one row: these parts give way, each by its length, and the rest is drawn whole. */
  gives?: readonly (readonly [from: number, to: number])[];
  /** Its further lines begin under this column. */
  hang?: number;
  /** The right side of a box around a text that needs more lines: from here on nothing is drawn. */
  until?: number;
  /** A part of a table: as wide as it is, to be moved sideways. */
  wide?: true;
}

/** the second cell of a wide letter */
const COVERED = "\0";

/** A row with one character for each column, so that a place in it is a column; the cursor's cell counts as text. */
export function sketch(line: ScreenLine, columns: number, scratch: ScreenCell, cursor = -1): string {
  let row = "";
  for (let x = 0; x < columns; x++) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    const letter = cell.getChars();
    row += cell.getWidth() === 0 ? COVERED : x === cursor ? "x" : letter === "" ? " " : letter.length === 1 ? letter : "x";
  }
  return row;
}

const SIDE = "│┃║|";
const CORNER = "┌┐└┘╭╮╰╯├┤┏┓┗┛┣┫╔╗╚╝╠╣╞╡╟╢╒╕╘╛╓╖╙╜+";
const CROSSING = "┬┴┼┳┻╋╦╩╬╤╧╪╥╨╫+";
const isEdge = (letter: string | undefined): boolean => letter !== undefined && (SIDE + CORNER).includes(letter);
const isUpright = (letter: string | undefined): boolean => letter !== undefined && (SIDE + CROSSING).includes(letter);

/** a rule, the top of a box, a bar: one sign again and again */
const REPEATED = /([^\p{L}\p{N}\s\0])\1{7,}/gu;
/** what a line of a list, a menu, a diff or a box begins with, up to its text */
const LEAD = /^\s*(?:[│┃║|]\s+)?(?:(?:[●•◦▪⏺⎿└❯›>*+-]|\d{1,3}[.)]|\d+\s+[+-])[\s\0]+)*/u;

const firstOf = (row: string): number => row.search(/\S/);
const lastOf = (row: string): number => row.trimEnd().length - 1;

/** Whether an upright line inside the box `row` belongs to goes on in `beside`, the row above or below. */
function goesOn(row: string, beside: string | undefined): boolean {
  const first = firstOf(row), last = lastOf(row);
  if (!beside || firstOf(beside) !== first || lastOf(beside) !== last || !isEdge(beside[first]) || !isEdge(beside[last])) return false;
  for (let x = first + 1; x < last; x++) if (isUpright(row[x]) && isUpright(beside[x])) return true;
  return false;
}

/** The longest run of blanks, if it is long enough to be a gap and not a space. */
function gapIn(row: string): [from: number, to: number] | null {
  let longest: [number, number] | null = null;
  for (const { index, 0: { length } } of row.matchAll(/ {4,}/g)) if (!longest || length > longest[1] - longest[0]) longest = [index, index + length];
  return longest;
}

/** How `row`, a sketch, is drawn where `room` columns fit; `above` and `below` are the rows beside it. */
export function shapeOf(row: string, columns: number, room: number, above?: string, below?: string): RowShape {
  const text = row.trimEnd(), first = firstOf(text), last = text.length - 1;
  if (text.length <= room) return {};
  const boxed = last > first && isEdge(text[first]) && isEdge(text[last]);
  if (boxed && (goesOn(row, above) || goesOn(row, below))) return { wide: true };
  const gives: [number, number][] = [...text.matchAll(REPEATED)].map(({ index, 0: { length } }) => [index, index + length]);
  // a box keeps its right side and a bar what stands at its right end: the gap before that gives way
  const gap = boxed || text.length >= columns - 2 ? gapIn(text) : null;
  if (gap) gives.push(gap);
  const kept = gives.reduce((left, [from, to]) => left - (to - from), text.length);
  if (gives.length > 0 && kept + gives.length <= room) return { gives: gives.sort(([a], [b]) => a - b) };
  const lead = LEAD.exec(text)![0].length, hang = lead <= room / 2 ? lead : 0;
  return { hang, ...boxed && SIDE.includes(text[last]!) ? { until: text.slice(0, last).trimEnd().length } : {} };
}
