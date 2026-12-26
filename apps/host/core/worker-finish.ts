/**
 * Whose finish it is: an agent that works on a task another agent gave it (tasks.start, tasks.assign) tells its finish to
 * that agent, which goes on with it, finishes later and is alerted for then (packages/protocol/notify-policy.ts
 * `FinishAlert`). It decides this once for every way out: push asks `alertOf`, and a page reads the same word from the
 * pane's row and frames.
 *
 * Nothing is guessed. A worker is a pane this run of Ovis sent a task to, as long as nobody typed into it since (an
 * answer to what it asked aside), no other turn followed, and the same agent and conversation are there. Its finish is
 * the giver's only once its report is in, and then it waits (`held`) until the giver has told a finish that speaks for it
 * (`told`). A giver at rest for HEARD_WITHIN_MS that told none will not: it never went back to work, it stopped on an error,
 * or it stopped to wait for another worker that brings no report. One that is gone before that time is over may have told
 * none, as its own alert goes with it, unless somebody saw its finish. Then, and in every other case, the finish is alerted
 * as anybody's. Kept in memory only, so after a restart the finishes of the tasks from before it are too.
 *
 * Checked by formal/worker-finish.tla.ts.
 */
import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";
import { alertStatus, type FinishAlert } from "../../../packages/protocol/notify-policy.ts";
import type { AgentStatus, ServerMessage } from "../../../packages/protocol/protocol.ts";

/**
 * How long the agent that gave a task rests before it counts as done with it: it told its finish by then, or never will. The
 * alert of that finish goes out sooner (push-payload.ts DEFAULT_ALERT_TIMING), and until it has, going on calls it off.
 */
export const HEARD_WITHIN_MS = 5 * 60_000;

export interface WorkerFinishPorts {
  /** Whether the agent in the pane works, asks, or waits on its own background work: it has a finish still to come. */
  atWork(paneId: string): boolean;
  /** What `alertOf` answers for the pane is another. */
  changed(paneId: string): void;
  /** Runs `run` in `ms`; what it returns calls that off. */
  after(ms: number, run: () => void): () => void;
}

/** The last task a pane was given. */
interface Work {
  readonly task: string;
  giver: string;
  /** the task ended, whatever came of it */
  over: boolean;
  reported: boolean;
  /** the giver was at work since the report */
  heard: boolean;
  /** the giver told a finish of its own since: nobody has to hear of this one any more */
  told: boolean;
  /** the finish at hand is of the task before this one, until the pane works again */
  before: boolean;
  /** at rest since the pane last worked */
  rested: boolean;
  /** the pane asks: what is typed there now answers it */
  asking: boolean;
  /** another turn followed the task's own */
  followed: boolean;
  /** somebody typed after the task's turn: the next turn is theirs, and no report makes it the task's again */
  typedAfter: boolean;
  /** calls off the wait for a giver at rest */
  stop?: (() => void) | undefined;
}

/** `works`: its finish is to come. `rests`: it stopped without telling one that speaks for its workers. `spoke`: it told that one. */
type Giver = "works" | "rests" | "spoke";

export class WorkerFinishes {
  private readonly works = new Map<string, Work>();
  /** the agents whose finish has to speak for a worker that told them its own */
  private readonly givers = new Map<string, Giver>();
  /** the tasks that are not over, each with the agent that gave it (null: no agent did) and how far its worker is */
  private readonly open = new Map<string, { giver: string | null; to: string; began: boolean; awaited: boolean }>();
  /** what was last said of each pane */
  private readonly said = new Map<string, FinishAlert>();

  constructor(private readonly ports: WorkerFinishPorts) {}

  /** How a finish of the pane is alerted now, when not as anybody's. */
  alertOf(paneId: string): FinishAlert | undefined {
    const work = this.works.get(paneId);
    if (work?.reported && !work.followed) return work.told ? "told" : "held";
    return this.givers.has(paneId) && !this.waitsForTasks(paneId) ? "long" : undefined;
  }

  /** A task is waited for until its report is in, or its worker rests without one: that finish was anybody's, and no more may come. */
  private waitsForTasks(giver: string): boolean {
    for (const task of this.open.values()) if (task.giver === giver && task.awaited) return true;
    return false;
  }

  /** Every task the book lists (delegations.ts), after each change. */
  tasks(listed: readonly Delegation[]): void {
    for (const { task_id, from, from_agent, to, state } of listed) {
      if (task_id === undefined) continue;
      const ended = DELEGATION_ENDED.has(state);
      if (!this.open.has(task_id)) {
        if (ended) continue;
        const giver = from_agent === null ? null : from;
        this.open.set(task_id, { giver, to, began: false, awaited: true });
        const last = this.works.get(to);
        // until the pane works on it, the finish at hand is still the last task's
        const before = last !== undefined && last.giver === giver && last.rested && last.reported && !last.followed;
        this.drop(to);
        if (giver !== null) this.works.set(to, { task: task_id, giver, over: false, reported: before, heard: before, told: before && last.told, before, rested: true, asking: false, followed: false, typedAfter: false });
        continue;
      }
      if (!ended) continue;
      this.open.delete(task_id);
      const work = this.works.get(to);
      if (work?.task === task_id) work.over = true;
    }
    this.settle();
  }

  /** The worker's report is in: with it the giver hears of the finish. The turn it came in is the task's. */
  reported(task: string): void {
    const open = this.open.get(task);
    if (open) open.awaited = false;
    for (const work of this.works.values()) {
      if (work.task !== task || work.typedAfter) continue;
      work.reported = true;
      work.followed = work.heard = work.told = work.before = false;
      if (this.ports.atWork(work.giver)) this.hears(work);
    }
    this.settle();
  }

  private hears(work: Work): void {
    work.heard = true;
    this.givers.set(work.giver, "works");
  }

  /** The giver's finish was told, so those of the workers it heard of need not be. */
  private spoken(giver: string): void {
    for (const work of this.works.values()) if (work.giver === giver && work.heard) work.told = true;
  }

  /** The giver went on before its finish counted as told: its next one speaks for them. */
  private owes(giver: string): boolean {
    for (const work of this.works.values()) if (work.giver === giver && work.heard && !work.told && !work.followed) return true;
    return false;
  }

  /** What the host tells its pages (status.ts broadcastAll). */
  observe(message: ServerMessage): void {
    if (message.type === "pane-status") this.status(message.pane_id, message.agent_status === "idle" && message.turn_failed ? "failed" : alertStatus(message.agent_status, message.background_wait));
    else if (message.type === "pane-moved") this.moved(message.from, message.to);
  }

  /**
   * `status`: as an alert takes it, so an agent that waits on its background work still works, and one that stopped on an
   * error `failed`. `found`: read of a roster after a lost connection, where a finish is alerted to nobody.
   */
  status(paneId: string, status: AgentStatus, found = false): void {
    if (this.works.size === 0 && this.givers.size === 0 && this.open.size === 0) return;
    const work = this.works.get(paneId);
    const busy = isAgentBusy(status), rests = isAgentAtRest(status) || status === "failed";
    for (const task of this.open.values()) {
      if (task.to !== paneId) continue;
      if (busy) task.began = true;
      else if (task.began && rests) task.awaited = false;
    }
    if (work) {
      work.asking = status === "blocked";
      if (busy && work.rested) {
        work.rested = false;
        if (work.over) work.followed = true;
        if (work.before) work.reported = work.heard = work.told = work.before = false;
      } else if (rests) work.rested = true;
    }
    const giver = this.givers.get(paneId);
    if (busy) {
      if (giver === "spoke" && !this.owes(paneId)) this.givers.delete(paneId);
      else if (giver) this.givers.set(paneId, "works");
      for (const other of this.works.values()) if (other.giver === paneId && other.reported && !other.followed && !other.heard) this.hears(other);
    } else if (giver === "works" && rests) this.givers.set(paneId, status === "done" && !found && this.alertOf(paneId) === "long" ? "spoke" : "rests");
    else if (giver && status === "failed") this.givers.set(paneId, "rests");
    this.settle();
  }

  /**
   * Somebody typed into the pane, or sent it a message, that was not the task itself. While the task runs its finish is
   * then theirs. After its turn the finish at hand stays the task's, and the turn to come is theirs. They saw the finish of
   * a giver they type into.
   */
  typed(paneId: string): void {
    this.seen(paneId);
    const work = this.works.get(paneId);
    if (work && !work.asking) {
      if (work.over && work.rested) work.typedAfter = true;
      else this.drop(paneId);
    }
    this.settle();
  }

  /** Somebody saw the pane's finish: with a giver's, that of the workers it speaks for. */
  seen(paneId: string): void {
    if (this.givers.get(paneId) !== "spoke") return;
    this.spoken(paneId);
    this.settle();
  }

  /** The pane's terminal ends, so its finish cannot wait any longer: it is the giver's where that one went on with it. */
  ends(paneId: string): void {
    const work = this.works.get(paneId);
    if (!work?.heard) return;
    work.told = true;
    this.settle();
  }

  /**
   * Another agent or conversation is in the pane, or the pane is gone: it works for nobody, and hears nobody. An alert of
   * its finish that still waited is called off, so that finish speaks for no worker any more.
   */
  left(paneId: string): void {
    this.drop(paneId);
    this.givers.delete(paneId);
    for (const [worker, { giver, told }] of [...this.works]) if (giver === paneId && !told) this.drop(worker);
    for (const task of this.open.values()) if (task.giver === paneId) task.giver = null;
    this.settle();
  }

  /** A second time, as when a roster knew of it before the event, it changes nothing. */
  moved(from: string, to: string): void {
    for (const map of [this.works, this.givers, this.said] as Map<string, unknown>[]) {
      if (!map.has(from)) continue;
      map.set(to, map.get(from));
      map.delete(from);
    }
    for (const work of this.works.values()) if (work.giver === from) work.giver = to;
    for (const task of this.open.values()) {
      if (task.giver === from) task.giver = to;
      if (task.to === from) task.to = to;
    }
  }

  /** The runtime was replaced: no pane ID names what it named. */
  clear(): void {
    for (const paneId of [...this.works.keys()]) this.drop(paneId);
    this.givers.clear();
    this.open.clear();
    this.said.clear();
  }

  private drop(paneId: string): void {
    this.works.get(paneId)?.stop?.();
    this.works.delete(paneId);
  }

  /** Whether nothing keeps the giver at rest from telling its finish: no task it waits for, and no agent above that hears it. */
  private restsForGood(giver: string): boolean {
    return this.givers.get(giver) !== "works" && !this.waitsForTasks(giver) && this.alertOf(giver) !== "held";
  }

  /** Starts and ends the waits for a giver at rest, and tells whose answer is another now. */
  private settle(): void {
    for (const work of this.works.values()) {
      const waits = work.reported && work.rested && !work.told && !work.followed && (!work.heard || this.restsForGood(work.giver));
      if (!waits) { work.stop?.(); work.stop = undefined; }
      else work.stop ??= this.ports.after(HEARD_WITHIN_MS, () => {
        if (work.heard && (this.givers.get(work.giver) === "spoke" || this.alertOf(work.giver) === "told")) work.told = true;
        else {
          // the pane may have another ID by now
          for (const [paneId, other] of this.works) if (other === work) this.drop(paneId);
          // what the giver does next is about something else, unless it still owes another worker
          if (this.givers.get(work.giver) === "rests" && !this.owes(work.giver)) this.givers.delete(work.giver);
        }
        this.settle();
      });
    }
    for (const paneId of new Set([...this.works.keys(), ...this.givers.keys(), ...this.said.keys()])) {
      const now = this.alertOf(paneId);
      if (now === this.said.get(paneId)) continue;
      if (now === undefined) this.said.delete(paneId);
      else this.said.set(paneId, now);
      this.ports.changed(paneId);
    }
  }
}
