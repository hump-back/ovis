import { hasHermesTool, useHermesToolPanes } from "./hermesToolActivity.ts";
import { type ReactNode, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { continuedStatusSession, differentStatusOwner } from "../../../../packages/protocol/agent-status.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { AgentStatus, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { SeenFinish, SeenPresentation } from "../../../../packages/protocol/seen.ts";
import { changeTime, changeTimes } from "./agentStateSince.ts";
import { toldStatus } from "./rosterStore.ts";
import { liveSeqs, newSeqMemory, shownStatus, stateSeqs, type SeenRecord, type SeqMemory } from "./sidebarOrder.ts";
import { cleanSeen, loadSeen, saveSeen, seenKey, SEEN_LIMIT, subscribeSeen } from "./seenFinishes.ts";
import { conversationFinishEvidence } from "./panePresentation.ts";
import { fetchBridgeHealth } from "./api.ts";

export interface SidebarActivity {
  seqs: (machineId: string) => ReadonlyMap<string, number>;
  status: (machineId: string, pane: Pick<HerdrPane, "pane_id" | "agent_status" | "background_wait" | "finish_id" | "turn_failed">) => AgentStatus | undefined;
  /**
   * The time the Activity order of several PCs' agents goes by (lib/agentRoster.ts), a held row's where its work
   * began: `changeTime` on the server's own PC, whose core reads the server's clock. Another PC's clock may be wrong,
   * so its agents go by the pane's own `changed_at`, which the server dates.
   */
  changedAt?: (machineId: string, pane: Pick<HerdrPane, "pane_id" | "changed_at">) => number | undefined;
}
const NO_SEQS: ReadonlyMap<string, number> = new Map();
const defaultActivity: SidebarActivity = { seqs: () => NO_SEQS, status: (_machineId, pane) => shownStatus(pane, null) };
const SidebarActivityContext = createContext(defaultActivity);
const StatusContext = createContext(defaultActivity.status);
export const useSidebarStatus = () => useContext(StatusContext);
export function SidebarActivityProvider({ value, children }: { value: SidebarActivity | undefined; children?: ReactNode }) {
  if (!value) return children;
  return <SidebarActivityContext.Provider value={value}><StatusContext.Provider value={value.status}>{children}</StatusContext.Provider></SidebarActivityContext.Provider>;
}
export const useSidebarActivity = (): SidebarActivity => useContext(SidebarActivityContext);

/**
 * How long a row whose agent went from working straight to idle still draws Working, in its place: agents
 * pause between steps, and the list should not flip and reorder on each pause. Done, blocked and failed
 * show at once.
 */
export const WORKING_HOLD_MS = 15_000;

/**
 * A pane's run of work as the list draws it: the status seen last, the counter and the change time it sorts by,
 * the end of its pause's hold, and whether it came back to work within one.
 */
interface WorkRun { raw: AgentStatus | undefined; seq: number | undefined; at: number | undefined; until?: number; resumed?: true }
interface PaneRun extends WorkRun {
  terminal_id: string;
  agent: string | null;
  agent_session: NonNullable<HerdrPane["agent_session"]> | null;
}
interface MachineRuns {
  epoch: string | undefined;
  lifetime: string | undefined;
  /** whether the runs hold herdr's counters or, where it gives none, times: a run of one never stands among the other */
  counted: boolean;
  panes: ReadonlyMap<string, PaneRun>;
}
interface WorkHold {
  /** per PC, the panes at rest that still draw Working */
  held: ReadonlyMap<string, ReadonlySet<string>>;
  /** per PC, herdr's counters with a held or resumed run's counter kept where its work began */
  seqs: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** per PC, the change times a held or resumed run keeps in place of its pane's (undefined: it had none) */
  times: ReadonlyMap<string, ReadonlyMap<string, number | undefined>>;
  /** when the earliest hold ends */
  end: number;
}

function nextRun(run: WorkRun | undefined, raw: AgentStatus | undefined, seq: number | undefined, at: number | undefined, now: number): WorkRun {
  const holding = run?.until !== undefined && run.until > now;
  if (raw === "working") {
    // back at work within the hold, and at work since: the same run, where it stood, whatever herdr counts its return as later
    if (holding || (run?.raw === "working" && run.resumed)) return run.raw === "working" ? run : { raw, seq: run.seq, at: run.at, resumed: true };
    return { raw, seq, at };
  }
  if (raw === "idle" && run?.raw === "working") return { raw, seq: run.seq, at: run.at, until: now + WORKING_HOLD_MS };
  if (raw === "idle" && holding) return run;
  return { raw, seq, at };
}

/** A pause can bridge a missing report, never a confirmed change of conversation. */
function paneRun(previous: PaneRun | undefined, pane: HerdrPane, counter: number | undefined, at: number | undefined, now: number): PaneRun {
  const before = previous && !differentStatusOwner(previous, pane) ? previous : undefined;
  const session = pane.agent_session;
  return {
    ...nextRun(before, shownStatus(pane, null), counter, at, now),
    terminal_id: pane.terminal_id || before?.terminal_id || "",
    agent: pane.agent ?? null,
    agent_session: continuedStatusSession(before?.agent_session, session) ?? null,
  };
}

function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...right].every((value) => left.has(value));
}

function sameTimes(left: ReadonlyMap<string, number | undefined>, right: ReadonlyMap<string, number | undefined>): boolean {
  return left.size === right.size && [...right].every(([key, value]) => left.has(key) && left.get(key) === value);
}

interface MachineSeen { epoch: string; record: SeenRecord }
interface SharedFinish extends SeenFinish {
  /** what the PC is told */
  finish: SeenFinish;
  presented: SeenPresentation;
  told?: SeenPresentation;
  retry?: () => Promise<boolean>;
  send?: () => Promise<boolean>;
  sending?: SeenPresentation;
}
interface ShareRecovery {
  timer: ReturnType<typeof setTimeout> | undefined;
  unauthorized: boolean;
  running: boolean;
  wait: number;
}
export type PanePresence = "front" | "loading" | "covered";
const unobscured = (): PanePresence => "front";
const alwaysUsed = { inUse: () => true, onUse: (_listener: () => void) => () => {} };

function sameSeen(left: ReadonlyMap<string, MachineSeen>, right: ReadonlyMap<string, MachineSeen>): boolean {
  if (left.size !== right.size) return false;
  for (const [machine, value] of right) {
    const before = left.get(machine);
    if (!before || before.epoch !== value.epoch || before.record !== value.record) return false;
  }
  return true;
}

function sameNumberMap(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, value] of right) {
    if (left.get(key) !== value) return false;
  }
  return true;
}

function sameEpochMap(left: ReadonlyMap<string, string | undefined>, right: ReadonlyMap<string, string | undefined>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of right) {
    if (!left.has(key) || left.get(key) !== value) return false;
  }
  return true;
}

export function useSidebarActivityState(machines: readonly Machine[], selectedMachineId: string, presentedPaneId: string | null, panePresence: () => PanePresence = unobscured,
  share?: (finish: SeenFinish, presented: SeenPresentation) => Promise<void>, pageUse: typeof alwaysUsed = alwaysUsed,
  /** finishes read here that their PC was not told of yet, kept by an owner that outlives this hook (the page locks) */
  untold?: Map<string, SeenFinish>): SidebarActivity {
  const memories = useRef(new Map<string, { epoch: string | undefined; memory: SeqMemory }>());
  const prevSeqsByMachine = useRef<Map<string, ReadonlyMap<string, number>>>(new Map());
  const seqsByMachine = useMemo(() => {
    const prev = prevSeqsByMachine.current;
    const next = new Map<string, ReadonlyMap<string, number>>();
    let changed = false;
    for (const machine of machines) {
      const epoch = machine.snapshot?.finish_epoch;
      let kept = memories.current.get(machine.id);
      if (!kept || kept.epoch !== epoch) {
        kept = { epoch, memory: newSeqMemory() };
        memories.current.set(machine.id, kept);
      }
      const counted = liveSeqs(machine.snapshot, kept.memory);
      const computed = counted.size > 0 ? counted : changeTimes(machine.snapshot?.panes);
      const existing = prev.get(machine.id);
      const stable = existing !== undefined && sameNumberMap(existing, computed) ? existing : computed;
      if (stable !== existing) changed = true;
      next.set(machine.id, stable);
    }
    if (!changed && next.size === prev.size) return prev;
    prevSeqsByMachine.current = next;
    return next;
  }, [machines]);
  const runs = useRef(new Map<string, MachineRuns>());
  const prevHold = useRef<WorkHold>({ held: new Map(), seqs: new Map(), times: new Map(), end: Infinity });
  /** when the last hold the timer below waited for ended: its rows are read at rest from then on */
  const [holdEnded, setHoldEnded] = useState(0);
  const hold = useMemo<WorkHold>(() => {
    const now = Math.max(Date.now(), holdEnded);
    const prev = prevHold.current;
    const held = new Map<string, ReadonlySet<string>>();
    const seqs = new Map<string, ReadonlyMap<string, number>>();
    const times = new Map<string, ReadonlyMap<string, number | undefined>>();
    const kept = new Map<string, MachineRuns>();
    let end = Infinity;
    let heldChanged = false, seqsChanged = false, timesChanged = false;
    for (const machine of machines) {
      if (kept.has(machine.id)) continue;
      const prior = runs.current.get(machine.id);
      const epoch = machine.snapshot?.finish_epoch;
      const lifetime = machine.snapshot?.herdr_lifetime;
      const counted = stateSeqs(machine.snapshot).size > 0;
      const before = prior && prior.epoch === epoch && prior.lifetime === lifetime && prior.counted === counted ? prior.panes : undefined;
      const after = new Map<string, PaneRun>();
      const counters = seqsByMachine.get(machine.id) ?? NO_SEQS;
      const resting = new Set<string>();
      const keptTimes = new Map<string, number | undefined>();
      let drawn: Map<string, number> | undefined;
      for (const pane of machine.snapshot?.panes ?? []) {
        const counter = counters.get(pane.pane_id);
        const run = paneRun(before?.get(pane.pane_id), pane, counter, machine.id === LOCAL_MACHINE ? changeTime(pane) : pane.changed_at, now);
        after.set(pane.pane_id, run);
        if (run.until !== undefined) { resting.add(pane.pane_id); end = Math.min(end, run.until); }
        if (run.seq !== counter) {
          drawn ??= new Map(counters);
          if (run.seq === undefined) drawn.delete(pane.pane_id);
          else drawn.set(pane.pane_id, run.seq);
        }
        if (run.at !== pane.changed_at) keptTimes.set(pane.pane_id, run.at);
      }
      kept.set(machine.id, { epoch, lifetime, counted, panes: after });
      const heldBefore = prev.held.get(machine.id), seqsBefore = prev.seqs.get(machine.id), timesBefore = prev.times.get(machine.id);
      const heldNow = heldBefore !== undefined && sameSet(heldBefore, resting) ? heldBefore : resting;
      const seqsNow = seqsBefore !== undefined && sameNumberMap(seqsBefore, drawn ?? counters) ? seqsBefore : drawn ?? counters;
      const timesNow = timesBefore !== undefined && sameTimes(timesBefore, keptTimes) ? timesBefore : keptTimes;
      held.set(machine.id, heldNow);
      seqs.set(machine.id, seqsNow);
      times.set(machine.id, timesNow);
      if (heldNow !== heldBefore) heldChanged = true;
      if (seqsNow !== seqsBefore) seqsChanged = true;
      if (timesNow !== timesBefore) timesChanged = true;
    }
    runs.current = kept;
    const keepHeld = !heldChanged && held.size === prev.held.size, keepSeqs = !seqsChanged && seqs.size === prev.seqs.size;
    const keepTimes = !timesChanged && times.size === prev.times.size;
    if (keepHeld && keepSeqs && keepTimes && end === prev.end) return prev;
    return prevHold.current = { held: keepHeld ? prev.held : held, seqs: keepSeqs ? prev.seqs : seqs, times: keepTimes ? prev.times : times, end };
  }, [machines, seqsByMachine, holdEnded]);
  useEffect(() => {
    if (hold.end === Infinity) return;
    const { end } = hold;
    const timer = setTimeout(() => setHoldEnded(end), end - Date.now());
    return () => clearTimeout(timer);
  }, [hold]);
  const prevEpochsByMachine = useRef<Map<string, string | undefined>>(new Map());
  const epochsByMachine = useMemo(() => {
    const prev = prevEpochsByMachine.current;
    const next = new Map<string, string | undefined>();
    for (const machine of machines) {
      if (!next.has(machine.id)) next.set(machine.id, machine.snapshot?.finish_epoch);
    }
    if (sameEpochMap(prev, next)) return prev;
    prevEpochsByMachine.current = next;
    return next;
  }, [machines]);
  const [seen, setSeen] = useState<ReadonlyMap<string, MachineSeen>>(() => new Map());
  const seenRef = useRef(seen); seenRef.current = seen;
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === "visible");
  const epochs = useRef(new Map<string, string>());
  const shared = useRef(new Map<string, SharedFinish>());
  const recovery = useRef<ShareRecovery>({ timer: undefined, unauthorized: false, running: false, wait: 1_000 });
  const shareRef = useRef(share); shareRef.current = share;
  const presenceRef = useRef(panePresence); presenceRef.current = panePresence;
  const front = useRef<string | null>(null);
  const arriving = useRef<string | null>(null);
  useEffect(() => {
    const onVisibility = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    const stopReceiving = subscribeSeen((changes) => {
      setSeen((current) => {
        let next: Map<string, MachineSeen> | undefined;
        const checked = new Set<string>();
        for (const { pc, epoch } of changes) {
          const scope = JSON.stringify([pc, epoch]);
          if (checked.has(scope)) continue;
          checked.add(scope);
          const before = (next ?? current).get(pc);
          if (!before || before.epoch !== epoch || epochs.current.get(pc) !== epoch) continue;
          const record = loadSeen(pc, epoch);
          if (before.record === record) continue;
          next ??= new Map(current);
          next.set(pc, { epoch, record });
        }
        return next ?? current;
      });
    });
    return () => {
      stopReceiving();
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(recovery.current.timer);
      recovery.current = { timer: undefined, unauthorized: false, running: false, wait: 1_000 };
      if (untold) {
        for (const [key, { finish, retry, sending }] of shared.current) if (retry || sending) untold.set(key, finish);
        while (untold.size > SEEN_LIMIT) untold.delete(untold.keys().next().value!);
      }
      shared.current.clear();
    };
  }, [untold]);
  // the pane was in front already as it finished, or came there with nobody at the page: the next key or pointer is somebody's
  useEffect(() => pageUse.onUse(() => {
    const finish = front.current === null ? undefined : shared.current.get(front.current);
    if (finish?.told !== "held" || presenceRef.current() !== "front") return;
    delete finish.told;
    finish.presented = "new";
    void finish.send?.();
  }), [pageUse]);
  useEffect(() => {
    const gate = recovery.current;
    const schedule = () => {
      if (recovery.current !== gate) return;
      if (![...shared.current.values()].some((finish) => finish.retry)) {
        clearTimeout(gate.timer);
        gate.timer = undefined;
        return;
      }
      if (gate.timer !== undefined || gate.running) return;
      gate.timer = setTimeout(() => { gate.timer = undefined; void recover(); }, gate.wait);
    };
    const recover = async () => {
      gate.running = true;
      try {
        if (gate.unauthorized) {
          const health = await fetchBridgeHealth();
          if (recovery.current !== gate) return;
          if (!health.auth.authenticated) { gate.wait = Math.min(gate.wait * 2, 30_000); return; }
          gate.unauthorized = false;
        }
        for (const finish of shared.current.values()) {
          const resend = finish.retry;
          if (!resend) continue;
          delete finish.retry;
          const completed = await resend();
          if (recovery.current !== gate) return;
          if (!completed) { gate.wait = Math.min(gate.wait * 2, 30_000); return; }
          gate.wait = 1_000;
        }
      } catch (error) {
        gate.wait = Math.min(gate.wait * 2, 30_000);
        console.warn("Could not tell the other browsers about a read finish", error);
      } finally {
        gate.running = false;
        schedule();
      }
    };
    const share = (key: string, finish: SeenFinish, presented: SeenPresentation, sender: NonNullable<typeof shareRef.current>): SharedFinish => {
      const sent: SharedFinish = { ...finish, finish, presented };
      shared.current.delete(key);
      shared.current.set(key, sent);
      while (shared.current.size > SEEN_LIMIT) {
        const oldest = shared.current.keys().next().value!;
        shared.current.delete(oldest);
      }
      const send = async () => {
        if (shared.current.get(key) !== sent || recovery.current !== gate) return true;
        if (gate.unauthorized) { sent.presented = "held"; sent.retry = send; return false; }
        // the answer may come after the page locked
        const settled = () => { if (untold?.get(key) === finish) untold.delete(key); };
        try {
          const how = sent.presented;
          sent.presented = "held";
          sent.sending = how;
          try { await sender(finish, how); } finally { delete sent.sending; }
          settled();
          if (sent.told !== "new") sent.told = how;
          const current = shared.current.get(key);
          if (how === "new" && current !== sent && current?.id === sent.id) current.told = "new";
        } catch (error) {
          const status = error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : undefined;
          const transient = status === undefined || status === 401 || status >= 502;
          if (!transient) settled();
          if (shared.current.get(key) !== sent || recovery.current !== gate) return true;
          if (status === 401) gate.unauthorized = true;
          if (transient) { sent.retry = send; schedule(); }
          console.warn("Could not tell the other browsers about a read finish", error);
          return !transient;
        }
        return true;
      };
      sent.send = send;
      return sent;
    };
    let nextFront: string | null = null;
    for (const machine of machines) {
      const epoch = machine.snapshot?.finish_epoch;
      if (!epoch) continue;
      const previousEpoch = epochs.current.get(machine.id);
      epochs.current.set(machine.id, epoch);
      if (previousEpoch && previousEpoch !== epoch) {
        cleanSeen([{ pc: machine.id, epoch: previousEpoch }]);
        for (const [key, finish] of shared.current) {
          if (finish.pc === machine.id && finish.epoch === previousEpoch) {
            shared.current.delete(key);
          }
        }
      }
      if (untold && shareRef.current) {
        for (const [key, finish] of untold) {
          if (finish.pc !== machine.id) continue;
          untold.delete(key);
          if (finish.epoch !== epoch) continue;
          const kept = share(key, finish, "held", shareRef.current);
          kept.retry = kept.send!;
        }
      }
      const view = machine.id === selectedMachineId && pageVisible && presentedPaneId !== null ? panePresence() : "covered";
      const inView = view !== "covered";
      const pane = view === "front" && machine.state === "connected"
        ? machine.snapshot?.panes.find((pane) => pane.pane_id === presentedPaneId) : undefined;
      const frontKey = inView ? JSON.stringify([machine.id, epoch, presentedPaneId]) : null;
      if (frontKey !== null) {
        nextFront = frontKey;
        if (front.current !== frontKey) arriving.current = frontKey;
      }
      const presented: SeenPresentation = frontKey !== null && arriving.current === frontKey && pageUse.inUse() ? "new" : "held";
      if (pane && arriving.current === frontKey) arriving.current = null;
      if (pane && toldStatus(pane).agent_status === "done" && !pane.background_wait && pane.finish_id !== undefined && pane.finish_id > 0) {
        const answer = conversationFinishEvidence.answer(seenKey(machine.id, epoch, pane.pane_id), pane.finish_id);
        saveSeen(machine.id, epoch, pane.pane_id, pane.finish_id, answer);
        const finish: SeenFinish = { pc: machine.id, epoch, pane: pane.pane_id, id: pane.finish_id, ...(answer === undefined ? {} : { answer }) };
        const key = JSON.stringify([finish.pc, finish.epoch, finish.pane]);
        const previous = shared.current.get(key);
        const answerUpgrade = previous?.id === finish.id && previous.answer === undefined && answer !== undefined;
        const shownAgain = previous?.id === finish.id && presented === "new"
          && previous.told !== "new" && (previous.told === "held" || previous.sending === "held" || previous.retry !== undefined);
        if (!previous || finish.id > previous.id || answerUpgrade || shownAgain) {
          const sender = shareRef.current;
          if (sender) {
            const sent = share(key, finish, presented, sender);
            if (answerUpgrade && previous.told === "new") sent.told = "new";
            if (gate.unauthorized || (!shownAgain && (gate.running || gate.timer !== undefined))) { sent.presented = "held"; sent.retry = sent.send!; }
            else void sent.send!();
          }
        } else if (finish.id === previous.id) {
          shared.current.delete(key);
          shared.current.set(key, previous);
        }
      }
    }
    front.current = nextFront;
    schedule();
    const next = new Map<string, MachineSeen>();
    for (const machine of machines) {
      const epoch = machine.snapshot?.finish_epoch;
      if (epoch) next.set(machine.id, { epoch, record: loadSeen(machine.id, epoch) });
    }
    if (!sameSeen(seenRef.current, next)) setSeen(next);
  }, [machines, selectedMachineId, presentedPaneId, panePresence, pageVisible, pageUse, untold]);

  const hermesTools = useHermesToolPanes();
  const status = useMemo<SidebarActivity["status"]>(() => (machineId, pane) => {
    const epoch = epochsByMachine.get(machineId);
    const kept = seen.get(machineId);
    const shown = shownStatus(pane, epoch && kept?.epoch === epoch ? kept.record : null);
    if (!pane.turn_failed && !pane.background_wait && (shown === "idle" || shown === "done" || shown === "unknown")
      && hasHermesTool(hermesTools, machineId, pane.pane_id)) return "working";
    return shown === "idle" && hold.held.get(machineId)?.has(pane.pane_id) ? "working" : shown;
  }, [epochsByMachine, seen, hold.held, hermesTools]);
  return useMemo<SidebarActivity>(() => ({
    seqs: (machineId) => hold.seqs.get(machineId) ?? NO_SEQS, status,
    changedAt: (machineId, pane) => {
      const kept = hold.times.get(machineId);
      return kept?.has(pane.pane_id) ? kept.get(pane.pane_id) : pane.changed_at;
    },
  }), [hold.seqs, hold.times, status]);
}
