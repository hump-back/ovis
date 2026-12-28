/**
 * Which part of a card was no longer the same when its answer was refused, for the answer's line in the log (logAnswer):
 * the parts' names and the numbers of screen rows, never a word of what the screen shows. The cards last given out for a
 * pane are kept as hashes of their parts, since a public id alone says only that something changed.
 */
import type { ParsedPrompt } from "../dialogs/shared.ts";
import { remember } from "../platform/remember.ts";

export interface CardParts {
  readonly named: Readonly<Record<string, string>>;
  /** the screen rows the card's id covers, where it covers more than the parts above: each row's number and its hash */
  readonly rows: readonly (readonly [row: number, hash: string])[];
}

const hashed = (value: unknown): string => Bun.hash(JSON.stringify(value) ?? "").toString(36);

/** `outside`: what the public id adds to the card's own (prompt-askings.ts `asked`). */
export function cardParts(parsed: ParsedPrompt, outside: { asking?: number | undefined; conversation?: string | undefined } = {}): CardParts {
  return {
    named: {
      agent: hashed(parsed.agent),
      dialog: hashed(parsed.responder),
      title: hashed([parsed.kind, parsed.title]),
      question: hashed(parsed.question),
      body: hashed(parsed.body),
      options: hashed(parsed.options),
      steps: hashed([parsed.steps, parsed.answers]),
      cursor: hashed([parsed.selectedIndex, parsed.checkedOptionIndices]),
      request: hashed([parsed.record?.id, parsed.ompCall, parsed.openCodePermission?.requestID, parsed.openCodeForm?.formId]),
      asking: String(outside.asking ?? 0),
      conversation: hashed(outside.conversation),
    },
    rows: (parsed.idRows ?? []).map(([row, text]) => [row, hashed(text)] as const),
  };
}

const ROWS_NAMED = 12;

/**
 * The names of what differs between two reads of a pane's card, or "" where nothing kept of them does. Another card is
 * another asking as well: that is named only where it is all there is, the same words asked anew.
 */
export function changedParts(before: CardParts, now: CardParts): string {
  const names = Object.keys(now.named).filter((name) => before.named[name] !== now.named[name]);
  if (before.rows.length !== now.rows.length) names.push(`${before.rows.length} rows now ${now.rows.length}`);
  else {
    const rows = now.rows.flatMap(([row, hash], index) => before.rows[index]![1] === hash ? [] : [row]);
    if (rows.length > 0) names.push(`rows ${rows.slice(0, ROWS_NAMED).join(" ")}${rows.length > ROWS_NAMED ? " …" : ""}`);
  }
  return (names.length > 1 ? names.filter((name) => name !== "asking") : names).join(", ");
}

const CARDS_KEPT = 8;
const PANES_KEPT = 64;
const given = new Map<string, Map<string, CardParts>>();

/** Keeps what the card a read gave out under `id` rests on. */
export function noteCard(paneId: string, id: string, parts: () => CardParts): void {
  const cards = given.get(paneId) ?? new Map<string, CardParts>();
  if (!cards.has(id)) remember(cards, id, parts(), CARDS_KEPT);
  remember(given, paneId, cards, PANES_KEPT);
}

/** What changed since the card of `paneId` an answer names was given out, now that the pane shows the card `id`. */
export function cardChange(paneId: string, answered: string, id: string): string {
  // a held request's id or a plan file's revision stands after the card's own id
  const [own = "", more] = answered.split(".", 2);
  if (own === id) return more === undefined ? "a request or plan it did not show" : "request or plan";
  const cards = given.get(paneId);
  const before = cards?.get(own), now = cards?.get(id);
  return before === undefined || now === undefined ? "a card no longer known" : changedParts(before, now);
}

export function forgetCards(paneId?: string): void {
  if (paneId === undefined) given.clear();
  else given.delete(paneId);
}
