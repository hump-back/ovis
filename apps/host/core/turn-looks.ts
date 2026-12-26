import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { HerdrLifetime } from "../herdr-host/herdr-lifetime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { agentGet, HerdrError } from "../herdr/client.ts";
import { LOOK_TIMEOUT_MS, type PendingInputs } from "../panes/pending-input.ts";
import { turnMark } from "../panes/turn-mark.ts";

/** A live event of herdr's: herdr's own word in it (`heard`), and what the queue took that as. */
type Heard = { heard: AgentStatus; status: AgentStatus; agent: string | null };

/**
 * The panes herdr is asked again for, for the turn the queue waits for (PendingInputs.look): one read at a time each, with
 * the latest event since the Enter was committed. An event told before that Enter's send is over is kept for the read after it.
 */
export function createTurnLooks<Owner, Lease>({ pending, lifetime, stopped, queued, drain }: {
  pending: PendingInputs<Owner, Lease>;
  lifetime: HerdrLifetime;
  stopped: () => boolean;
  /** what the queue is told of the pane where herdr says `read` */
  queued: (paneId: string, agent: string | null, read: AgentStatus) => AgentStatus;
  drain: (paneId: string) => void;
}) {
  const looks = new Map<string, { reading: boolean; event: Heard | null }>();
  pending.wanted = (paneId, committed) => {
    const pane = looks.get(paneId) ?? { reading: false, event: null };
    looks.set(paneId, pane);
    if (committed) pane.event = null;
    if (pane.reading) return;
    pane.reading = true;
    void readTurnAgain(paneId);
  };
  /** What the queue takes herdr's status `read` as, or null where Ovis's own evidence overrules herdr's word. */
  function queueReading(paneId: string, agent: string | null, read: AgentStatus): AgentStatus | null {
    const status = queued(paneId, agent, read);
    return isAgentAtRest(read) === isAgentAtRest(status) && (read === "working") === (status === "working") ? status : null;
  }
  async function readTurnAgain(paneId: string): Promise<void> {
    const valid = lifetime.capture();
    const current = (): boolean => !stopped() && valid();
    for (let look = pending.look(paneId); look !== null; look = pending.look(paneId)) {
      let reading: AgentStatus | null = null, mark: number | null = null;
      try {
        const read = await agentGet(paneId, undefined, LOOK_TIMEOUT_MS);
        const event = looks.get(paneId)?.event ?? null;
        reading = event?.heard === read.agent_status ? event.status : queueReading(paneId, event?.agent ?? read.agent ?? null, read.agent_status);
        mark = turnMark(read, capabilities().agents === "reported");
      } catch (error) {
        // no agent is in the pane any more: its turn's end is not to be read there
        if (error instanceof HerdrError && error.code === "agent_not_found") reading = "unknown";
      }
      if (!current()) return;
      if (reading === null) pending.unanswered(paneId, look); else pending.reread(paneId, look, reading, mark);
      drain(paneId);
    }
    const pane = looks.get(paneId);
    if (pane && pending.sending(paneId)) pane.reading = false;
    else looks.delete(paneId);
  }
  return {
    /** An event the queue was just told (`pending.heard`): the look for it takes the same word of herdr's as the event did. */
    heard: (paneId: string, event: Heard): void => { const pane = looks.get(paneId); if (pane) pane.event = event; },
    /** herdr was replaced: no pane of the one before is left. */
    reset: (): void => { looks.clear(); },
  };
}
