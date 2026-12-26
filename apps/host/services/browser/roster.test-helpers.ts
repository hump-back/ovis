/** Panes and rosters for tests of the browser panels. */
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

export const pane = (pane_id: string, tab_id: string, terminal_id: string): HerdrPane => ({ pane_id, tab_id, terminal_id, workspace_id: "w1", agent_status: "idle", focused: false, revision: 0 });
export const roster = (panes: HerdrPane[], herdr_lifetime: string | undefined = "life-1"): SessionSnapshot =>
  ({ agents: [], layouts: [], panes, protocol: 1, tabs: [], version: "test", workspaces: [], ...(herdr_lifetime === undefined ? {} : { herdr_lifetime }) });
