/**
 * Formal TLA-ts model of a task given to an agent the runtime calls at rest while it asks its person something (Pi on
 * herdr, `asksAtRest`).
 *
 * Drives the production `CardWaits` (`apps/host/panes/card-waits.ts`), `RestLooks` (`apps/host/panes/rest-looks.ts`) and
 * `DelegationBook` (`apps/host/core/delegations.ts`), joined here in the order `reportStatus`, `cardChanged` and `cardTick`
 * of `apps/host/core/status.ts` join them. One agent works, asks up to twice, is answered from a card or in its terminal,
 * and ends its turn. The runtime tells its status late: `done` while it asks and once it is over, `working` while it works,
 * and the `done` of a question even once that was answered.
 * A read of the screen is in flight between `startsRead` and `endsRead`, and shows the screen as it began.
 *
 * Verifies:
 * - `endsOnlyWithTheTurn`: the task ends only once the turn is over: never over an open question, nor by the rest that was
 *   told over a question answered since.
 * - `aTurnThatIsOverEndsTheTask`: a turn that is over, and told so, ends its task: after two reads of the screen (one where
 *   no second is due), the time an agent may take to be told at work again, and one read more.
 * - `anOpenQuestionIsTold`: once a read that began over the question returned, the task waits for its person.
 *
 * Bounds: 1 pane, 2 questions in the same words, 3 reads while the turn goes on and up to 3 once it is over, and RESUME_MS
 * passes once. With `--full` the last of the first 3 reads may fail while a question stands (any of them failing takes more than
 * 3 GB). No read before the first question, and no turn without one.
 * Assumed of the runtime, not checked: it tells an agent at work within RESUME_MS of the answer, and a read of the screen
 * that succeeds begins within LOOK_MS (else that rest is told unread).
 * Known weakness, left out: a question answered in its terminal before any read saw it, so that the rest told over it ends
 * the task. It takes an answer typed within about half a second. Left out too: other failed reads, a pane that moves or
 * closes, a change of agent or conversation, and web push.
 *
 * Traceability: `apps/host/panes/card-waits.ts`, `apps/host/panes/rest-looks.ts`, `apps/host/core/status.ts`
 */
import { DelegationBook, type SendResult } from "../apps/host/core/delegations.ts";
import { CardWaits, RESUME_MS, type CardRead, type Roster } from "../apps/host/panes/card-waits.ts";
import { LOOK_MS, RestLooks } from "../apps/host/panes/rest-looks.ts";
import { DELEGATION_ENDED } from "../packages/protocol/delegation.ts";
import type { HerdrPane } from "../packages/protocol/protocol.ts";
import { FULL } from "./bounds.ts";

const PANE = "p1";
/** reads begun while the turn goes on, or is not told as over */
const READS = 3;

let agent: "works" | "asks" | "over" = "works";
let asked = 0;
/** what the runtime told last */
let told: "working" | "done" = "working";
let clock = 0;
let reads = 0;
let failed = false;
let read: { readonly saw: number; readonly settle: (found: CardRead) => void } | null = null;
let ticking = false;
/** reads begun over a turn that is over and told so (3: one after `calmPassed`), and whether RESUME_MS passed once those due were made */
let calm = 0;
let calmPassed = false;
/** the read that ended last began and ended over this question */
let sawOpen = 0;
let endedEarly = false;
/** a question was answered from its card while the runtime had yet to tell the rest over it */
let restToCome = false;
let timer: { readonly at: number; readonly run: () => void } | null = null;

const paneNow = (): HerdrPane => ({ pane_id: PANE, agent: "pi", agent_status: told }) as HerdrPane;
const roster: Roster = { all: () => [paneNow()], pane: paneNow, lifetime: () => 0 };
const shown = (): number => agent === "asks" ? asked : 0;
/** every question has the words of the first, and an asking of its own */
const card = (n: number): CardRead => n === 0 ? null : { kind: "permission", id: "words", asking: `asking:${String(n)}`, rests: true };

let sending: { readonly ends: (result: SendResult) => void } | null = null;
const book = new DelegationBook({
  waiting: () => cards.waiting(PANE),
  send: () => ({ scope: "s", abort: () => {}, done: new Promise((ends) => { sending = { ends }; }) }),
  publish: ({ delegations }) => { if (agent !== "over" && delegations.some(({ state }) => DELEGATION_ENDED.has(state))) endedEarly = true; },
  now: () => 0,
  newId: () => "d1",
  running: () => true,
  successor: () => Promise.resolve(undefined),
  schedule: () => () => {},
});
const rests = new RestLooks((ms, run) => {
  if (ms === LOOK_MS) return () => {};
  const mine = { at: clock + ms, run };
  timer = mine;
  return () => { if (timer === mine) timer = null; };
}, () => clock);
const tell = (): void => { book.observe({ type: "pane-status", pane_id: PANE, agent_status: cards.status(PANE, told) }); };
const cards: CardWaits = new CardWaits(
  async () => {
    const looked = told === "done" ? rests.begin(PANE) : undefined;
    const found = await new Promise<CardRead>((settle) => { read = { saw: shown(), settle }; });
    looked?.(found !== undefined);
    return found;
  },
  (_pane, waiting, next) => { if (told !== "done" || !(next || (!waiting && rests.waits(PANE)))) tell(); },
  undefined,
  () => clock,
);

book.delegate({ pane: "p0", terminal: "t0" }, PANE, "work", "k", null, { from: "codex", to: "pi", status: "idle" },
  { binding: "b", terminal: "t1", agent: "pi", pid: 1, start: 1 });
for (const state of ["accepted", "outcome_unknown"] as const) book.receipt({ type: "task-receipt", pane_id: PANE, request_id: "d1", state }, "s");
tell();
sending!.ends({ sent: true });

const open = (): boolean => !DELEGATION_ENDED.has(book.get("d1")!.state);

export const asks = (): void => {
  if (!open() || agent !== "works" || asked >= 2) return;
  asked += 1;
  agent = "asks";
};

/** Answered from its card, which is told once the card has gone, or in its terminal, where a read saw this very question. */
export const isAnswered = (from: "card" | "terminal"): void => {
  if (!open() || agent !== "asks" || (from === "terminal" && cards.askingOf(PANE) !== `asking:${String(asked)}`)) return;
  agent = "works";
  sawOpen = 0;
  if (from === "terminal") return;
  restToCome = told === "working";
  rests.answered(PANE);
  cards.answer(PANE, cards.generation(PANE), `asking:${String(asked)}`, 0, cards.askingOf(PANE));
};

export const turnEnds = (): void => { if (open() && agent === "works" && asked > 0) agent = "over"; };

/** The runtime tells the status as it is now, or late the rest over a question that is answered. */
export const runtimeTells = (what: "now" | "late"): void => {
  if (what === "late" && !restToCome) return;
  const now = what === "now" && agent === "works" ? "working" : "done";
  if (!open() || now === told) return;
  restToCome = false;
  cards.reported(PANE, now);
  if (now === "working") rests.forget(PANE);
  told = now;
  cards.resumed(PANE);
  if (now === "done") rests.told(PANE, () => { if (told === "done") tell(); });
  else tell();
};

const readable = (): boolean => told === "working" || rests.owes(PANE);
const readNow = (): boolean => cards.waiting(PANE) || readable();

export const startsRead = (): void => {
  const after = agent === "over" && told === "done";
  if (!open() || ticking || asked === 0 || !readNow() || (after ? calm >= (calmPassed ? 3 : 2) : reads >= READS)) return;
  if (!after) reads += 1;
  ticking = true;
  void cards.tick(roster, readable).then(() => { ticking = false; read = null; rests.settle(); });
};

/** It shows the screen as it began, or (with `--full`, once) it fails. */
export const endsRead = (fails: boolean): void => {
  if (read === null || (fails && (!FULL || failed || agent !== "asks" || reads < READS))) return;
  const { saw: began, settle } = read;
  read = null;
  if (fails) {
    failed = true;
    sawOpen = 0;
    return settle(undefined);
  }
  sawOpen = began === shown() ? began : 0;
  if (agent === "over" && told === "done" && began === 0) calm = calmPassed ? 3 : Math.min(calm + 1, 2);
  settle(card(began));
};

/** RESUME_MS pass, once: the runtime has told what the agent does by then. */
export const timePasses = (): void => {
  if (!open() || clock >= RESUME_MS || (told === "done") === (agent === "works")) return;
  clock += RESUME_MS;
  restToCome = false;
  if (!ticking && (calm === 2 || (calm === 1 && !readNow()))) calmPassed = true;
  if (timer === null || timer.at > clock) return;
  const due = timer;
  timer = null;
  due.run();
};

export const endsOnlyWithTheTurn = (): boolean => !endedEarly;
export const aTurnThatIsOverEndsTheTask = (): boolean => ticking || calm < 3 || !open();
export const anOpenQuestionIsTold = (): boolean => ticking || !open() || sawOpen === 0 || sawOpen !== shown() || book.get("d1")!.waiting === true;
