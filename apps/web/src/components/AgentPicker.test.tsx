import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { AgentMark } from "./AgentMark.tsx";
import { AgentPicker, typedRow, type AgentPickerProps } from "./AgentPicker.tsx";

const agents = [{ kind: "codex", label: "Codex" }, { kind: "claude", label: "Claude Code" }];
const render = (props: Partial<AgentPickerProps>): string =>
  renderToStaticMarkup(createElement(AgentPicker, { agents, value: "", labelledBy: "agent", onChange: () => {}, ...props }));
const mark = (agent: string): string => renderToStaticMarkup(createElement(AgentMark, { agent, size: 16 }));
const shownName = (markup: string): string => markup.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "");

describe("AgentPicker", () => {
  it("leads with a plain shell, and shows the chosen agent's mark with its name", () => {
    const shell = render({});
    expect(shownName(shell)).toBe("Shell");
    for (const { kind } of agents) expect(shell).not.toContain(mark(kind));
    const claude = render({ value: "claude" });
    expect(shownName(claude)).toBe("Claude Code");
    expect(claude).toContain(mark("claude"));
  });

  it("lists the agents alone when told so: no shell, and a value outside the list falls to the first agent", () => {
    const codex = render({ shell: false, value: "codex" });
    expect(shownName(codex)).toBe("Codex");
    expect(codex).toContain(mark("codex"));
    const unlisted = render({ shell: false, value: "" });
    expect(shownName(unlisted)).toBe("Codex");
    expect(unlisted).toContain(mark("codex"));
  });
});

describe("AgentPicker's list and the dialog scrolling under it", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  // A phone's tap can scroll the dialog to bring the picker in view; the browser reports that scroll a frame later,
  // after the list opened (palette-machines-demo-regression's phone pass saw the list shut 7 ms after it opened)
  it("stays open through a scroll that leaves its anchor where the list was placed, and closes once the anchor moves", async () => {
    await page.render(createElement("div", { className: "modal-body" }, createElement(AgentPicker, { agents, value: "codex", labelledBy: "agent", onChange: () => {} })));
    let top = 145;
    const root = page.one(".agent-picker");
    Object.defineProperty(root, "getBoundingClientRect", { value: () => new page.window.DOMRect(0, top, 300, 40) });
    const trigger = page.one('[role="combobox"]');
    await act(async () => { trigger.click(); });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const scroll = () => page.one(".modal-body").dispatchEvent(new page.window.Event("scroll") as unknown as Event);
    await act(async () => { scroll(); });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(3);
    top = 100;
    await act(async () => { scroll(); });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("AgentPicker's Add another agent row", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  async function openList(props: Partial<AgentPickerProps>) {
    const chosen: string[] = [];
    let added = 0;
    await page.render(createElement(AgentPicker, { agents, value: "codex", labelledBy: "agent", onChange: (kind) => chosen.push(kind), ...props, ...(props.addAgent ? { addAgent: { ...props.addAgent, onSelect: () => { added += 1; } } } : {}) }));
    const trigger = page.one('[role="combobox"]');
    Object.defineProperty(trigger, "getBoundingClientRect", { value: () => new page.window.DOMRect(0, 0, 300, 40) });
    await act(async () => { trigger.click(); });
    const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    return { trigger, rows, chosen, added: () => added };
  }

  it("ends the list with the row, which opens the add flow and picks no agent", async () => {
    const { rows, chosen, added } = await openList({ addAgent: { label: "Add another agent…", onSelect: () => {} } });
    const labels = rows().map((row) => row.querySelector('[class="menu-item-main"]')?.textContent);
    expect(labels).toEqual(["Shell", "Codex", "Claude Code", "Add another agent…"]);
    await act(async () => { rows().at(-1)?.click(); });
    expect(added()).toBe(1);
    expect(chosen).toEqual([]);
  });

  it("reaches the row from the keyboard: End then Enter", async () => {
    const { trigger, chosen, added } = await openList({ addAgent: { label: "Add another agent…", onSelect: () => {} } });
    const key = (name: string) => trigger.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }) as unknown as Event);
    await act(async () => { key("End"); });
    await act(async () => { key("Enter"); });
    expect(added()).toBe(1);
    expect(chosen).toEqual([]);
  });

  it("has no such row unless asked", async () => {
    const { rows } = await openList({});
    expect(rows()).toHaveLength(3);
  });
});

describe("AgentPicker's list and the letters typed", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  const many = [{ kind: "codex", label: "Codex" }, { kind: "claude", label: "Claude Code" }, { kind: "cline", label: "Cline" }, { kind: "pi", label: "Pi" }];
  const opened = async (props: Partial<AgentPickerProps> = {}) => {
    const chosen: string[] = [];
    await page.render(createElement(AgentPicker, { agents: many, value: "", labelledBy: "agent", onChange: (kind) => chosen.push(kind), ...props }));
    const trigger = page.one('[role="combobox"]');
    Object.defineProperty(trigger, "getBoundingClientRect", { value: () => new page.window.DOMRect(0, 0, 300, 40) });
    let now = 5_000;
    const key = async (name: string, init: { code?: string; ctrlKey?: boolean; after?: number } = {}): Promise<boolean> => {
      const event = new page.window.KeyboardEvent("keydown", { key: name, code: init.code ?? "", ctrlKey: init.ctrlKey ?? false, bubbles: true, cancelable: true });
      now += init.after ?? 50;
      Object.defineProperty(event, "timeStamp", { value: now });
      let left = true;
      await act(async () => { left = trigger.dispatchEvent(event as unknown as Event); });
      return left;
    };
    const type = async (word: string) => { for (const letter of word) await key(letter); };
    const at = () => document.getElementById(trigger.getAttribute("aria-activedescendant") ?? "")?.querySelector(".menu-item-main")?.textContent ?? null;
    return { trigger, chosen, key, type, at };
  };

  it("goes to the agent whose name starts with them, and Enter takes it", async () => {
    const { trigger, chosen, key, type, at } = await opened();
    await act(async () => { trigger.click(); });
    expect(at()).toBe("Shell");
    await type("Cla");
    expect(at()).toBe("Claude Code");
    await key("Enter");
    expect(chosen).toEqual(["claude"]);
  });

  it("opens a closed list on them", async () => {
    const { trigger, chosen, key, type, at } = await opened();
    await type("pi");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(at()).toBe("Pi");
    expect(chosen).toEqual([]);
    await key("Enter");
    expect(chosen).toEqual(["pi"]);
  });

  it("takes a space in a name as a letter, and as the choice when nothing is being typed", async () => {
    const { chosen, key, type, at } = await opened();
    await type("claude c");
    expect(at()).toBe("Claude Code");
    expect(chosen).toEqual([]);
    await key(" ", { after: 1_500 });
    expect(chosen).toEqual(["claude"]);
  });

  it("takes the row on a space that no name has after the letters typed", async () => {
    const { trigger, chosen, key, type } = await opened();
    await act(async () => { trigger.click(); });
    await type("s");
    await key(" ");
    expect(chosen).toEqual([""]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await type("pi");
    await key(" ");
    expect(chosen).toEqual(["", "pi"]);
  });

  it("starts another word once a row was taken or the list closed, however soon", async () => {
    const { trigger, chosen, key, type, at } = await opened();
    await type("cla");
    await act(async () => { [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent?.includes("Claude Code"))!.click(); });
    expect(chosen).toEqual(["claude"]);
    await key("p");
    expect(at()).toBe("Pi");
    // closed and opened again with the pointer
    await act(async () => { trigger.click(); });
    await act(async () => { trigger.click(); });
    await key("c");
    expect(at()).toBe("Codex");
  });

  it("starts another word after a pause, and stays where it is on a word no agent has", async () => {
    const { key, type, at } = await opened();
    await type("cl");
    await key("p", { after: 1_500 });
    expect(at()).toBe("Pi");
    await key("x", { after: 1_500 });
    expect(at()).toBe("Pi");
  });

  it("reads the key on a keyboard whose letters are not Latin, and leaves a shortcut alone", async () => {
    const { trigger, key, at } = await opened();
    expect(await key("c", { code: "KeyC", ctrlKey: true })).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await key("ㅔ", { code: "KeyP" });
    expect(at()).toBe("Pi");
  });

  it("goes round the agents of one letter pressed again", () => {
    const labels = ["Shell", ...many.map((agent) => agent.label)];
    expect(typedRow(labels, "c", 0)).toBe(1);
    expect(typedRow(labels, "cc", 1)).toBe(2);
    expect(typedRow(labels, "ccc", 2)).toBe(3);
    expect(typedRow(labels, "cccc", 3)).toBe(1);
    expect(typedRow(labels, "cl", 2)).toBe(2);
  });
});
