/**
 * Formal TLA-ts model of a launch's first message while its Claude is still starting
 * (`apps/host/core/claude-start.ts`, used by `pending.ts` and `pending-launch.ts`).
 *
 * Imports and drives the production `createClaudeStart`. Claude may ask a question as it starts, shows its box, and names
 * its conversation in its own record; every read of the screen, of that record and of the process in front takes effect
 * as it is asked for and is told later, so between any two of them the person can answer the question, type words, say
 * /clear, or have a message that came later sent first, a /clear too; another Claude can take the terminal, started where
 * Ovis sees no typing (Herdr's own window); the page can go; the runtime can report the pane at rest; and the person can
 * press Send now. The launch knows its process, or it answered before that stood in front, as Herdr 1 does.
 *
 * Verifies
 * - `goesOnlyWhereItWasMeantTo`: by itself the message goes only into the first conversation of the launched process, never
 *   under a question, nor beside words of the person's, nor after the page that asked for it has gone. The one other
 *   conversation it may go into is an empty one, too: that of a /clear said before a look has seen the question before it
 *   answered (up to a second), which counts as part of that answer.
 * - `goesByItself`: once Claude has named its conversation and nobody typed anything but answers, the message has gone after
 *   one more look, and is not left waiting where nothing looks any more; also where Send now was pressed before that.
 * - `anAnswerIsNoTyping`: an answer to a question that a look saw never holds the message as typing does.
 * - `neverWaitsUnseen`: where Claude named nothing within the bound, the message says so: it is held, not left waiting with
 *   nothing that looks.
 * - `holdsOnlyLateOnes`: it says so only after the bound, and not in the look that first saw a conversation: the queue takes
 *   that one a moment later.
 * - `sendNowIsNoDeadButton`: once Claude has named a conversation, a Send now of a held message is refused only for words in the box, for
 *   another Claude, or for a conversation the message was bound to and that is over.
 *
 * Bounds: 1 message, 1 question, and one of these: words are typed, a /clear, a later message that clears, another Claude,
 * the page goes, or the bound passes. A process not known is taken only where another Claude can come. Presses, looks and
 * status events are not bounded.
 * Assumes, as measured with 2.1.354: what is typed ahead of the box, /clear and Enter too, stays in it as words; the record
 * names a new conversation as /clear is done. The launched Claude runs with arguments of its own launch, another one never.
 * Written out here: the queue's own steps around the start (`drainPending`, `learnLaunched`, `bindLaunched`, the claim, and
 * the look before the write at the record, the box and the question), which `claude-selection.test.ts` and
 * `pending-input-submit.contract.test.ts` run for real, and `pending-turn-gate.tla.ts` and `PendingLease.tla` check further.
 * Left out: a launched Claude whose arguments cannot be read, which is held as another one is; the moment between the look
 * before the write and the bytes; words that were sent and began a turn; and a screen or a record that cannot be read.
 *
 * Traceability: `apps/host/core/claude-start.ts`, `apps/host/core/pending-launch.ts`, `apps/host/core/pending.ts`
 * (`queueFirstMessage`, `drainPending`), `apps/host/core/pending-frames.ts` (`pending-action`)
 */
import { CLAUDE_NOT_STARTED, CLAUDE_START_MS, createClaudeStart, goesOnceStarted, type PaneInput, TYPED_WHILE_CLAUDE_STARTED } from "../apps/host/core/claude-start.ts";

type Item = Parameters<ReturnType<typeof createClaudeStart>["watch"]>[0];
type Identity = Parameters<ReturnType<typeof createClaudeStart>["bind"]>[1];

/** the launched Claude, as the terminal shows it; `named`: its record names its conversation */
let claude: "starting" | "asks" | "box" | "named" = "starting";
let conversation: "first" | "cleared" = "first";
/** another Claude in front, in the launched one's place */
let other = false;
let words = false;
let page = true;
let late = false;
/** what the person did once, and the count of their keys */
let typed = 0;
let sent = 0;
let asked = false;
let wrote = false;
/** a look saw the question before its answer came */
let questionSeen = false;
let missedQuestion = false;
/** no look has seen the question answered yet */
let answering = false;
let clearedWithAnswer = false;
/** what came between so far */
type Trouble = "words" | "clear" | "message" | "another" | "page" | "late";
let trouble: Trouble | null = null;
/** the last conversation that any read of the record saw */
let seen: string | undefined = undefined;

let code: string | null = null;
/** a look for a conversation was told of one */
let told = false;
/** the last look was the first that was */
let justTold = false;
/** the message was called not started right after that look */
let hasty = false;
let ended = false;
let wrong: string | null = null;
let dead: string | null = null;
/** a whole look began and ended since anything changed in the terminal */
let looked = false;
let watching = false;
let created = false;

/** the reads under way, and the wait between two looks */
let steps: (() => void)[] = [];
let wakeUp: (() => void) | null = null;
let lane = 0;
let drains = 0;
let again = false;

Object.assign(globalThis, { Bun: { sleep: () => new Promise<void>((resolve) => { wakeUp = resolve; }) } });
Date.now = () => late ? CLAUDE_START_MS : 0;

const step = (): Promise<void> => new Promise((resolve) => { steps.push(resolve); });
/** The message has gone, or was refused for good: nothing that follows tells more. */
const over = (): boolean => item.message.state === "sending" || ended;
const may = (what: Trouble): boolean => {
  if (over() || (trouble !== null && trouble !== what)) return false;
  trouble = what;
  return true;
};
/** Somebody or Claude did something in the terminal. */
const changed = (): void => { looked = false; };
const keys = (): void => { typed += 1; changed(); };

const record = (): string | undefined => other ? "another" : claude === "named" ? conversation : undefined;
const pid = (): number => other ? 2 : 1;
const item = { paneId: "p", message: { state: "queued" }, identity: {} } as unknown as Item;

async function read(): Promise<Identity> {
  const now = { processPid: pid(), claudeSelection: record(), claudeSession: record() } as Identity;
  if (now.claudeSelection !== undefined) seen = now.claudeSelection;
  await step();
  return now;
}
function hold(_item: Item, fault: { code: string }): void {
  if (item.message.state !== "queued" && item.message.state !== "held") return;
  item.message.state = "held";
  code = fault.code;
  if (justTold && code === CLAUDE_NOT_STARTED.code) hasty = true;
}
const end = (): void => { hold(item, { code: "changed" }); ended = true; };

const start = createClaudeStart({
  input: () => ({ typed, sent }),
  own: async (_pane, processes: Identity) => processes.processPid === 1,
  asks: async () => {
    const up = claude === "asks" && !other;
    if (up) questionSeen = true;
    await step();
    if (!up) answering = false;
    return up;
  },
  named: async () => {
    const there = (await read()).claudeSelection !== undefined;
    justTold = there && !told;
    told ||= there;
    return there;
  },
  conversation: () => seen,
  launched: () => true,
  open: () => !ended && (item.message.state === "queued" || item.message.state === "held"),
  drain, hold,
});

/** One task of the pane's lane after the other. */
let last: Promise<void> = Promise.resolve();
function serialize(task: () => Promise<void>): void {
  lane += 1;
  last = last.then(task).then(() => { lane -= 1; });
}

/** `targetChanged`: another process than the one learned, or another conversation than the one bound. */
const changedTarget = (now: Identity): boolean => (item.identity.processPid != null && now.processPid !== item.identity.processPid)
  || (item.identity.claudeSelection !== undefined && now.claudeSelection !== item.identity.claudeSelection);
/** `learn`: the first process seen, and the first conversation. */
function learn(now: Identity): void {
  item.identity.processPid ??= now.processPid;
  item.identity.claudeSession ??= now.claudeSession;
}
/** `learnLaunched`'s and `bindLaunched`'s part: what a read teaches the message, and whether Claude is still to name one. */
async function bind(always: boolean): Promise<"bound" | "wait" | "changed"> {
  const now = await read();
  if (changedTarget(now)) return "changed";
  learn(now);
  if (always || start.unbound(item)) await start.bind(item, now, now);
  return start.unnamed(item) ? "wait" : "bound";
}
/** The look before the write: what is in front, its conversation, its box and a question on the screen. */
function refusal(now: Identity): string | null {
  if (changedTarget(now) || changedTarget({ processPid: pid(), claudeSelection: record() } as Identity)) return "changed";
  return claude === "asks" ? "asks" : words ? "draft" : null;
}
function drain(): void {
  if (drains > 0) { again = true; return; }
  drains = 1;
  serialize(async () => {
    if (!ended && await bind(true) === "changed") end();
    if (item.message.state === "queued" && page) {
      const bound = await bind(false);
      if (bound === "changed") end();
      else if (bound === "bound" && item.message.state === "queued") {
        const no = refusal(await read());
        if (no === "changed") end();
        else if (no !== null) hold(item, { code: no });
        else if (item.message.state === "queued") {
          item.message.state = "sending";
          if (other) wrong = "went to another Claude";
          else if (claude !== "named") wrong = `typed while Claude is ${claude}`;
          else if (conversation !== "first" && !clearedWithAnswer) wrong = "went into another conversation";
          else if (words) wrong = "typed beside the person's words";
        }
      }
    }
    drains = 0;
    if (again) { again = false; drain(); }
  });
}

/** `queueFirstMessage`, once the launch answered: with its process in front, or before that. */
export const create = (knowsProcess: boolean): void => {
  if (created || !(knowsProcess || may("another"))) return;
  created = true;
  const from: PaneInput = { typed: 0, sent: 0 };
  serialize(async () => {
    const now = await read();
    if (knowsProcess) item.identity.processPid = 1;
    start.begin(item, from);
    if (!page) hold(item, { code: "unattended" });
    if (!changedTarget(now)) {
      learn(now);
      await start.bind(item, now, now);
    }
    watching = start.unnamed(item);
    start.watch(item);
    drain();
  });
};

export const goOn = (which: 0 | 1): void => {
  const go = steps[which];
  if (go === undefined || over()) return;
  steps = steps.filter((one) => one !== go);
  go();
};
const resting = (): boolean => created && steps.length === 0 && lane === 0;
/** The wait between two looks ends. */
export const lookAgain = (): void => {
  if (wakeUp === null || over()) return;
  const wake = wakeUp;
  wakeUp = null;
  if (resting()) looked = true;
  wake();
};

export const question = (): void => { if (!over() && claude === "starting" && !asked && !other) { claude = "asks"; asked = true; changed(); } };
export const answer = (): void => { if (!over() && claude === "asks" && !other) { claude = "starting"; answering = true; missedQuestion = !questionSeen; keys(); } };
export const boxShows = (): void => { if (!over() && claude === "starting" && !other) { claude = "box"; changed(); } };
export const names = (): void => { if (!over() && claude === "box" && !other) { claude = "named"; changed(); } };
export const typeWords = (): void => { if (!wrote && claude !== "asks" && !other && may("words")) { words = wrote = true; keys(); } };
export const clear = (): void => {
  if (conversation !== "first" || other || words || (claude !== "box" && claude !== "named") || !may("clear")) return;
  conversation = "cleared";
  clearedWithAnswer = answering;
  keys();
};
/** Send now on a message that came later, or an agent's: a /clear. */
export const laterMessage = (): void => { if (conversation === "first" && claude === "named" && !other && !words && may("message")) { conversation = "cleared"; sent += 1; changed(); } };
/** Nothing of the first Claude is seen again: how far it had come makes no other state. */
export const anotherClaude = (): void => {
  if (other || !may("another")) return;
  other = asked = true;
  claude = "named";
  words = answering = missedQuestion = false;
  changed();
};
export const pageGoes = (): void => { if (page && may("page")) { page = false; if (created) hold(item, { code: "unattended" }); } };
export const boundPasses = (): void => { if (created && !late && may("late")) late = true; };
/** A status event of the runtime. */
export const paneRests = (): void => { if (resting() && item.message.state === "queued") drain(); };

/** What the press was for: a refusal is right where it changed before the message went. */
const terminal = (): string => [typed, sent, other].join(" ");
export const sendNow = (): void => {
  if (!resting() || over() || goesOnceStarted(item)) return;
  const steered = seen;
  const could = claude === "named" && !other && !words && steered === record()
    && (item.identity.claudeSelection === undefined || item.identity.claudeSelection === record());
  serialize(async () => {
    const before = terminal();
    const refused = await (async (): Promise<string | null> => {
      const bound = await bind(false);
      if (bound !== "bound") return bound;
      if (item.identity.claudeSelection === undefined) {
        if (item.message.state !== "held" || steered === undefined || item.identity.claudeRecovery !== steered) return "changed";
        item.identity.claudeSelection = steered;
      }
      return refusal(await read());
    })();
    if (refused === null) item.message.state = "sending";
    else hold(item, { code: refused });
    if (refused !== null && could && terminal() === before) dead = refused;
  });
};

const nobodyInterfered = (): boolean => typed === (asked && claude !== "asks" ? 1 : 0) && sent === 0 && !other && !missedQuestion && page && !late;

export const goesOnlyWhereItWasMeantTo = (): boolean => wrong === null;
export const goesByItself = (): boolean => !(resting() && claude === "named" && nobodyInterfered() && (looked || wakeUp === null)) || item.message.state === "sending";
export const anAnswerIsNoTyping = (): boolean => !(code === TYPED_WHILE_CLAUDE_STARTED.code && nobodyInterfered());
export const neverWaitsUnseen = (): boolean => !(resting() && watching && wakeUp === null && start.unnamed(item)) || item.message.state !== "queued";
export const holdsOnlyLateOnes = (): boolean => code !== CLAUDE_NOT_STARTED.code || (late && !hasty);
export const sendNowIsNoDeadButton = (): boolean => dead === null;
