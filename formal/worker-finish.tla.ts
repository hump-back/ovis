/**
 * Formal TLA-ts model of `WorkerFinishes` (`apps/host/core/worker-finish.ts`).
 *
 * Imports and drives the production class: an agent gives two others a task each, and every order is walked in which the
 * turns begin and end, a report comes, the book ends the task, somebody types and a terminal ends, while the agent that
 * gave the tasks finishes, stops on an error, goes on, is seen to have finished or is gone. A finish of a worker is up for telling until the worker
 * goes on; whoever tells it asks `alertOf` at any time after it (`alertLooks`), as a push does at each look and a page with
 * each frame. A finish of the agent that gave the tasks is alerted some time after it (`leadIsTold`), if it is one that
 * speaks for its workers: any other counts as too short to be told, and an error as one nobody chose to hear of. If that
 * agent is gone first, its alert is never told.
 *
 * Verifies:
 * - `onlyWhatWasToldIsHushed`: a finish nobody is told of has its report in, is of the task's own turn, is no person's, and
 *   the agent that gave the task has told a finish of its own since it had the report, or somebody saw that finish.
 * - `noneIsToldTwice`: a worker's finish is not alerted while that agent works on with its report, nor once it told its
 *   own; and that agent speaks for its workers only while it has a report that no finish it told has spoken for.
 * - `everyFinishIsHeardOf`: once all rest and nothing is waited for, no finish waits any longer.
 * - `waitsEnd`: no wait for that agent goes on while it works, nor for a finish that does not wait.
 *
 * Bounds: 2 workers with 1 task and 1 turn each, the first one's given first, or 1 worker with 2 turns that somebody types
 * into once; the agent that gave the tasks goes on once. With `--full` somebody may type into that agent and the first
 * worker's terminal may end, and with 1 worker that one also asks and the agent goes on twice. The waits all take HEARD_WITHIN_MS, so they end in the order they began, and none before that
 * agent's alert is out, which takes less (worker-finish.test.ts compares the two). Left out: a second task of a worker,
 * panes that move, workers that give tasks themselves, a runtime that is replaced, and the alerts of questions, which do
 * not ask (each has a test: worker-finish.test.ts, worker-finish-alerts.test.ts). A worker whose terminal ended cannot be
 * told of later, so nothing rings for it if the agent that went on with its report then stops on an error. And that agent
 * may go on, or be gone, within HEARD_WITHIN_MS of a finish it did tell and nobody saw: then its next one, or that of the
 * worker, tells the same work a second time, as the class cannot know that the first was told.
 *
 * Traceability: `apps/host/core/worker-finish.ts`, `apps/host/core/delegations.ts`, `apps/host/services/notify/push.ts`
 */
import { WorkerFinishes } from "../apps/host/core/worker-finish.ts";
import type { DelegationState } from "../packages/protocol/delegation.ts";
import type { FinishAlert } from "../packages/protocol/notify-policy.ts";
import { FULL } from "./bounds.ts";

const LEAD = "lead";
const PANES = ["one", "two"] as const;
type At = 0 | 1;

/** `finished`: with an alert that speaks for its workers still to go out; `told`: it did; `stopped`: at rest without one */
let lead: "works" | "stopped" | "finished" | "told" | "gone" = "works";
let leadTurns = 0;

interface Worker {
  status: "rests" | "works" | "asks" | "ended";
  turns: number;
  task: "none" | "open" | "ended";
  reported: boolean;
  /** the agent that gave the task was at work since the report */
  known: boolean;
  /** somebody typed into it, once; the turn at hand, or the last one, is then theirs, or the next one if it rested after its task */
  typed: boolean;
  persons: boolean;
  nextIsPersons: boolean;
  /** the turn at hand, or the last one, is not the task's */
  later: boolean;
  /** its finish is up for telling */
  due: boolean;
  /** that agent told a finish of its own since it knew of this one */
  spoken: boolean;
  /** and the wait for that is over, or somebody saw it: the next finish of that agent is about something else */
  settled: boolean;
  /** that agent did not tell of it in time, so it rings: a later finish of that agent is about something else */
  late: boolean;
}
const fresh = (): Worker => ({ status: "rests", turns: 0, task: "none", reported: false, known: false, typed: false, persons: false, nextIsPersons: false, later: false, due: false, spoken: false, settled: false, late: false });
const workers: [Worker, Worker] = [fresh(), fresh()];

let timers: { readonly run: () => void }[] = [];
let violation: string | null = null;
let told: string | null = null;

const finishes = new WorkerFinishes({
  atWork: () => lead === "works",
  changed: () => {},
  after: (_ms, run) => {
    const timer = { run };
    timers.push(timer);
    return () => { timers = timers.filter((other) => other !== timer); };
  },
});

const word = (at: At): FinishAlert | undefined => finishes.alertOf(PANES[at]);

function book(at: At, state: DelegationState): void {
  finishes.tasks([{ id: PANES[at], task_id: PANES[at], from: LEAD, from_agent: "claude", to: PANES[at], to_agent: "claude", summary: "", state, created_at: 0, updated_at: 0 }]);
}

/** Either a second worker, or a first one that somebody types into or that goes on after its task's turn: not both at once. */
const alone = (): boolean => workers[1].task === "none";
const plain = (): boolean => workers[0].turns < 2 && !workers[0].typed;

export const givesATask = (at: At): void => {
  const worker = workers[at];
  if (lead !== "works" || worker.task !== "none" || (at === 1 && (!plain() || workers[0].task === "none"))) return;
  worker.task = "open";
  book(at, "accepted");
};

export const workerWorks = (at: At): void => {
  const worker = workers[at];
  if (worker.task === "none" || worker.status !== "rests" || worker.turns >= (at === 0 && (worker.turns === 0 || alone()) ? 2 : 1)) return;
  if (worker.turns === 0 && worker.task === "ended") return;
  worker.turns += 1;
  worker.status = "works";
  worker.due = false;
  worker.later = worker.task === "ended";
  worker.persons ||= worker.nextIsPersons;
  finishes.status(PANES[at], "working");
};

export const workerAsks = (at: At): void => {
  const worker = workers[at];
  if (!FULL || at === 1 || worker.status !== "works" || !alone()) return;
  worker.status = "asks";
  finishes.status(PANES[at], "blocked");
};

/** An answer goes in while the pane asks; then it works on. */
export const isAnswered = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "asks") return;
  finishes.typed(PANES[at]);
  worker.status = "works";
  finishes.status(PANES[at], "working");
};

export const somebodyTypes = (at: At): void => {
  const worker = workers[at];
  if (at === 1 || worker.task === "none" || worker.status === "asks" || worker.status === "ended" || worker.typed || !alone()) return;
  worker.typed = true;
  if (worker.task === "ended" && worker.status === "rests") worker.nextIsPersons = true;
  else worker.persons = true;
  finishes.typed(PANES[at]);
};

/** The report comes amid a turn: the task's, or a later one nobody asked for. */
export const reports = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "works" || worker.reported) return;
  worker.reported = true;
  worker.known = lead === "works";
  worker.later = false;
  finishes.reported(PANES[at]);
};

/** Codex's task ends by its receipt, before the pane rests or after; that of others as the pane rests; the second one also before its worker began, as one that could not be sent. */
export const taskEnds = (at: At): void => {
  const worker = workers[at];
  if (worker.task !== "open" || (at === 0 && worker.turns === 0)) return;
  worker.task = "ended";
  book(at, worker.turns === 0 ? "failed" : "done");
};

export const workerRests = (at: At): void => {
  const worker = workers[at];
  if (worker.status !== "works") return;
  worker.status = "rests";
  worker.due = true;
  finishes.status(PANES[at], "done");
};

const seen = (): void => {
  if (lead !== "stopped") for (const worker of workers) if (worker.known) worker.spoken = worker.settled = true;
};

/** Somebody sees its last finish at a page: an alert of it that still waits is called off. */
export const leadIsSeen = (): void => {
  if (lead === "works" || lead === "gone") return;
  finishes.seen(LEAD);
  seen();
  if (lead === "finished") lead = "told";
};

/** `asked`: by somebody who typed into it. */
export const leadGoesOn = (asked: boolean): void => {
  if (lead === "works" || lead === "gone" || leadTurns >= (FULL && alone() ? 2 : 1) || (asked && !FULL)) return;
  leadTurns += 1;
  if (asked) {
    finishes.typed(LEAD);
    seen();
  }
  lead = "works";
  // before the wait is over the class cannot tell a finish that was told from one that was called off just now
  for (const worker of workers) { if (worker.reported) worker.known = true; if (!worker.settled) worker.spoken = false; }
  finishes.status(LEAD, "working");
};

/** `found`: Ovis read of it after a lost connection, which alerts nobody. */
export const leadRests = (how: "finishes" | "fails" | "found"): void => {
  if (lead !== "works") return;
  finishes.status(LEAD, how === "fails" ? "failed" : "done", how === "found");
  const speaks = how === "finishes" && finishes.alertOf(LEAD) === "long";
  lead = speaks ? "finished" : "stopped";
  if (speaks && workers.every((worker) => !worker.known || worker.settled || worker.late)) told ??= "speaks for its workers though nothing is new";
};

export const itWasAnError = (): void => {
  if (lead !== "finished") return;
  lead = "stopped";
  finishes.status(LEAD, "failed");
};

export const leadIsTold = (): void => {
  if (lead !== "finished") return;
  lead = "told";
  for (const worker of workers) if (worker.known) worker.spoken = true;
};

/** Its terminal ended or was closed, its agent went back to the shell, or another is in its pane: an alert not out yet is called off. */
export const leadIsGone = (): void => {
  if (lead === "gone") return;
  // before the wait is over the class cannot tell a finish that was told from one that is called off now
  for (const worker of workers) if (!worker.settled) worker.spoken = false;
  lead = "gone";
  finishes.left(LEAD);
};

/** The first of the waits is over. */
export const nobodyCameBack = (): void => {
  if (timers.length === 0 || lead === "finished") return;
  const before = [word(0), word(1)];
  timers.shift()!.run();
  for (const at of [0, 1] as const) {
    if (before[at] !== "held" || word(at) === "held") continue;
    if (word(at) === "told") { workers[at].settled = true; continue; }
    if (lead === "works" || workers[at].spoken) told ??= "given up though the other tells of it";
    workers[at].late = true;
  }
};

function hushed(worker: Worker): void {
  if (!worker.reported) violation ??= "hushed without a report";
  if (worker.persons) violation ??= "hushed though it is a person's";
  if (worker.later) violation ??= "hushed though it is of a later turn";
}

export const alertLooks = (at: At): void => {
  const worker = workers[at];
  if (!worker.due || worker.status === "ended" || word(at) === "held") return;
  worker.due = false;
  if (word(at) === "told") {
    hushed(worker);
    if (!worker.spoken) violation ??= "hushed though the other told nobody";
  } else if (worker.known && !worker.later && !worker.persons && !worker.late && (worker.spoken || lead === "works")) told ??= "told though the other tells of it";
};

export const terminalEnds = (at: At): void => {
  const worker = workers[at];
  if (!FULL || at === 1 || worker.status !== "rests" || !worker.due || worker.typed) return;
  finishes.ends(PANES[at]);
  if (word(at) === "told") {
    hushed(worker);
    if (!worker.known) violation ??= "hushed though the other never went on with it";
  }
  finishes.left(PANES[at]);
  worker.status = "ended";
  worker.due = false;
};

const over = (): boolean => lead !== "works" && lead !== "finished" && timers.length === 0 && workers.every((worker) => (worker.status === "rests" || worker.status === "ended") && worker.task !== "open");
const waiting = (at: At): boolean => workers[at].status === "rests" && word(at) === "held";

export const onlyWhatWasToldIsHushed = (): boolean => violation === null;
export const noneIsToldTwice = (): boolean => told === null;
export const everyFinishIsHeardOf = (): boolean => !over() || (!waiting(0) && !waiting(1));
export const waitsEnd = (): boolean => timers.length <= (lead === "works" ? 0 : Number(waiting(0)) + Number(waiting(1)));
