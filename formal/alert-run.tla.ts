/**
 * Formal TLA-ts model of `AlertRun` (`apps/host/services/notify/alert-run.ts`).
 *
 * Imports and drives the production `AlertRun` class directly, for one finish told to one phone, with a clock of its own.
 * `timePasses` runs the timers that come due, each at its exact time, up to the next minute or the next try, so the
 * two-second looks of a held alert run as they do in the app. The finish may have to wait for that of another agent first
 * (`waits`), for longer than a window holds it, from the start or once a try has failed. A person uses a window, leaves it, comes back; a page says
 * that somebody saw the finish, with a window in use by then or not yet; the pane goes on; a roster says that
 * the finish is over; the push service takes the alert or not. A try has three parts: `send` begins to read what to say,
 * `speaks` keeps the order of the checks in `alertFor` (`apps/host/services/notify/push.ts`), and `pushAnswered` ends it.
 *
 * Verifies:
 * - `nothingWrongWasTold`, judged as a push leaves: none leaves while it waits for another agent's finish; none while a
 *   window is in use, unless it was held for as long as an alert is since that wait was over; none after somebody saw the finish; none but a first one already being written after the pane went on
 *   or the roster denied it; none after one was taken.
 * - `whoLeftIsTold`: an alert that ends untold had a reason, and "a page said that it was seen" is one only where a window
 *   was in use then or later.
 * - `heldNoLongerThanNeeded`: held no longer than LEFT_MS and one look after the last use, or the wait for the other agent,
 *   ended, and never for `HELD_FOR` after that wait.
 * - `endsOnce`: `over` comes once, with no timer left and no try under way.
 *
 * Bounds: 1 phone, 1 further try after a minute, held for 170 seconds, 3 minutes of waiting for the other agent (4 with
 * `--full`, 1 where that begins after a failed try) and 1 use of a window then, 2 uses else (3 with `--full`), and one of
 * what ends a finish: it is seen, the pane goes on or the roster denies it. What people do falls on full minutes or while
 * a try is under way, which takes no time. `inUse` is one page's: PAGE_USE_LASTS_MS after the last key or pointer, or
 * until it is left. Left out: how a page knows that somebody saw the finish (apps/web/src/lib/sidebarActivity.tsx; the
 * word that it only has the pane in front never gets here), other lengths of the first wait and a roster's word during it,
 * several phones (each has its own waits), the wait a push service asks for, muting, and two pages at once.
 *
 * Traceability: `apps/host/services/notify/alert-run.ts`, `apps/host/services/notify/push.ts`
 */
import { AlertRun, HELD_LOOK_MS, LEFT_MS, type AlertTry, type AlertTryNow } from "../apps/host/services/notify/alert-run.ts";
import { PAGE_USE_LASTS_MS } from "../packages/protocol/notify-policy.ts";
import { FULL } from "./bounds.ts";

const HELD_FOR = 170_000;
const RETRY = 60_000;
const ACTS_EVERY = 60_000;
const FIRST_WAIT = 10_000;

let now = 0;
const timers: { readonly at: number; readonly ms: number; readonly run: () => void }[] = [];

/** the last key or pointer at the page; IDLE: too long ago; null: it is hidden or closed */
const IDLE = -PAGE_USE_LASTS_MS;
let usedAt: number | null = null;
let uses = 0;
/** it has to wait for the finish of another agent, until when at most (0: it never had to), and when that was over, if a look at it fell in that time */
let waits = false;
let waitsUntil = 0;
let noticed = false;
let waitedUntil = 0;
/** One that begins after a failed try needs only outlast the next one. */
const waitsAtMost = (): number => now > 0 ? ACTS_EVERY : (FULL ? 4 : 3) * ACTS_EVERY;
/** while the alert is held: since when no window is in use and it waits for nothing (null: one is, or it does) */
let awaySince: number | null = null;

let finish = 1;
let denied = false;
/** a page said that somebody saw the finish; `seen`: and a window was in use as it said so; `usedSince`: or at some time after */
let saidSeen = false;
let seen = false;
let usedSince = false;

let trying: { readonly stage: "reading" | "sent"; readonly wasOver: boolean; readonly now: AlertTryNow; readonly settle: (left: AlertTry<"phone">) => void } | null = null;
let heldSince: number | null = null;
let heldTooLong = false;
let taken = false;
let refusals = 0;
let gaveUp = false;
let ended = 0;
let endedUntold = false;
let violation: string | null = null;

const inUse = (): boolean => usedAt !== null && now - usedAt < PAGE_USE_LASTS_MS;

/** What the person did shows only in time: called after every change of the clock or the window. */
function lookAtTheWindow(): void {
  if (inUse()) {
    if (saidSeen) usedSince = true;
    awaySince = null;
    return;
  }
  if (waits) awaySince = null;
  else if (heldSince !== null) awaySince ??= now;
  if (usedAt !== null) usedAt = IDLE;
}

const over = (): boolean => ended > 0;

/** What an alert that ended leaves to look at is its timers: the rest is let go, so that all ends are one. */
function ends(): void {
  ended += 1;
  if (!taken && !gaveUp && !isOver() && !usedSince) endedUntold = true;
  run = null;
  now = 0;
  usedAt = heldSince = awaySince = null;
  waits = noticed = false;
  waitsUntil = waitedUntil = 0;
  uses = refusals = 0;
  saidSeen = seen = usedSince = denied = taken = gaveUp = false;
  finish = 1;
}

let run: AlertRun<"phone"> | null = new AlertRun<"phone">({
  clock: {
    now: () => now,
    after: (ms, fire) => {
      const timer = { at: now + ms, ms, run: fire };
      timers.push(timer);
      if (ms <= HELD_LOOK_MS && heldSince === null) { heldSince = now; awaySince = inUse() || waits ? null : now; }
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
  },
  retries: [RETRY],
  heldUntil: HELD_FOR,
  inUse,
  waits: () => { noticed ||= waits; return waits; },
  standing: () => true,
  about: () => finish,
  send: (_to, attempt) => new Promise((settle) => {
    heldSince = null;
    awaySince = null;
    trying = { stage: "reading", wasOver: finish > 1 || denied, now: attempt, settle };
  }),
  track: () => {},
  over: ends,
});

void run!.start(["phone"], FIRST_WAIT);

const isOver = (): boolean => seen || finish > 1 || denied;
/** Between the marks people act only while a try is under way, where it matters what came first. */
const onAMark = (): boolean => !over() && (now % ACTS_EVERY === 0 || trying !== null);

/** The finish is of an agent that works for another one, which is to tell its own: known from the start, or as its report comes after a try that failed. */
export const isAnothersToTell = (): void => {
  if (!onAMark() || waitsUntil > 0 || (now > 0 && refusals === 0) || uses > 1 || (now === 0 && uses > 0)) return;
  waits = true;
  waitsUntil = now + waitsAtMost();
  lookAtTheWindow();
};

/** That one will not tell it. */
export const isAnybodysAgain = (): void => {
  if (!onAMark() || !waits || now === 0) return;
  waits = false;
  // between two tries it can pass unseen: then the finish has been due since it came
  if (noticed) waitedUntil = now;
  lookAtTheWindow();
};

export const timePasses = (): void => {
  if (over() || trying !== null || (waits && now >= waitsUntil)) return;
  const until = (Math.floor(now / ACTS_EVERY) + 1) * ACTS_EVERY;
  while (trying === null) {
    let next = -1;
    for (let i = 0; i < timers.length; i += 1) if (timers[i]!.at <= until && (next < 0 || timers[i]!.at < timers[next]!.at)) next = i;
    if (next < 0) { now = until; break; }
    const [timer] = timers.splice(next, 1);
    now = timer!.at;
    lookAtTheWindow();
    if (heldSince !== null && ((!waits && now > waitedUntil + HELD_FOR) || (awaySince !== null && now - awaySince > LEFT_MS + HELD_LOOK_MS))) heldTooLong = true;
    timer!.run();
  }
  lookAtTheWindow();
};

export const usesAWindow = (): void => {
  if (!onAMark() || uses >= (waitsUntil > 0 ? 1 : FULL ? 3 : 2) || usedAt === now) return;
  uses += 1;
  usedAt = now;
  lookAtTheWindow();
};

export const leavesIt = (): void => {
  if (!onAMark() || usedAt === null) return;
  usedAt = null;
  lookAtTheWindow();
};

/** The word that the window is in use travels on another connection and may come later, or never: an older page says this with nobody there. */
export const pageSaysItWasSeen = (): void => {
  if (!onAMark() || isOver() || saidSeen) return;
  saidSeen = true;
  if (inUse()) seen = true;
  lookAtTheWindow();
  run?.read();
};

/** The pane works again or asks. Nothing calls off the alert of a terminal that ended: `about` has to tell. */
export const paneGoesOn = (callsOff: boolean): void => {
  if (!onAMark() || isOver() || (!callsOff && now < FIRST_WAIT)) return;
  finish = 2;
  if (!callsOff) return;
  run?.cancel();
};

export const rosterDeniesIt = (): void => {
  if (!onAMark() || isOver() || now < FIRST_WAIT) return;
  denied = true;
  run?.dropLate();
};

/** `alertFor` in push.ts, once the title and the prompt are read. */
export const speaks = (): void => {
  if (trying?.stage !== "reading") return;
  const { settle, now: attempt, wasOver } = trying;
  const { first, overtime, stopped } = attempt;
  if (stopped() || ((overtime || !first) && finish > 1)) { trying = null; settle([]); return; }
  if (waits || (!overtime && inUse())) { trying = null; settle("held"); return; }
  if (waits) violation ??= "told though the other is to tell it";
  if (inUse() && now < waitedUntil + HELD_FOR) violation ??= "told while a window is in use";
  if (seen || (saidSeen && inUse())) violation ??= "told after somebody saw it";
  if (wasOver || (!first && (finish > 1 || denied))) violation ??= "told though it is over";
  if (taken) violation ??= "told twice";
  trying = { ...trying, stage: "sent" };
};

export const pushAnswered = (answer: "taken" | "later" | "never"): void => {
  if (trying?.stage !== "sent") return;
  const { settle } = trying;
  trying = null;
  if (answer === "taken") taken = true;
  else refusals += 1;
  gaveUp = answer === "never" || refusals > 1;
  settle(answer === "later" ? [{ to: "phone", after: 0 }] : []);
};

export const nothingWrongWasTold = (): boolean => violation === null;
export const whoLeftIsTold = (): boolean => !endedUntold;
export const heldNoLongerThanNeeded = (): boolean => !heldTooLong;
export const endsOnce = (): boolean => ended <= 1 && (!over() || (timers.length === 0 && trying === null));
