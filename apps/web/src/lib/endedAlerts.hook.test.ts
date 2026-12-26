import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { createElement } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { type AlertPrefs, DEFAULT_ALERTS } from "../../../../packages/protocol/notify-policy.ts";
import type { HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { DROPLET_REPEAT_MS, onDroplet, type QueuedDroplet } from "./droplet.ts";
import { openPage, type Page } from "./page.fixture.ts";
import type { Settings } from "./settings-model.ts";
import { useAlertSignals } from "./useAlertSignals.ts";

let page: Page;
let cards: QueuedDroplet[];
let stopCards: () => void;
beforeEach(() => {
  page = openPage();
  cards = [];
  stopCards = onDroplet((card) => { cards.push(card); });
});
afterEach(async () => {
  stopCards();
  await page.close();
});

const ref = <T>(current: T) => ({ current });
const pane = (pane_id: string, agent: string | null) => ({ pane_id, terminal_id: `term_${pane_id}`, workspace_id: "w1", tab_id: "w1:t1", agent, agent_status: "unknown", terminal_title: pane_id }) as unknown as HerdrPane;
const pcWith = (from: string, panes: HerdrPane[]) => ({ id: from, name: "Desk", snapshot: { workspaces: [], tabs: [], panes } }) as unknown as Machine;
const exited = (pane_id: string) => ({ type: "pane-exited", pane_id }) as Extract<ServerMessage, { type: "pane-exited" }>;

async function alertSignals(prefs: AlertPrefs = DEFAULT_ALERTS): Promise<ReturnType<typeof useAlertSignals>> {
  let signals!: ReturnType<typeof useAlertSignals>;
  const params = {
    locked: false, settings: { alertSound: false } as Settings, selectionRef: ref({ machineId: "local", paneId: null }), drawerOpenRef: ref(false), splitRef: ref(null), splitShownRef: ref(false),
    machinesRef: ref([]), alertsRef: ref(prefs), alertsOnRef: ref(true), pushOnRef: ref(true), statusRef: ref(new Map()), turnStartRef: ref(new Map()), lastTurnRef: ref(new Map()), alertSoundRef: ref(false),
  } as unknown as Parameters<typeof useAlertSignals>[0];
  function Harness() { signals = useAlertSignals(params); return null; }
  await page.render(createElement(Harness));
  return signals;
}

it.each(["local", "pc-2"])("shows a card for the end of a terminal an agent ran in, and none for a plain shell's, on the PC %s", async (from) => {
  const signals = await alertSignals();
  const desk = (...panes: HerdrPane[]) => pcWith(from, panes);
  const roster = (machine: Machine) => { if (from === "local") signals.onRoster([machine]); else signals.onPcRoster(machine); };
  roster(desk(pane("shell", null), pane("agent", "claude")));
  // the agent quit, and its shell is what ends
  const now = desk(pane("shell", null), pane("agent", null));
  roster(now);
  for (const pane_id of ["shell", "agent"]) signals.onPaneExited(now, exited(pane_id), ref(() => undefined));
  expect(cards.map((card) => [card.paneId, card.kind])).toEqual([["agent", "ended"]]);

  // and one more that moved to another workspace after its agent quit: its new ID is all the next roster lists
  roster(desk(pane("before", "claude")));
  roster(desk(pane("before", null)));
  signals.onAlertPaneMoved(from, "before", "after");
  const moved = desk({ ...pane("after", null), terminal_id: "term_before" });
  roster(moved);
  signals.onPaneExited(moved, exited("after"), ref(() => undefined));
  expect(cards.map((card) => card.paneId)).toEqual(["agent", "after"]);
});

it("shows a card for the next agent's terminal under the ID of one that ended, whose status came before any roster", async () => {
  const signals = await alertSignals({ ...DEFAULT_ALERTS, done: "always" });
  const first = pcWith("pc-3", [pane("again", "claude")]);
  signals.onRoster([first]);
  signals.onPaneExited(first, exited("again"), ref(() => undefined));
  signals.onPaneStatus(first, { type: "pane-status", pane_id: "again", agent_status: "working" } as Extract<ServerMessage, { type: "pane-status" }>, ref(() => undefined));
  const next = pcWith("pc-3", [{ ...pane("again", null), terminal_id: "term_next" }]);
  signals.onRoster([next]);
  const later = spyOn(Date, "now").mockReturnValue(Date.now() + DROPLET_REPEAT_MS);
  try { signals.onPaneExited(next, exited("again"), ref(() => undefined)); } finally { later.mockRestore(); }
  expect(cards.map((card) => card.kind)).toEqual(["ended", "ended"]);
});
