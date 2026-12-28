import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentInfo } from "../../../packages/protocol/runtime-api.ts";

type Marked = Pick<AgentInfo, "agent_status" | "completion_seq" | "state_change_seq" | "revision">;

/**
 * What tells two readings of an agent apart that say the same status: another mark at rest is a rest that ended work done
 * since, and another mark at work is work the agent left and took up again. The queue's turn gate compares marks only as
 * equal or not (PendingInputs.reread), and only within one lifetime of the runtime: a herdr started again counts from 1.
 *
 * - herdr-core (`counted`): the terminal's `turn`, given here as the revision, which goes up each time its status leaves
 *   `working`.
 * - Herdr 1: at rest, `completion_seq`, which a rest has only when it ended work: one after a moment as `unknown` has none
 *   (probed on 0.9.5). At work, `state_change_seq`, which goes up with every change of the status. Asking, it says nothing
 *   of whether work came before the question.
 *
 * null: the runtime gives none.
 */
export function turnMark(agent: Marked, counted: boolean): number | null {
  if (counted) return agent.revision;
  if (isAgentAtRest(agent.agent_status)) return agent.completion_seq ?? null;
  return agent.agent_status === "working" ? agent.state_change_seq ?? null : null;
}
