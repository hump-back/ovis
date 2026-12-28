import type { AgentStatus, PaneInfo } from "./runtime-api.ts";

/**
 * The panes an agent runs or ran in: only these alert when their terminal ends, as a person closes plain shells all day.
 * The server (apps/host/services/notify/push.ts) and the page (apps/web/src/lib/useAlertSignals.ts) each keep one. A plain
 * shell has no `agent` and an unknown status on both runtimes. The agent may have quit before the terminal ends, so a pane
 * is remembered, by its terminal: herdr gives a pane's ID out again.
 */
export class AgentPanes {
  private readonly panes = new Map<string, { terminal: string | undefined; agent: boolean }>();

  /** A roster lists the pane. */
  see(key: string, pane: Pick<PaneInfo, "agent" | "agent_status" | "terminal_id">): void {
    const known = this.panes.get(key);
    const same = known !== undefined && (known.terminal === undefined || known.terminal === pane.terminal_id);
    this.panes.set(key, { terminal: pane.terminal_id, agent: (same && known.agent) || Boolean(pane.agent) || pane.agent_status !== "unknown" });
  }

  /** A status came for the pane, maybe before any roster lists it: a plain shell known by its ID may be gone by now. */
  heard(key: string, status: AgentStatus): void {
    if (status !== "unknown" && !this.had(key)) this.panes.set(key, { terminal: undefined, agent: true });
  }

  had(key: string): boolean {
    return this.panes.get(key)?.agent === true;
  }

  moved(before: string, after: string): void {
    const pane = this.panes.get(before);
    if (pane === undefined) return;
    this.panes.delete(before);
    this.panes.set(after, pane);
  }

  keys(): IterableIterator<string> {
    return this.panes.keys();
  }

  delete(key: string): boolean {
    return this.panes.delete(key);
  }
}
