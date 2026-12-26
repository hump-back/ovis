/**
 * The panes that Ovis opened for a task of another agent (tasks.start), and that agent's pane: a page shows such a helper
 * under the one that started it. herdr-core names the terminal that started another by itself; of these it knows nothing, as
 * Ovis opened them, and Herdr knows of none.
 *
 * A pane that had been there before it was given a task (tasks.assign) is nobody's helper: its person started it. Kept in
 * memory only, so after a restart of Ovis or of the runtime each stands by itself.
 */
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";

export class StartedPanes {
  private readonly starters = new Map<string, string>();

  opened(paneId: string, by: string): void { this.starters.set(paneId, by); }

  /** The pane whose agent this one was opened for. With Herdr it may have ended with its tab, which tells of no pane. */
  starterOf(paneId: string): string | undefined { return this.starters.get(paneId); }

  /** What the host tells its pages (status.ts broadcastAll): on Herdr a pane that moves gets another ID. */
  observe(message: ServerMessage): void {
    if (message.type !== "pane-moved") return;
    for (const [paneId, by] of [...this.starters]) {
      if (paneId !== message.from && by !== message.from) continue;
      this.starters.delete(paneId);
      this.starters.set(paneId === message.from ? message.to : paneId, by === message.from ? message.to : by);
    }
  }

  /** The pane has ended. Herdr may give its ID to another one, which started none of these and was opened for nobody. */
  gone(paneId: string): void {
    for (const [other, by] of [...this.starters]) if (other === paneId || by === paneId) this.starters.delete(other);
  }

  /** The runtime was replaced: no pane ID names what it named. */
  clear(): void { this.starters.clear(); }
}
