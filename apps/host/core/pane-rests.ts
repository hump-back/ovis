/**
 * The resting agents whose screens the hub still reads for a question on Herdr (READ_ON_HERDR in
 * apps/host/runtime/capabilities.ts): a Pi's at each rest, until it was looked at (rest-looks.ts), and a Claude's for
 * `freshMs` after it came to rest.
 */
import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { RestLooks } from "../panes/rest-looks.ts";
import { asksAtRest, capabilities, readsPromptCards } from "../runtime/capabilities.ts";

export class PaneRests extends RestLooks {
  /** when each agent at rest came to it */
  private readonly since = new Map<string, number>();

  constructor(private readonly clock: () => number, private readonly freshMs: number) { super(); }

  /** Whether each rest of this agent may be a question. */
  asks(agent: string | null | undefined): boolean {
    return asksAtRest(capabilities(), agent);
  }

  /** Whether the pane's screen is read for a card now. */
  reads(pane: HerdrPane): boolean {
    return readsPromptCards(capabilities(), pane, this.asks(pane.agent) ? this.owes(pane.pane_id)
      : this.clock() - (this.since.get(pane.pane_id) ?? -Infinity) < this.freshMs);
  }

  /** Reads the pane's screen with `read`: the look at its rest, where that may be a question. */
  read<Found>(pane: HerdrPane, read: () => Promise<Found | undefined>): Promise<Found | undefined> {
    return this.asks(pane.agent) && isAgentAtRest(pane.agent_status) ? this.look(pane.pane_id, read) : read();
  }

  /** The runtime told the pane's status. */
  reported(paneId: string, status: AgentStatus): void {
    if (!isAgentAtRest(status)) this.forget(paneId);
    else if (!this.since.has(paneId)) this.since.set(paneId, this.clock());
  }

  /**
   * The pane has another address, of which nothing was told yet. The wait for an open question (`asking`) ends with the old
   * one: read from now on, it is found again. With none open the old time goes along: a rest that is over stays over.
   */
  readdressed(from: string, to: string, asking: boolean): void {
    const since = this.since.get(from);
    if (since !== undefined) this.since.set(to, asking ? this.clock() : since);
  }

  override forget(paneId: string): void {
    super.forget(paneId);
    this.since.delete(paneId);
  }

  override clear(): void {
    super.clear();
    this.since.clear();
  }
}
