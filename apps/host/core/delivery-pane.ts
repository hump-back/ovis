import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { agentSessionKey } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { isAgyProcessName } from "../agents/agy/agy-store.ts";
import { selectedClaudePane } from "../agents/claude/claude-selection.ts";
import { isClaudeProcess } from "../agents/claude/claude-sessions.ts";
import { omoProcessIdentity } from "../agents/omo/omo.ts";
import { paneGet, paneProcessInfo } from "../herdr/client.ts";
import { agentProcesses } from "../panes/transcript-paths.ts";
import type { RawSnapshotHub } from "./status-raw-snapshot.ts";

type Source = Pick<RawSnapshotHub, "lifetime" | "roster" | "stopped" | "remoteHc"> & {
  guarded: (pane: HerdrPane) => boolean;
};

// The optional lookup must not add two default 10s waits to an unresponsive host.
// Use actual socket deadlines, so no abandoned read can publish a later selection.
const LOOKUP_MS = 750;
const reads = { get: paneGet, processes: paneProcessInfo, select: selectedClaudePane };

/**
 * A delivery needs a fresh report, not a refresh of every other terminal. This is a read-only
 * projection for stable native TUI jobs. Never feed one row to roster.accept, completions or
 * discovery: a partial roster there would retire the other sessions. Undefined requests the
 * ordinary full projection, including its wrapper detection and busy/rest reconciliation.
 * The writer still checks the foreground, birth, session, live prompt and paste/Enter guards.
 */
export async function readDeliveryPane(source: Source, id: string, read = reads): Promise<HerdrPane | undefined> {
  if (source.stopped || source.remoteHc) return;
  const { current, identity } = source.lifetime.checkpoint();
  const { roster } = source;
  const prior = roster.pane(id);
  if (!identity || !prior?.terminal_id || source.guarded(prior)) return;
  const agent = prior.agent;
  if (agent !== "agy" && agent !== "claude" && agent !== "codex") return;
  const stable = (pane: HerdrPane) => isAgentAtRest(pane.agent_status)
    || (agent === "agy" && pane.agent_status === "working");
  if (!stable(prior) || roster.agent(id) !== agent) return;
  const order = roster.beginRead();
  const valid = () => !source.stopped && current() && roster.current(order, id) && roster.pane(id) === prior;
  const deadline = performance.now() + LOOKUP_MS;
  // These are independent, read-only hints. Keep the separate, ordered owner
  // checks around process birth and actual delivery in currentIdentity.
  const [raw, info] = await Promise.all([
    read.get(id, undefined, LOOKUP_MS),
    read.processes(id, undefined, LOOKUP_MS),
  ]);
  if (!valid() || raw.pane_id !== id || raw.terminal_id !== prior.terminal_id || raw.agent !== agent
      || !stable(raw) || isAgentAtRest(prior.agent_status) !== isAgentAtRest(raw.agent_status)) return;
  const front = info?.foreground_processes;
  if (performance.now() > deadline || !info || info.other_machine || info.pane_id !== id || front?.length !== 1) return;
  const job = front[0]!;
  if (job.pid === info.shell_pid || !job.argv?.[0] || !Number.isSafeInteger(job.pid) || job.pid <= 0) return;
  const native = agent === "agy" ? isAgyProcessName(job.name)
    : agent === "claude" ? isClaudeProcess({ name: job.name, argv: job.argv, argv0: job.argv0 ?? undefined })
    : agentProcesses(front, agent).length === 1;
  if (!native) return;
  // Same native OmO check as resolvePaneRuntime on Linux, including a holder without an argv label.
  if (omoProcessIdentity(job, raw.foreground_cwd || raw.cwd || "", userHome())) return;
  const pane = agent === "claude" ? await read.select(raw, info) : raw;
  if (!valid() || roster.change(pane) !== null || source.guarded(pane)
      || (agent === "claude" && !pane.agent_session?.selection)
      || agentSessionKey(prior.agent_session) !== agentSessionKey(pane.agent_session)
      || agentSessionKey(roster.session(id)) !== agentSessionKey(pane.agent_session)
      || (pane.agent_session && pane.agent_session.agent !== agent)) return;
  return pane;
}
