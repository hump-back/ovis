import { afterEach, beforeEach, expect, it } from "bun:test";
import { act } from "react";
import type { ControlFrame, ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";

let page: Page;
beforeEach(() => { page = openPage("http://127.0.0.1:7317/"); });
afterEach(() => page.close());

const control: ControlState["control"] = {
  panel_id: "bp_1", machine_id: "local", runs_in: "pc", profile: "agent", agent: { tab_id: "w1:t1", pane_id: "w1:p1" }, target_id: "page-1", holder: "agent",
  url: "https://example.com/", title: "Example", last_action: null, started_at: 1,
};

it("says what the agent asks where it handed the page over, and gives it back with the same button as ever", async () => {
  let back = 0;
  const held: ControlState["control"] = { ...control!, holder: "person", last_action: { by: "agent", kind: "hand-over", reason: "Check it, then press Apply", at: 1 } };
  await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control: held, frame: null }} onInput={() => undefined} onHandBack={() => { back += 1; }} /></SettingsProvider>);
  expect(page.one(".browser-control-action").textContent).toBe("The agent handed you the page: “Check it, then press Apply”");
  await act(async () => { page.one(".browser-control-back").click(); });
  expect(back).toBe(1);
});

it("draws the page in its own proportions, as a window of the new screens may have given it others, and presses where it is pressed", async () => {
  const inputs: PersonInput[] = [];
  const shown = async (frame: ControlFrame | null): Promise<HTMLElement> => {
    await page.render(<SettingsProvider><BrowserControlView state={{ seq: 1, control, frame }} onInput={(input) => inputs.push(input)} onHandBack={() => undefined} /></SettingsProvider>);
    return page.one(".browser-control-page");
  };
  expect((await shown(null)).style.aspectRatio.replaceAll(" ", "")).toBe("1280/800");
  const box = await shown({ data: "data:image/jpeg;base64,", width: 700, height: 500 });
  expect(box.style.aspectRatio.replaceAll(" ", "")).toBe("700/500");
  box.getBoundingClientRect = () => new DOMRect(0, 0, 350, 250);
  await act(async () => { box.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 175, clientY: 125, pointerType: "touch" }) as unknown as Event); });
  // the middle of it, on a page that has 1280 by 800 for this panel
  expect(inputs).toEqual([{ kind: "click", x: 640, y: 400 }]);
});
