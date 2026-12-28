import { expect, it } from "bun:test";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { createPaneAlert } from "./pane-alert.ts";

it("tells a prompt beside a waiting card again under an ID that a replaced runtime gave out again", () => {
  const heard: AgentStatus[] = [];
  const alert = createPaneAlert({
    push: { onStatus: async (_, status) => { heard.push(status); }, closed: () => {}, assume: () => {} },
    logPushError: (error) => { throw error; }, display: (_, status) => status, cards: () => ({ alerted: (_, reported) => reported }), asking: () => true,
  });
  const told = (): AgentStatus[] => { alert("w1:p1", "blocked"); return heard.splice(0); };
  expect(told()).toEqual(["working", "blocked"]);
  expect(told()).toEqual(["blocked"]);
  alert.reset();
  expect(told()).toEqual(["working", "blocked"]);
});
