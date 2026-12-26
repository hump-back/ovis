import { afterEach, expect, test } from "bun:test";
import { act, createElement } from "react";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { askMoveProgress, takeMoveProgress } from "../lib/moveProgressRequest.ts";
import { restartState } from "../lib/runtimeSwitch.ts";
import { useSettingsDialog } from "../lib/useSettingsDialog.ts";
import { actUntil } from "../lib/page.fixture.ts";
import { button, dialog, openMovePage, text, type MovePage } from "./RuntimeMove.fixture.ts";

const waiting: MovePlanResponse = {
  available: true,
  plan: { workspaces: [], panes: [{ pane_id: "p1", cwd: "/w/one", name: null, verdict: { kind: "busy", agent: "claude", reason: "agent_working", command: null } }], ready: false, revision: "r" },
  status: { state: "waiting", revision: "r" },
};
const idle: MovePlanResponse = { ...waiting, status: { state: "idle" } };
let rows: MovePage | undefined;
afterEach(async () => { takeMoveProgress(); await rows?.close(); rows = undefined; });

test("a move the suggestion started opens its dialog, with the wait's Cancel, as Settings opens, once", async () => {
  rows = openMovePage({ answer: () => waiting });
  askMoveProgress("boot-1");
  await rows.render();
  await actUntil(() => dialog() !== null);
  expect(button("Cancel")).not.toBeNull();
  expect(takeMoveProgress()).toBeNull();
});

test("Settings opened on its own shows the row alone; the request made while it is open opens the dialog", async () => {
  rows = openMovePage({ answer: () => waiting });
  await rows.render();
  await actUntil(() => button("Waiting…") !== null);
  expect(dialog()).toBeNull();
  await act(async () => { askMoveProgress("boot-1"); });
  await actUntil(() => dialog() !== null);
  expect(text()).toContain("Cancel");
});

/** Holds the PC's next answer about the move until the test gives it, whatever the page asked for meanwhile. */
function holdNextRead(page: MovePage): (answer: MovePlanResponse) => Promise<void> {
  const bridge = page.fetch.getMockImplementation()!;
  const held = Promise.withResolvers<Response>();
  let taken = false;
  page.fetch.mockImplementation(Object.assign((...request: Parameters<typeof fetch>) => {
    if (taken || new URL(request[0] instanceof Request ? request[0].url : request[0], "http://localhost").pathname !== "/api/runtime/move") return bridge(...request);
    taken = true;
    return held.promise;
  }, { preconnect: () => {} }));
  return (answer) => act(async () => { held.resolve(Response.json(answer)); });
}

test("Settings closed before the PC answered takes the request with it: the next visit shows the row alone", async () => {
  rows = openMovePage({ answer: () => waiting });
  const give = holdNextRead(rows);
  askMoveProgress("boot-1");
  await rows.render();
  await rows.page.render(null);
  await give(waiting);
  await rows.render();
  await actUntil(() => button("Waiting…") !== null);
  expect(dialog()).toBeNull();
});

test("a read that failed takes the request with it: the next visit shows the row alone", async () => {
  let refused = 0;
  rows = openMovePage({ answer: () => { if (refused === 0) { refused++; throw new TypeError("no connection"); } return waiting; } });
  askMoveProgress("boot-1");
  await rows.render();
  await actUntil(() => refused === 1 && button("Move…") === null);
  // the same page reads again once the server's boot changed, and so does a later visit
  await rows.render("boot-2");
  await actUntil(() => button("Waiting…") !== null);
  expect(dialog()).toBeNull();
  await rows.page.render(null);
  await rows.render();
  await actUntil(() => button("Waiting…") !== null);
  expect(dialog()).toBeNull();
});

test("a move the PC took but has not begun yet, which still reads idle, opens its dialog", async () => {
  rows = openMovePage({ answer: () => idle });
  askMoveProgress("boot-1");
  await rows.render();
  await actUntil(() => dialog() !== null);
  expect(takeMoveProgress()).toBeNull();
});

test("a page that learns the server's boot while it reads still opens the dialog", async () => {
  rows = openMovePage({ answer: () => waiting });
  const give = holdNextRead(rows);
  askMoveProgress("boot-1");
  await rows.render();
  await rows.render("boot-2");
  await actUntil(() => dialog() !== null);
  expect(dialog()?.dataset["view"]).toBe("waiting");
  await give(idle);
  expect(dialog()?.dataset["view"]).toBe("waiting");
});

test("an older read's late answer does not replace the one the request asked for", async () => {
  rows = openMovePage({ answer: () => waiting });
  const give = holdNextRead(rows);
  await rows.render();
  await act(async () => { askMoveProgress("boot-1"); });
  await actUntil(() => dialog() !== null);
  expect(dialog()?.dataset["view"]).toBe("waiting");
  await give(idle);
  expect(dialog()?.dataset["view"]).toBe("waiting");
});

test("Settings closed before its page was loaded forgets the request", async () => {
  rows = openMovePage({ answer: () => waiting });
  let close = (): void => {};
  function Probe() { close = useSettingsDialog(null).closeSettings; return null; }
  await rows.page.render(createElement(Probe));
  askMoveProgress("boot-1");
  await act(async () => { close(); });
  expect(takeMoveProgress()).toBeNull();
});

test("a move whose server restarted before the dialog read its health is still seen as back", async () => {
  let status: MovePlanResponse["status"] = { state: "moving", step: "switching", done: 1, total: 1 };
  rows = openMovePage({ answer: () => ({ ...waiting, status }), boot: () => "boot-2" });
  askMoveProgress("boot-1");
  await rows.render();
  await actUntil(() => dialog()?.dataset["view"] === "moving");
  // whatever health the page asked for as the dialog opened has answered
  await act(async () => { await Promise.all(rows!.fetch.mock.results.map((result) => result.value)); });
  status = { state: "done" };
  await act(async () => { for (const [run] of rows!.intervals.mock.calls) (run as () => void)(); });
  await actUntil(() => dialog()?.dataset["view"] === "done");
  await actUntil(() => restartState() === null);
});
