import { expect, it } from "bun:test";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { turnMark } from "./turn-mark.ts";

const agent = (agent_status: AgentStatus, more: { completion_seq?: number | null; state_change_seq?: number; revision?: number } = {}) => ({ agent_status, revision: 0, ...more });

// the readings of a pane on herdr 0.9.5, one after another
it("tells Herdr 1's rests apart by the work they ended, and its work by when it began", () => {
  expect(turnMark(agent("idle", { state_change_seq: 3 }), false)).toBeNull();
  expect(turnMark(agent("working", { state_change_seq: 4 }), false)).toBe(4);
  expect(turnMark(agent("blocked", { state_change_seq: 5 }), false)).toBeNull();
  expect(turnMark(agent("idle", { state_change_seq: 6, completion_seq: 6 }), false)).toBe(6);
  // the finish is seen: another change of the same rest
  expect(turnMark(agent("done", { state_change_seq: 6, completion_seq: 6 }), false)).toBe(6);
  // herdr lost the agent for a moment: that rest ended nothing
  expect(turnMark(agent("unknown", { state_change_seq: 7 }), false)).toBeNull();
  expect(turnMark(agent("idle", { state_change_seq: 8, completion_seq: null }), false)).toBeNull();
});

it("takes herdr-core's count of the turns whatever the status, and none from a herdr that counts nothing", () => {
  for (const status of ["idle", "working", "blocked", "unknown"] as const) expect(turnMark(agent(status, { revision: 7 }), true)).toBe(7);
  expect(turnMark(agent("idle"), false)).toBeNull();
  expect(turnMark(agent("working"), false)).toBeNull();
});
