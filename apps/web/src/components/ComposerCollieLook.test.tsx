import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { CollieLookContext, type OfferedLook } from "../lib/collieLook.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";

const pane = "collie-look-pane", draftKey = `ovis:composer-draft:${pane}`;
const LINE = '[Worktree open beside this chat: "fix-cart" (feat/fix-cart, /shop/fix-cart)]';
const AT = { machineId: "local", collie: pane, workspace: "w2", folder: "/shop/fix-cart", visit: 0 };
let page: Page;
let sent: unknown[][];
let marks: string[];
let result: ReturnType<ComposerProps["onSend"]>;

beforeEach(() => {
  page = openComposerPage({ frames: "immediate", settings: () => ({ ...DEFAULT_SETTINGS, showUsage: false, showQuickReplies: true }) });
  composerDrafts.set(draftKey, "", "replace");
  sent = []; marks = []; result = true;
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
});

const offered = (more: Partial<OfferedLook["named"]> = {}, branch: string | null = "feat/fix-cart"): OfferedLook =>
  ({ named: { at: AT, beside: true, name: "fix-cart", shared: false, ...more }, branch, mark: (at, mark) => { marks.push(`${mark} ${at.workspace}${at.visit > 0 ? ` visit ${at.visit}` : ""}`); } });
const show = (look: OfferedLook | null, more: Partial<ComposerProps> = {}) => {
  const props: ComposerProps = { paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false, onSend: (...args) => { sent.push(args); return result; }, onAbort: () => {}, onUploadImage: async () => "", ...more };
  return page.render(<CollieLookContext.Provider value={look}><Composer {...props} /></CollieLookContext.Provider>);
};
const box = () => page.one<HTMLTextAreaElement>("textarea.composer-text");
const chip = () => page.container.querySelector<HTMLElement>(".collie-look");
const chipText = () => chip()?.querySelector(".collie-look-name")?.textContent ?? null;
const goes = () => page.one(".collie-look-chip").getAttribute("title");

async function send(value: string, keys: { ctrlKey?: boolean; altKey?: boolean } = {}): Promise<void> {
  await page.type(box(), value);
  await act(async () => {
    const event = new page.window.KeyboardEvent("keydown", { ...keys, key: "Enter", bubbles: true, cancelable: true, keyCode: 13 });
    box().dispatchEvent(event as unknown as Event);
  });
}

describe("the worktree a message to the Collie names", () => {
  it("is shown over the box before the message goes, and stands after the person's words", async () => {
    await show(offered());
    expect(chipText()).toBe("Beside this chat: fix-cart");
    expect(goes()).toBe(`Goes with your message: ${LINE}`);
    expect(page.container.querySelector(`[id="${box().getAttribute("aria-describedby")}"]`)?.textContent).toBe("Beside this chat: fix-cart");
    await send("Merge this and close it");
    // the last one: to an agent only, as a shell would run a line of it
    expect(sent.map((args) => [args[0], args[3]])).toEqual([[`Merge this and close it\n\n${LINE}`, true]]);
    expect(marks).toEqual(["told w2"]);
    expect(box().value).toBe("");
  });

  it("is told only by a message that went", async () => {
    result = "The agent is gone.";
    await show(offered());
    await send("Merge this");
    expect(sent.map((args) => args[0])).toEqual([`Merge this\n\n${LINE}`]);
    expect(marks).toEqual([]);
  });

  it("is told on the visit its message named, where the person went back to it before the message was known to have gone", async () => {
    let gone: (went: true) => void = () => {};
    result = new Promise<true>((resolve) => { gone = resolve; });
    await show(offered({ beside: false }));
    await send("Merge this");
    await show(offered({ beside: false, at: { ...AT, visit: 1 } }));
    expect(marks).toEqual([]);
    await act(async () => { gone(true); });
    expect(marks).toEqual(["told w2"]);
  });

  it("goes with a message sent now or held for the end of the turn, which stays that", async () => {
    await show(offered(), { agentStatus: "working" });
    await send("One", { ctrlKey: true });
    await send("Two", { altKey: true });
    expect(sent).toEqual([[`One\n\n${LINE}`, undefined, false, true, true], [`Two\n\n${LINE}`, undefined, false, true, false, true]]);
    expect(marks).toEqual(["told w2", "told w2"]);
  });

  it("counts for the length a message may have", async () => {
    await show(offered());
    const most = MAX_COMPOSER_CHARS - LINE.length - 2;
    await send("y".repeat(most + 1));
    expect(sent).toEqual([]);
    expect(page.container.textContent).toContain("character limit · 1 over");
    await send("y".repeat(most));
    expect(sent).toHaveLength(1);
  });

  it("can be left out, with the keys in the box after it", async () => {
    await show(offered({ beside: false }));
    expect(chipText()).toBe("Looked at last: fix-cart");
    const out = page.one<HTMLButtonElement>(".collie-look-out");
    expect(out.getAttribute("aria-label")).toBe("Leave fix-cart out of your messages");
    await act(async () => { out.focus(); out.click(); });
    expect(marks).toEqual(["out w2"]);
    expect(document.activeElement).toBe(box());
    await show(null);
    await send("How are you?");
    expect(sent.map((args) => args[0])).toEqual(["How are you?"]);
  });

  it("stays out of a command, a shell line and an answer, and the chip says so", async () => {
    await show(offered());
    for (const text of ["/clear", "!git status"]) {
      await page.type(box(), text);
      expect(goes()).toBe("Not sent with a command or an answer");
    }
    await send("!git status");
    await show(offered(), { agentStatus: "blocked", answerHint: "Type 1–2 to choose…", card: { id: "card-1", refusal: "Choose one." } });
    expect(goes()).toBe("Not sent with a command or an answer");
    await send("2");
    expect(sent.map((args) => args[0])).toEqual(["!git status", "2"]);
    expect(marks).toEqual([]);
  });

  it("shows what tells it from another checkout with the same name", async () => {
    await show(offered({ shared: true }));
    expect(chipText()).toBe("Beside this chat: fix-cart · feat/fix-cart");
    await show(offered({ shared: true }, null));
    expect(chipText()).toBe("Beside this chat: fix-cart · /shop/fix-cart");
  });

  it("is nowhere in a Chat that has none to name", async () => {
    await show(null);
    expect(chip()).toBeNull();
    expect(box().hasAttribute("aria-describedby")).toBe(false);
    await send("Merge this");
    expect(sent).toEqual([["Merge this", undefined, false]]);
  });
});
