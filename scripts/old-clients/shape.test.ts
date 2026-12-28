import { expect, it } from "bun:test";
import { join, misfit, type Shape, shapeOf } from "./shape.ts";

it("finds what an answer lost, and reads past what is new", () => {
  const shape = shapeOf({ panes: [{ pane_id: "w1:p1", agent_status: "idle", agent: "claude" }, { pane_id: "w1:p2", agent_status: "blocked" }], error: null });
  const told = (pane: object, error: unknown = null) => misfit(shape, { panes: [pane], error });
  expect(told({ pane_id: "w2:p3", agent_status: "blocked", added: 1 })).toBeNull();
  expect(told({ agent_status: "idle" })).toBe("the answer.panes[0] has no pane_id");
  expect(told({ pane_id: 3, agent_status: "idle" })).toBe("the answer.panes[0].pane_id is 3, not string");
  expect(told({ pane_id: "w2:p3", agent_status: "asking" })).toContain("not =idle");
  expect(told({ pane_id: "w2:p3", agent_status: "idle" }, "gone")).toBe('the answer.error is "gone", not null');
  expect(misfit(shape, { panes: [], error: null })).toBe("the answer.panes is empty");
});

it("lets a list be empty where it was at times", () => {
  const shape = join(shapeOf({ panes: [] }), shapeOf({ panes: ["w1:p1"] }));
  expect([[], ["w2:p1"], [1]].map((panes) => misfit(shape, { panes }))).toEqual([null, null, "the answer.panes[0] is 1, not string"]);
});

it("misses a feature the host no longer names", () => {
  const shape = shapeOf({ features: ["submit", "keys"] });
  expect(misfit(shape, { features: ["keys", "submit", "new"] })).toBeNull();
  expect(misfit(shape, { features: ["keys"] })).toBe("the answer.features lacks submit");
});

it("keeps two kinds of one list apart", () => {
  const parts: Shape = [{ kind: "text", text: "Hi" }, { kind: "tool", name: "Bash" }].map((part) => shapeOf(part)).reduce(join);
  expect(misfit(parts, { kind: "tool", name: "Read" })).toBeNull();
  expect(misfit(parts, { kind: "tool", text: "Hi" })).toContain("has no name");
});
