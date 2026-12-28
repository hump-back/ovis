/**
 * A first message whose Claude is still starting (pending-launch.ts). Claude names its conversation in its own record as its
 * input box appears, after a folder-trust question, and nothing tells the queue of it: Herdr 1 can call the pane idle
 * before Claude is there at all. So the pane is looked at until Claude has named one, and what a person put into it
 * meanwhile is told apart from their answers to a question Claude asks as it starts.
 */
import { AGENT_NOT_STARTED_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import type { PendingIdentity } from "../panes/pending-input.ts";
import type { PendingItem } from "./pending.ts";

/** What had gone into a pane when it was looked at: the person's typing, and the messages of the composer and the queue, each counted. */
export interface PaneInput { typed: number; sent: number }

export const CLAUDE_START_POLL_MS = 250;
/** As long as a launch may take to bring its agent up (herdr's agent.start). Counted anew once a question of Claude's is answered, as only then does it go on starting. */
export const CLAUDE_START_MS = 60_000;
/** Something went into the terminal before the message did: it may stand in Claude's box, or have started a turn. */
export const TYPED_WHILE_CLAUDE_STARTED = { code: "typed_while_waiting", message: "Something was typed in this terminal while Claude was starting. Check it there, then send this message" };
/** The code of another target (pending-dispatch.ts TARGET_CHANGED): a Send now takes the Claude that is there. */
export const ANOTHER_CLAUDE = { code: "pending_target_changed", message: "The Claude in this terminal may not be the one started for this message; review the message before sending it" };
export const CLAUDE_NOT_STARTED = { code: "agent_not_ready", message: AGENT_NOT_STARTED_MESSAGE };

/** `proven`: the process learned for the message is the launched one, not only the first Claude that was seen there. */
interface Start { from: PaneInput; asks: boolean; looks: Promise<unknown>; proven: boolean }

/** Neither bound to a conversation nor shown one that a Send now could take: its Claude has named none so far. */
const unnamed = ({ identity }: PendingItem): boolean => identity.claudeSelection === undefined && identity.claudeRecovery === undefined;
const watched = new WeakSet<PendingItem>();
/** It goes by itself as soon as its Claude is there: a Send now has nothing to add. */
export const goesOnceStarted = (item: PendingItem): boolean => item.message.state === "queued" && watched.has(item) && unnamed(item);

export function createClaudeStart<Processes>({ input, own, asks, named, conversation, launched, open, drain, hold, pollMs = CLAUDE_START_POLL_MS, startMs = CLAUDE_START_MS }: {
  input: (paneId: string) => PaneInput;
  /** the one Claude in front, among `processes` as they were just read, runs with the arguments of the pane's last launch alone */
  own: (paneId: string, processes: Processes) => Promise<boolean>;
  /** the pane's screen shows a question of Claude's own */
  asks: (paneId: string) => Promise<boolean>;
  /** the Claude in front has named a conversation */
  named: (paneId: string) => Promise<boolean>;
  /** the conversation Claude had when it was last looked at, which other reads look at too */
  conversation: (paneId: string) => string | undefined;
  /** the message is for a Claude its own launch started */
  launched: (item: PendingItem) => boolean;
  /** the message still waits, or is held for a reason that does not end its launch */
  open: (item: PendingItem) => boolean;
  drain: (paneId: string) => void;
  hold: (item: PendingItem, fault: { code: string; message: string }) => void;
  pollMs?: number | undefined;
  startMs?: number | undefined;
}) {
  const starts = new WeakMap<PendingItem, Start>();

  /**
   * What was typed while a question was up answered it: it was there at the last look, or is now. A message answers none.
   * One look after another, so none tells of a question that the next one saw answered.
   */
  function look(item: PendingItem, start: Start): Promise<boolean> {
    const looked = start.looks.then(async () => {
      const up = await asks(item.paneId);
      if (up || start.asks) start.from = { ...start.from, typed: input(item.paneId).typed };
      start.asks = up;
      return up;
    });
    start.looks = looked.catch(() => {});
    return looked;
  }

  /** Nothing but answers to Claude's own questions went into the pane since its launch began. A screen that cannot be read tells no answer. */
  async function alone(item: PendingItem): Promise<boolean> {
    const start = starts.get(item);
    if (!start) return false;
    await look(item, start).catch(() => {});
    const now = input(item.paneId);
    return now.typed === start.from.typed && now.sent === start.from.sent;
  }

  /** The message is bound to no conversation of its launched Claude yet. */
  const unbound = (item: PendingItem): boolean => launched(item) && item.identity.claudeSelection === undefined;
  const starting = (item: PendingItem): boolean => launched(item) && open(item) && unnamed(item);

  return {
    unbound,

    /** There is no conversation yet to compare the message by, and none to type it into. */
    unnamed: (item: PendingItem): boolean => launched(item) && unnamed(item),

    /** `from`: the pane's input as its launch began. A process the message has by now stood in front as the launch answered. */
    begin(item: PendingItem, from: PaneInput): void {
      starts.set(item, { from, asks: false, looks: Promise.resolve(), proven: item.identity.processPid != null });
    },

    /**
     * The first conversation the launched process itself names is the one the message was written for. Where something went
     * into the terminal before the message did (a `/clear`, a `/resume`, words of the person's own), that one is not proven
     * to be the first, or not empty any more: the message is held, and a Send now takes the conversation seen now. So it is
     * where the launch answered before its Claude stood in front (Herdr 1 does while the shell still starts) and the Claude
     * seen there since does not run as this very launch started it: it can be another.
     */
    async bind(item: PendingItem, identity: PendingIdentity, processes: Processes): Promise<void> {
      if (!launched(item)) return;
      const start = starts.get(item), selection = identity.claudeSelection;
      const itsOwn = selection !== undefined && item.identity.processPid != null && identity.processPid === item.identity.processPid;
      if (start && itsOwn && unbound(item)) start.proven ||= await own(item.paneId, processes);
      // asked also once it is bound: a question that is up now is known when its answer has gone in
      const alike = await alone(item);
      // a conversation seen before this one was the first
      const untouched = alike && (!unbound(item) || item.identity.claudeSession == null || item.identity.claudeSession === identity.claudeSession);
      if (unbound(item)) {
        // another look saw another conversation meanwhile: the next read says which
        if (!itsOwn || conversation(item.paneId) !== selection) return;
        Object.assign(item.identity, { session: identity.session, claudeSession: identity.claudeSession });
        if (start?.proven && untouched && unnamed(item)) item.identity.claudeSelection = selection;
        else item.identity.claudeRecovery = selection;
        if (!start?.proven) return hold(item, ANOTHER_CLAUDE);
      } else if (item.message.state !== "queued") return;
      if (!untouched) hold(item, TYPED_WHILE_CLAUDE_STARTED);
    },

    /** Looks at the pane until its Claude has named a conversation, then lets the queue go on. Once for each message. */
    watch(item: PendingItem): void {
      const start = starts.get(item);
      if (!start || watched.has(item) || !starting(item)) return;
      watched.add(item);
      const { paneId } = item;
      void (async () => {
        let until = Date.now() + startMs, there = false;
        while (Date.now() < until) {
          // a question waits for a person: it is looked at less often, and as long as it is up
          await Bun.sleep(start.asks ? pollMs * 4 : pollMs);
          if (!starting(item)) return;
          // only a question that is seen gives it more time; a screen that cannot be read after one tells no answer yet
          if (await look(item, start).catch(() => false)) until = Date.now() + startMs;
          else if (!start.asks && await named(paneId).catch(() => false)) {
            // seen in time: the queue gets as long to take it
            if (!there) until = Date.now() + startMs;
            there = true;
            drain(paneId);
          }
        }
        if (starting(item) && item.message.state === "queued") hold(item, CLAUDE_NOT_STARTED);
      })();
    },
  };
}

export type ClaudeStart = ReturnType<typeof createClaudeStart>;
