import { afterEach, beforeEach, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { DEFAULT_ALERTS, type AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { otherPcMutesTold } from "../lib/otherPcMutes.ts";
import { setPaneMutes } from "../lib/paneMutes.ts";
import { otherPcId } from "../lib/relay/otherPcs.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BackgroundAgentAnnouncer } from "./BackgroundAgentAnnouncer.tsx";

let page: Page;
beforeEach(() => {
  page = openPage();
  page.setGlobals({ requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; }, cancelAnimationFrame() {} });
});
afterEach(async () => {
  setPaneMutes(null);
  await page.close();
});

const roster = (status: string, agent_kind?: string): Machine[] => [{
  id: "local", name: "Desk", state: "connected",
  snapshot: { workspaces: [{ workspace_id: "w1", label: "api" }], tabs: [], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent: "claude", agent_status: status, terminal_title: "build", ...(agent_kind ? { agent_kind } : {}) }] },
} as unknown as Machine];

/** what the line says after each roster */
async function said(prefs: AlertPrefs, ...rosters: Machine[][]): Promise<(string | null)[]> {
  const alertsRef = { current: prefs };
  const lines: (string | null)[] = [];
  for (const machines of rosters) {
    await page.render(<SettingsProvider>
      <BackgroundAgentAnnouncer machines={machines} openMachineId="local" openPaneId={null} alertsRef={alertsRef} />
    </SettingsProvider>);
    lines.push(page.one(".agent-announcement").textContent);
  }
  return lines;
}
const heard = async (status: string, prefs: AlertPrefs) => (await said(prefs, roster("working"), roster(status))).at(-1);

it("says that a pane asks or finished", async () => {
  expect(await heard("blocked", DEFAULT_ALERTS)).toBe("build needs input in api");
  expect(await heard("done", DEFAULT_ALERTS)).toBe("build finished in api");
});

it("says nothing of a muted pane, a PC turned off or a kind not chosen", async () => {
  expect(await heard("blocked", { ...DEFAULT_ALERTS, input: false })).toBe("");
  expect(await heard("done", { ...DEFAULT_ALERTS, done: "off" })).toBe("");
  expect(await heard("blocked", { ...DEFAULT_ALERTS, pcs_off: ["Desk"] })).toBe("");
  setPaneMutes(["w1:p1"]);
  expect(await heard("blocked", DEFAULT_ALERTS)).toBe("");
});

it("says nothing of a pane muted on another PC of the account, whose list is its own", async () => {
  const other = otherPcId("announcer-pc");
  const there = (status: string): Machine[] => roster(status).map((machine) => ({ ...machine, id: other }));
  otherPcMutesTold(other, { revision: 1, muted_panes: ["w1:p1"] });
  try {
    expect((await said(DEFAULT_ALERTS, there("working"), there("blocked"))).at(-1)).toBe("");
    otherPcMutesTold(other, { revision: 2, muted_panes: [] });
    expect((await said(DEFAULT_ALERTS, there("working"), there("done"))).at(-1)).toBe("build finished in api");
  } finally { otherPcMutesTold(other, { revision: 0 }); }
});

it("says a permission once the roster names it, where only permissions are chosen", async () => {
  const prefs = { ...DEFAULT_ALERTS, input: false, permission: true };
  // a status frame says that a pane asks, the roster after it what for
  expect(await said(prefs, roster("working"), roster("blocked"), roster("blocked", "question"))).toEqual(["", "", ""]);
  expect(await said(prefs, roster("working"), roster("blocked"), roster("blocked"), roster("blocked", "permission"))).toEqual(["", "", "", "build needs input in api"]);
});
