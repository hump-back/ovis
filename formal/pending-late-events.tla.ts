/**
 * Formal TLA-ts model of herdr's late status events at the queue's turn gate (`apps/host/panes/pending-input.ts`), order B
 * of #4118. A snapshot can answer ahead of status events herdr sent before it, so the events of one turn may come after
 * the Enter that started the next. Drives the production `PendingInputs` with what `readTurnAgain` in
 * `apps/host/core/turn-looks.ts` does: herdr is asked again as an Enter is committed and, once its send is over, for each
 * event that may have shown its turn, one look at a time, and its answer comes any time later. A send reads the pane, commits
 * its Enter, and has it at the terminal and is over in steps of their own, as each runtime takes time to write a key, and herdr
 * may read the turn before late: that it runs up to the first commit, and that it is over up to that Enter. One look gets no
 * answer in time, and Ovis may find the turn over itself while herdr goes on reading work (a Claude with a subagent in the
 * background), which it tells the queue where that is news to it (status.ts `tellQueue`) and which overrules what a look says.
 * Verifies:
 * - `queueWaitsForTurnEvidence`: once an Enter is at the terminal the queue sends no message until herdr itself has since
 *   read the agent at work and then at rest, or the start timeout gave the messages back. Where a look of that wait got no
 *   answer to go by, a rest herdr's events told counts once anything has shown work since the Enter, as without looks, though
 *   either may be of the turn before.
 * - `queueGoesOn`: once herdr has read that and everything it sent has come, the next message is offered, also after a turn
 *   too short for any look at work. Only where no reading at all counted between the Enter and the end of its turn can
 *   nothing tell that turn from the one before: the start timeout then gives the messages back. Where a look got no answer,
 *   such a reading is one of work, which its event is too. A Send now that may have joined the turn before waits for the
 *   start timeout as well, and then the next message is offered: the queue reads the pane before it types that one
 *   (`apps/host/core/pending-dispatch.ts`), and puts it off behind a turn at work.
 * - `nothingHeldForALook`: the start timeout gives no message back while herdr is asked for what an event told.
 *
 * Bounds: one pane, three messages, two Enters, the first of them the queue's or a Send now, 2 changes herdr reads after an
 * Enter (3 at the larger bounds), 1 start timeout an Enter, within which herdr reads a turn that Enter starts and longer than a
 * look may take. One rare thing, in the first Enter's wait: an event of work is lost, Ovis reads a status or finds the turn over
 * itself (also after a lost event), or a look gets no answer. After it the second Enter is left to the larger bounds, and after
 * a lost event or a status Ovis read the start timeout is left out. Left out too: an agent that asks or leaves, a Codex restart,
 * a herdr that counts no turns, other pairs of the rare things (the `verify-turn-gate` explorer has these), and, as in its
 * README's `limit-slow-enter`, an agent that works between a commit and its Enter, and a status Ovis reads itself in between.
 */
import { PendingInputs, PENDING_START_TIMEOUT_MS } from "../apps/host/panes/pending-input.ts";
import { FULL } from "./bounds.ts";

const PANE = "p";
let clockMs = 1_000;
let nextId = 1;
let enters = 0;
let changes = 0;
let ownReads = 0;
let expired = false;
// herdr's side: what it reads, how many turns it has counted, and the events it sent that have not come yet
let reads: "working" | "idle" = "idle";
let turns = 0;
let onTheirWay: { status: "working" | "idle"; of: number }[] = [];
let eventLost = false;
/** what herdr has read of the turn before the first Enter, which the agent has ended */
let before: "nothing" | "work" | "rest" = "nothing";
/** the look herdr was asked for, whether that was after the last Enter's send, what was told by then (`toldOwnWork`) and since
 * (`restSince`), and its answer once it has one */
let look: { token: object; enter: number; later: boolean; overtaken: boolean; toldOwnWork: boolean; restSince: boolean; answer: { status: "working" | "idle"; turns: number; during: boolean } | null } | null = null;
/** what herdr has yet to read of the turn the last Enter started */
let needs: "nothing" | "work" | "rest" = "nothing";
let sentEarly = false;
/** the last reading made between the last Enter and the end of its turn that has counted, work before any other */
let placed: "nothing" | "rest" | "work" = "nothing";
/** a look of the last Enter's wait got no answer to go by; and what was told since that Enter was committed */
let unanswered = false;
let noAnswers = 0;
/** the event of work of the turn that Enter started has been told, and no look asked since has been answered */
let toldOwnWork = false;
let told: "nothing" | "work" | "end" = "nothing";
/** Ovis itself has found the turn over, and herdr reads work on */
let over = false;
let heldForALook = false;

const pending = new PendingInputs<string, null>(() => {}, () => clockMs, PENDING_START_TIMEOUT_MS, () => `m${String(nextId++)}`);
const rows = ["X", "Y", "Z"].map((text) => pending.enqueue("a", PANE, nextId, text, null, { agent: "pi", terminalId: "t1", session: null }));
const FIRST = rows[0]!;
pending.status(PANE, "idle");

/** the send under way, and whether it read the turn before at work */
let send: { item: typeof FIRST; steering: boolean; committed: boolean } | null = null;
/** whether the last Enter is one that read the turn before at work */
let joining = false;

/** What seldom happens comes once, in the first Enter's wait, before its start timeout. Ovis's verdict may follow a lost event. */
const rare = (): boolean => eventLost || ownReads > 0 || noAnswers > 0 || over;
const mayBeRare = (): boolean => enters < 2 && !expired && !rare();
const mayFindItOver = (): boolean => mayBeRare() || (eventLost && enters < 2 && !over);
/** Whether a look of this run may still get no answer, or has got none: what was told is kept for that alone. */
const mayMiss = (): boolean => !eventLost && ownReads === 0;
const missesNoMore = (): void => {
  told = "nothing";
  toldOwnWork = false;
  if (look !== null) look = { ...look, toldOwnWork: false, restSince: false };
};

/** herdr reads the agent, after the last Enter. */
const seen = (): void => {
  if (needs === "work" && reads === "working") needs = "rest";
  else if (needs === "rest" && reads === "idle") needs = "nothing";
};

/** readTurnAgain: herdr is asked as soon as the class wants a look and none is under way. */
const askHerdr = (): void => {
  if (look !== null) return;
  const token = pending.look(PANE);
  if (token !== null) look = { token, enter: enters, later: send === null, overtaken: false, toldOwnWork, restSince: false, answer: null };
};

const tells = (status: "working" | "idle"): void => {
  if (!mayMiss()) return;
  if (status === "working") told = "work";
  else if (told === "work") told = "end";
};

/** No answer the queue can go by came: herdr's events count for the wait the look was for. */
const goesByEvents = (): void => {
  if (look === null) return;
  const { token, enter, overtaken } = look;
  look = null;
  pending.unanswered(PANE, token);
  if (enter === enters && !overtaken) {
    unanswered = true;
    // a rest read is a mark for the next look alone: the events show this turn by its own work, or the start timeout decides
    placed = toldOwnWork ? "work" : placed === "rest" ? "nothing" : placed;
    // a rest told before a Send now's own turn leaves that turn a start timeout from now
    if (joining && pending.next(PANE) === null) expired = false;
  }
  timerRuns();
  askHerdr();
};

/** server-core.ts: every 100 ms */
const timerRuns = (): void => {
  if (!expired || send !== null) return;
  pending.expire();
  if ((joining && needs === "work") || !pending.list("a", PANE).some((message) => message.state === "queued")) needs = "nothing";
};

export const herdrReadsTheTurnBefore = (): void => {
  if (before !== "nothing" || enters > 0) return;
  before = "work";
  reads = "working";
  onTheirWay = [...onTheirWay, { status: reads, of: enters }];
};

export const herdrReadsTheEndOfTheTurnBefore = (): void => {
  if (before !== "work") return;
  before = "rest";
  turns += 1;
  reads = "idle";
  onTheirWay = [...onTheirWay, { status: reads, of: enters }];
};

export const queueTakesUpTheNext = (): void => {
  if (enters >= 2 || (enters === 1 && !FULL && rare()) || send !== null || over) return;
  const item = pending.next(PANE);
  if (item === null || !pending.claim(item, true)) return;
  if (reads === "working") {
    pending.observe(PANE, "working", pending.mark(PANE));
    pending.settle(item, { code: "pending_wait", message: "The agent is working again" }, false, true);
    return;
  }
  if (needs !== "nothing" && !(unanswered && told === "end")) sentEarly = true;
  send = { item, steering: false, committed: false };
};

export const sendNowReadsThePane = (): void => {
  if (enters > 0 || send !== null || !pending.claim(FIRST, false)) return;
  pending.observe(PANE, reads, pending.mark(PANE));
  send = { item: FIRST, steering: reads === "working", committed: false };
};

export const enterIsCommitted = (): void => {
  if (send === null || send.committed) return;
  enters += 1;
  joining = send.steering;
  send = { ...send, committed: true };
  pending.committing(send.item, joining);
  placed = "nothing";
  expired = false;
  unanswered = false;
  toldOwnWork = false;
  told = "nothing";
  // a turn whose end only events told, too early, runs into this Enter's: herdr reads nothing of it before that Enter
  needs = "nothing";
  if (look !== null) look = { ...look, later: false };
  askHerdr();
};

export const enterReachesTheTerminal = (): void => {
  if (send === null || !send.committed) return;
  const { item } = send;
  send = null;
  before = "rest";
  needs = "work";
  seen();
  pending.settle(item);
  askHerdr();
};

export const herdrReadsChange = (): void => {
  if (needs === "nothing" || changes >= (FULL ? 3 : 2) || over) return;
  changes += 1;
  if (reads === "working") turns += 1;
  reads = reads === "working" ? "idle" : "working";
  onTheirWay = [...onTheirWay, { status: reads, of: enters }];
  seen();
};

export const eventComes = (): void => {
  const [event, ...rest] = onTheirWay;
  if (event === undefined) return;
  onTheirWay = rest;
  // status.ts reportStatus: work of a turn Ovis has found over is told as the rest Ovis reads itself
  if (over && event.status === "working") {
    tells("idle");
    if (look !== null) look = { ...look, overtaken: true };
    pending.status(PANE, "idle");
    askHerdr();
    return;
  }
  tells(event.status);
  if (event.status === "idle" && look !== null && mayMiss()) look = { ...look, restSince: true };
  if (event.status === "working" && mayMiss() && enters > 0 && event.of === enters && send === null) {
    toldOwnWork = true;
    if (unanswered) placed = "work";
  }
  pending.heard(PANE, event.status);
  askHerdr();
};

/** herdr's subscription ended and began again: an event of work in between never comes. */
export const eventOfWorkIsLost = (): void => {
  const [event, ...rest] = onTheirWay;
  if (!mayBeRare() || event?.status !== "working") return;
  eventLost = true;
  missesNoMore();
  onTheirWay = rest;
};

export const herdrAnswers = (): void => {
  if (look === null || look.answer !== null) return;
  look = { ...look, answer: { status: reads, turns, during: needs !== "nothing" } };
  seen();
};

export const answerComes = (): void => {
  if (look === null || look.answer === null) return;
  const { token, later, answer, overtaken, toldOwnWork: toldBefore, restSince } = look;
  if (over && answer.status === "working") { goesByEvents(); return; }
  look = null;
  if (later && !overtaken && toldBefore) toldOwnWork = false;
  // nothing says whether herdr read this work before or after the rest it told meanwhile
  if (later && !overtaken && answer.status === "working" && mayMiss()) told = restSince ? "end" : "work";
  if (later && !overtaken && answer.during && placed !== "work") placed = answer.status === "working" ? "work" : over ? placed : "rest";
  pending.reread(PANE, token, answer.status, answer.turns);
  timerRuns();
  askHerdr();
};

/** readTurnAgain: herdr has not answered a look within LOOK_TIMEOUT_MS. */
export const lookGetsNoAnswer = (): void => {
  if (look === null || !mayBeRare()) return;
  noAnswers += 1;
  goesByEvents();
};

/** The transcript shows the turn over, while herdr goes on reading work. */
export const ovisFindsTheTurnOver = (): void => {
  if (!mayFindItOver() || send !== null || reads !== "working" || needs !== "rest") return;
  over = true;
  needs = "nothing";
  // herdr will tell no rest: where nothing has shown this turn at work, the start timeout decides
  if (placed === "rest") placed = "nothing";
  if (pending.current(PANE) === "idle") return;
  tells("idle");
  if (look !== null) look = { ...look, overtaken: true };
  pending.status(PANE, "idle");
  askHerdr();
};

/** A reading of Ovis's own, taken and told at once. */
export const ovisReads = (): void => {
  if (enters === 0 || !mayBeRare() || send?.committed) return;
  ownReads += 1;
  missesNoMore();
  if (reads === "working") placed = "work";
  if (look !== null) look = { ...look, overtaken: true };
  seen();
  tells(reads);
  pending.status(PANE, reads);
};

export const startTimeoutPasses = (): void => {
  // the look asked as the Enter was committed is long over by then
  if (!mayMiss() || enters === 0 || send !== null || expired || (needs !== "work" && placed !== "nothing" && !joining) || (look !== null && !look.later)) return;
  expired = true;
  clockMs += PENDING_START_TIMEOUT_MS + 1;
  const queued = (): number => pending.list("a", PANE).filter((message) => message.state === "queued").length;
  const before = queued();
  timerRuns();
  if (look?.enter === enters && !look.overtaken && queued() < before) heldForALook = true;
};

export const queueWaitsForTurnEvidence = (): boolean => !sentEarly && (needs === "nothing" || (joining && expired) || (unanswered && told === "end") || pending.next(PANE) === null);

export const queueGoesOn = (): boolean => send !== null || needs !== "nothing" || (!expired && (placed === "nothing" || joining)) || onTheirWay.length > 0 || look !== null || pending.next(PANE) !== null
  || !pending.list("a", PANE).some((message) => message.state === "queued");

export const nothingHeldForALook = (): boolean => !heldForALook;
