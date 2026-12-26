import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { ClaudeSubagentStatus } from "../agents/claude/claude-subagent-status.ts";
import type { TurnHistory } from "./status-turns.ts";

/** What says more of a pane's turn than the status it shows. */
interface TurnEvidence {
  roster: { agent: (paneId: string) => string | null | undefined };
  turns: Pick<TurnHistory, "get">;
  claudeAgents: Pick<ClaudeSubagentStatus, "holdsQueue" | "loopHolds">;
}

/**
 * The status the pane's queued input goes by: a Claude pane shown at rest while a busy signal
 * whose turn was never written holds it (ClaudeSubagentStatus.holdsQueue) is not ready for it.
 * Nor is one whose turn Claude resumed by itself (a /loop wakeup, a scheduled task, a background
 * task's notice) and no rest was written since, which herdr may still read at rest, or at rest
 * again (loopHolds, #3494): that hold is the transcript's alone, so no word of herdr's begins or
 * ends it.
 */
export function statusForQueue(paneId: string, status: AgentStatus, { roster, turns, claudeAgents }: TurnEvidence): AgentStatus {
  if (!isAgentAtRest(status)) return status;
  if (roster.agent(paneId) !== "claude") return status;
  // nor one at rest on its Stop hook's word alone: another Stop hook may keep the turn going (turns.checkStops), and a
  // queued message typed into it would be taken in mid-turn. herdr's own rest releases it
  if (turns.get(paneId)?.stopped) return "working";
  return (turns.get(paneId)?.heard === "working" && claudeAgents.holdsQueue(paneId)) || claudeAgents.loopHolds(paneId) ? "working" : status;
}
