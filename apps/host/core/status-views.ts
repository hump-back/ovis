import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { alignStatusRows, type PaneStatusMessage } from "../../../packages/protocol/pane-status.ts";
import type { AgentStatus, HerdrPane, PaneContext, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { CardWaits } from "../panes/card-waits.ts";
import type { CompletionTracker } from "../panes/completion.ts";
import type { Finishes } from "../panes/finishes.ts";
import type { SessionPlans } from "../panes/session-plan.ts";
import type { StatusFailures } from "./status-failures.ts";
import type { StatusRoster } from "./status-roster.ts";

type PaneReport = Pick<HerdrPane, "pane_id" | "agent" | "agent_status">;
export type StatusDetails = Pick<PaneStatusMessage, "background_tasks" | "plan" | "context" | "core_status_time">;

interface ViewSources {
  readonly roster: Pick<StatusRoster, "change">;
  readonly completions: Pick<CompletionTracker, "current">;
  readonly finishes: Pick<Finishes, "current" | "epoch" | "owners">;
  readonly failures: Pick<StatusFailures, "told" | "tracked" | "display">;
  readonly plans: Pick<SessionPlans, "known" | "summaryOf" | "contextOf">;
  readonly cards: Pick<CardWaits, "apply" | "status">;
  named(raw: SessionSnapshot): SessionSnapshot;
  reportedOnly(): boolean;
  resting(id: string, agent: string | null | undefined, status: AgentStatus): AgentStatus;
  transcriptFailed(pane: PaneReport): boolean;
  backgroundOf(id: string): number;
  waitingOn(id: string): boolean;
  /** what its agent asks its person to do in a web page that it handed over, for as long as it waits for that */
  handedOver(id: string): string | undefined;
  hookContext(id: string, agent: string | null | undefined): PaneContext | null | undefined;
}

/**
 * Keep the different consumers of a roster explicit. The active reader settles
 * a turn before adding details. A passive reader may consult the last result
 * but never settles it. Only display reads and frames include screen cards,
 * hook failures and pages that wait for their person. There is no queue or
 * terminal I/O in this module.
 */
export function statusViews(source: ViewSources) {
  const { roster, completions, finishes, failures } = source;
  const applies = (pane: HerdrPane) => roster.change(pane) === null;

  /** A confirmed error is a failed rest, even if herdr calls it an unread finish. */
  function failedRests(snapshot: SessionSnapshot): SessionSnapshot {
    const failed = (row: PaneReport) => (row.agent_status === "done" || row.agent_status === "unknown") && source.transcriptFailed(row);
    if (!snapshot.panes.some(failed) && !snapshot.agents.some(failed)) return snapshot;
    const rest = <T extends PaneReport>(row: T): T => failed(row) ? { ...row, agent_status: "idle" } : row;
    return { ...snapshot, panes: snapshot.panes.map(rest), agents: snapshot.agents.map(rest) };
  }

  /** How full its conversation is, as its agent's own hook said last, or its record. */
  const contextOf = (pane: HerdrPane): PaneContext | null =>
    source.hookContext(pane.pane_id, pane.agent) ?? (source.plans.known(pane) ? source.plans.contextOf(pane.pane_id) : null);

  function withDetails(pane: HerdrPane): HerdrPane {
    const id = pane.pane_id;
    const background = source.backgroundOf(id);
    const waiting = source.waitingOn(id);
    const bound = source.plans.known(pane);
    const plan = bound ? source.plans.summaryOf(id) : null;
    const context = contextOf(pane);
    const finish = source.finishes.owners?.alertOf(id);
    if (!background && !waiting && !plan && !context && !finish) return pane;
    return {
      ...pane,
      ...(background > 0 ? { background_tasks: background } : {}),
      ...(waiting ? { background_wait: true } : {}),
      ...(finish ? { finish_alert: finish } : {}),
      ...(plan ? { plan } : {}),
      ...(context ? { context } : {}),
    };
  }

  /** A watcher's fresh question or work outweighs cached readiness. A single
   * passive read cannot settle cached work or acknowledge an unread finish. */
  function passiveStatus(pane: HerdrPane, blocked: boolean): AgentStatus {
    if (blocked) return "blocked";
    const current = completions.current(pane.pane_id);
    const observed = source.resting(pane.pane_id, pane.agent, pane.agent_status);
    if (current === undefined || current === "blocked") return current ?? observed;
    if (observed === "working") return observed;
    if (!isAgentAtRest(observed) && isAgentAtRest(current)) {
      // Legacy Codex alone uses the literal unknown as a resting observation.
      if (observed !== "unknown" || current !== "done" || source.reportedOnly()) return observed;
    }
    return current;
  }

  function passive(raw: SessionSnapshot): SessionSnapshot {
    // A provider's own status must not hide a question reported in either array.
    const blocked = new Set([...raw.panes, ...raw.agents].filter(row => row.agent_status === "blocked").map(row => row.pane_id));
    const named = source.named(raw);
    const settled = failedRests(named);
    const panes = settled.panes.map((pane, index) => {
      const id = pane.pane_id;
      if (!applies(pane)) {
        const fresh = named.panes[index]!;
        return blocked.has(id) ? { ...fresh, agent_status: "blocked" } : fresh;
      }
      const status = passiveStatus(pane, blocked.has(id));
      return withDetails({
        ...pane, agent_status: status, finish_id: finishes.current(id),
        ...(status === "idle" && failures.tracked(id, "passive", pane.agent ?? null) ? { turn_failed: true } : {}),
      });
    });
    return alignStatusRows({ ...named, finish_epoch: finishes.epoch, panes });
  }

  function display(snapshot: SessionSnapshot): SessionSnapshot {
    const failed = (pane: HerdrPane) => pane.agent_status !== "blocked" && pane.agent != null
      && failures.told(pane.pane_id)?.agent === pane.agent && applies(pane);
    const visible = snapshot.panes.some(failed) ? {
      ...snapshot,
      panes: snapshot.panes.map(pane => failed(pane) ? { ...pane, agent_status: "idle", turn_failed: true as const } : pane),
    } : snapshot;
    const shown = withPages(source.cards.apply(visible, applies));
    return shown === snapshot ? shown : alignStatusRows(shown);
  }

  /** One that handed a page over waits for its person, whatever its turn does; what it asks on its screen comes first. */
  function withPages(snapshot: SessionSnapshot): SessionSnapshot {
    const asked = new Map(snapshot.panes.flatMap(({ pane_id: id, agent_status: status }) => { const reason = status === "blocked" ? undefined : source.handedOver(id); return reason === undefined ? [] : [[id, reason] as const]; }));
    if (asked.size === 0) return snapshot;
    return { ...snapshot, panes: snapshot.panes.map((pane) => {
      const reason = asked.get(pane.pane_id);
      if (reason === undefined) return pane;
      const { turn_failed: _failure, ...rest } = pane;
      // in quotes, as an older client shows it as it is: these are its agent's words, not those of Ovis
      return { ...rest, agent_status: "blocked", agent_message: `“${reason}”` };
    }) };
  }

  function frame(id: string, status: AgentStatus, finish: ReturnType<Finishes["status"]>, about?: StatusDetails): PaneStatusMessage {
    const shown = source.handedOver(id) === undefined ? source.cards.status(id, failures.display(id, status)) : "blocked";
    const failed = shown === "idle" && (failures.tracked(id, "frame") || failures.told(id));
    const finishAlert = source.finishes.owners?.alertOf(id);
    return {
      type: "pane-status", pane_id: id, agent_status: shown, ...finish, ...about,
      ...(failed ? { turn_failed: true } : {}),
      ...(source.waitingOn(id) ? { background_wait: true } : {}),
      ...(finishAlert ? { finish_alert: finishAlert } : {}),
    };
  }

  return { failedRests, withDetails, contextOf, passive, display, frame };
}
