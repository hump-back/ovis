import { expect, it } from "bun:test";
import { StartedPanes } from "./started-panes.ts";

const LEAD = "w1:p1", HELPER = "w1:p2", ITS_OWN = "w1:p3";
const started = (): StartedPanes => {
  const panes = new StartedPanes();
  panes.opened(HELPER, LEAD);
  panes.opened(ITS_OWN, HELPER);
  return panes;
};

it("knows for whom Ovis opened a pane, also once one of the two has moved", () => {
  const panes = started();
  expect([LEAD, HELPER, ITS_OWN].map((id) => panes.starterOf(id))).toEqual([undefined, LEAD, HELPER]);
  panes.observe({ type: "pane-moved", from: HELPER, to: "w2:p1" });
  expect([HELPER, "w2:p1", ITS_OWN].map((id) => panes.starterOf(id))).toEqual([undefined, LEAD, "w2:p1"]);
  panes.observe({ type: "pane-moved", from: LEAD, to: "w2:p2" });
  expect(panes.starterOf("w2:p1")).toBe("w2:p2");
});

it("takes a later pane with the ID of one that ended for nobody's", () => {
  const panes = started();
  panes.gone(HELPER);
  expect([HELPER, ITS_OWN].map((id) => panes.starterOf(id))).toEqual([undefined, undefined]);
  const others = started();
  others.gone(LEAD);
  expect([HELPER, ITS_OWN].map((id) => others.starterOf(id))).toEqual([undefined, HELPER]);
  others.clear();
  expect(others.starterOf(ITS_OWN)).toBeUndefined();
});
