/**
 * Formal TLA-ts model of how long a Chat send waits while Claude Code redraws its input box
 * (`apps/host/core/claude-redraw.ts`). What it may write meanwhile is `claude-redraw.tla.ts`'s.
 *
 * Imports and drives the production `ClaudeRedraw` class, `claudeLookSays` and `claudeCheckSays`. Every look shows one
 * picture of any kind, Claude may have written its record again by the end of a check, and every pause is one action.
 *
 * Verifies:
 * - `aSlowClaudeIsWaitedFor`: a send that nothing stops is not given up early. While the box shows nothing but what it did
 *   before the paste, the Enter waits PASTE_DRAW_MS for the paste to be drawn; any other redraw has REDRAW_WAIT_MS. A
 *   record written again is no reason to end it.
 * - `noWaitIsTooLong`: the paste, its second check (herdr-core asks again) and the Enter wait for redraws REDRAW_WAIT_MS
 *   together, and for a paste that is not drawn PASTE_DRAW_MS.
 *
 * Bounds: 1 send, its paste checked twice and its Enter once, one picture a look, pauses that take 600 ms, and 2600 ms
 * while nothing of the paste is drawn (a timer can only be late), so that the second one of each ends past its limit.
 * Left out: what ends a send at once (a dialog, another conversation, somebody who types in Ovis or cuts it off), and a
 * picture that changes within a look: both are in `claude-redraw.tla.ts`.
 *
 * Traceability: `apps/host/core/claude-redraw.ts`, `apps/host/core/claude-live-box.ts` (`claudeInputLook`)
 */
import { type ClaudeBox, claudeCheckSays, type ClaudeInputLook, claudeLookSays, ClaudeRedraw, PASTE_DRAW_MS, REDRAW_WAIT_MS } from "../apps/host/core/claude-redraw.ts";

/** `tip`: Claude's own. `torn`: that tip in the middle of a redraw, so its colours say nothing. `missing`: no box. */
type Box = "tip" | "torn" | "ours" | "words" | "empty" | "missing";
const TIP = "❯ Try this";
const WORDS: Readonly<Partial<Record<Box, string>>> = { ours: "❯ [Pasted text #1 +2 lines]", words: "❯ my own words", empty: "❯", missing: "" };
const wordsOf = (seen: Box): string => WORDS[seen] ?? TIP;
const boxOf = (seen: Box): ClaudeBox => seen === "missing" ? "none" : seen === "empty" ? "empty" : seen === "ours" ? "folded" : "words";

/** what the send waited so far: for redraws, and for a paste of which nothing was drawn */
let forRedraws = 0;
let forThePaste = 0;
let step: "paste" | "paste again" | "Enter" | "over" = "paste";
/** Ovis pasted, and the box showed nothing but what it did before; and whether that was Claude's tip */
let undrawn = false;
let tipBefore = false;
let says: ClaudeInputLook = "redrawing";
let settleLook: ((look: ClaudeInputLook, again: boolean) => void) | null = null;
let settlePause: (() => void) | null = null;
let overlong = false;
let gaveUp = false;

const redraw = new ClaudeRedraw(() => forRedraws + forThePaste, (ms) => {
  // the clock moves only while the send waits, so it reads what the send has waited so far
  if (undrawn ? forThePaste + ms > PASTE_DRAW_MS : forRedraws + ms > REDRAW_WAIT_MS) overlong = true;
  return new Promise<void>((resolve) => { settlePause = resolve; });
});
/** One whole check: the look at the screen, and whether Claude's record is still the one it read. */
const check = async (): Promise<ClaudeInputLook> => {
  const seen = await new Promise<{ look: ClaudeInputLook; again: boolean }>((resolve) => { settleLook = (look, again) => { resolve({ look, again }); }; });
  says = seen.again ? "redrawing" : seen.look;
  return claudeCheckSays(seen.look === "ready" && !seen.again, seen.look, seen.again);
};

function ask(): void {
  void redraw.passes(check, () => true).then((passed) => {
    if (!passed) {
      if (says === "redrawing" && (undrawn ? forThePaste < PASTE_DRAW_MS : forRedraws < REDRAW_WAIT_MS)) gaveUp = true;
      step = "over";
    } else if (step === "paste") {
      step = "paste again";
      ask();
    } else if (step === "paste again") {
      step = "Enter";
      undrawn = true;
      redraw.pasted();
      ask();
    } else step = "over";
  });
}
ask();

/** `again`: Claude wrote its record again before the check ended, which only a look that passed goes on to read. */
export const finishLook = (seen: Box, again: boolean): void => {
  if (settleLook === null || (step !== "Enter" && seen === "ours")) return;
  const at = step === "Enter" ? "Enter" : "paste";
  const typed = seen === "torn" ? null : seen === "ours" || seen === "words";
  if (at === "Enter") for (const _read of ["first", "last"]) redraw.shows(wordsOf(seen), typed);
  const look = claudeLookSays({
    at, reads: [boxOf(seen), boxOf(seen)], settled: true, typed, holds: at === "Enter" && seen === "ours" && redraw.only(wordsOf(seen)), again: redraw.waited,
  });
  if (at === "paste" && look === "ready") redraw.untyped(seen === "missing" ? null : wordsOf(seen));
  if (at === "paste" && seen !== "missing") tipBefore = seen === "tip";
  // without its colours a tip is Claude's own only where it stood before the paste
  else if (at === "Enter" && !(seen === "empty" || seen === "missing" || seen === "tip" || (seen === "torn" && tipBefore))) undrawn = false;
  const done = settleLook;
  settleLook = null;
  done(look, again && look === "ready");
};

export const finishPause = (): void => {
  if (settlePause === null) return;
  const done = settlePause;
  settlePause = null;
  if (undrawn) forThePaste += 2600; else forRedraws += 600;
  done();
};

export const aSlowClaudeIsWaitedFor = (): boolean => !gaveUp;
export const noWaitIsTooLong = (): boolean => !overlong;
