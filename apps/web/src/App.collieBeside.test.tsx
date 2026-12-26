import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout, setSystemTime, spyOn } from "bun:test";
import { act, Fragment } from "react";
import type { Ask, AskState } from "../../../packages/protocol/ask.ts";
import type { MachineEvent } from "../../../packages/protocol/machines.ts";
import type { AgentStatus, HerdrPane, ServerMessage, SessionSnapshot, TabInfo, WorkspaceInfo } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { App } from "./App.tsx";
import { AppPaneSlots } from "./AppPaneSlots.tsx";
import type { ChatTimelineProps, ChatTimelineRow } from "./components/ChatTimeline.tsx";
import * as timelineLoader from "./components/chatTimelineLoader.ts";
import { installAppGlobals } from "./lib/appWindow.fixture.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { DROPLET_REPEAT_MS, onDroplet } from "./lib/droplet.ts";
import { GhosttyTerminal } from "../../../packages/terminal/ghostty/terminal.ts";
import { changedProps, memoProps } from "./lib/memoProps.fixture.ts";
import { actUntil, openPage, reactProps, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider, useSettings } from "./lib/settings.ts";
import { storeSplit, type SplitState, type SplitTarget } from "./lib/split.ts";
import { rememberViewedPane } from "./lib/lastViewedPane.ts";
import { storeSelection } from "./lib/useSplitView.ts";

// each case starts the whole App, which a busy machine takes seconds for
setDefaultTimeout(30_000);

// The whole App on a project with a Collie (`c1`, in the main checkout) and two worktrees, whose Chat names both.
const WORKTREES = { w2: "fix-cart", w3: "fix-tax" };
const REPLY = "Working on `fix-cart` and fix-tax. Not a name: [fix-tax](https://example.com/fix-tax).\n\n```\nfix-cart\n```";
const PLACES: Record<string, string[]> = { w1: ["m1", "c1"], w2: ["o1"], w3: ["z1"] };

function roster(places = PLACES, collies = ["c1"]): SessionSnapshot {
  const panes = Object.entries(places).flatMap(([workspace_id, ids]) => ids.map((id) => ({
    pane_id: id, tab_id: `${id}:t`, workspace_id, terminal_id: `${id}:term`, revision: 1, focused: id === "m1", agent: "claude", agent_status: "idle", cwd: `/${workspace_id}`,
  }) as HerdrPane));
  return {
    ...NOTICE_SNAPSHOT, collies, panes,
    workspaces: Object.keys(places).map((id, at) => ({ workspace_id: id, label: WORKTREES[id as "w2"] ?? "shop", active_tab_id: `${places[id]![0]}:t`, number: at + 1, tab_count: places[id]!.length, pane_count: places[id]!.length, focused: at === 0, agent_status: "idle",
      worktree: { is_linked_worktree: id !== "w1", repo_key: "shop", repo_name: "shop", checkout_path: `/${id}` } }) as WorkspaceInfo),
    tabs: panes.map((pane, at) => ({ tab_id: pane.tab_id, workspace_id: pane.workspace_id, label: `Tab of ${pane.pane_id}`, number: at + 1, pane_count: 1, focused: false, agent_status: "idle" }) as TabInfo),
  };
}
const machine = (snapshot: SessionSnapshot) => ({ id: "local", name: "Test PC", kind: "local" as const, enabled: true, state: "connected" as const, error: null, snapshot });
/** A second PC with one pane, `r1`. */
const OTHER_PC = { ...machine(roster({ r1w: ["r1"] }, [])), id: "pc2", name: "PC 2", kind: "address" as const };

/** Every row of a Chat: happy-dom has no heights, and the list Chat uses draws none without them. */
const AllRows = <Row extends ChatTimelineRow>({ rows, renderRow }: ChatTimelineProps<Row>) => <>{rows.map((row, at) => <Fragment key={row.key}>{renderRow(row, at)}</Fragment>)}</>;

let page: Page;
let wide: boolean;
beforeEach(() => {
  page = openPage("http://localhost:4882/"); wide = true;
  // happy-dom cannot read the CSS.escape() in Chat's selector for a row
  Object.defineProperty(page.window.HTMLElement.prototype, "querySelector", { configurable: true, value(this: never, selector: string) {
    return selector.startsWith("[data-chat-row=") ? null : page.window.Element.prototype.querySelector.call(this, selector);
  } });
  // without a width of its own a tab strip draws one tab
  Object.defineProperty(page.window.HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("tab-strip") ? 4096 : 0; } });
});
afterEach(async () => { await page.close(); });

interface Shown {
  push: (snapshot: SessionSnapshot) => Promise<void>; herdrFocus: (pane: string) => Promise<void>; turn: (collie: boolean) => Promise<void>; writes: string[];
  status: (pane: string, status: AgentStatus) => Promise<void>;
  /** What the PC's socket says, on each of the page's connections. */
  says: (...messages: ServerMessage[]) => Promise<void>;
}

async function app(check: (shown: Shown) => Promise<void>, { collie = true, start = "c1", view = "terminal", pcs = [], follow = false, listed }: { collie?: boolean; start?: string; view?: "chat" | "terminal"; pcs?: (typeof OTHER_PC)[]; follow?: boolean; /** the page's own read of the PCs waits for this */ listed?: Promise<void> } = {}): Promise<void> {
  const { window } = page;
  const matchesQuery = (query: string): boolean => wide ? query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)" : query.includes("max-width");
  const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
  window.happyDOM.setViewport({ width: wide ? 1440 : 390, height: 900 });
  const sockets: DeviceNoticeWire[] = [];
  installAppGlobals(page, class extends DeviceNoticeWire {
    constructor(url: string) { super(url); sockets.push(this); }
  });
  page.setGlobals({
    matchMedia, HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement, HTMLDivElement: window.HTMLDivElement, KeyboardEvent: window.KeyboardEvent, PointerEvent: window.PointerEvent, CSS: window.CSS,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  });
  const writes: string[] = [];
  let now = roster();
  const machines = () => [machine(now), ...pcs];
  using _terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  using _timeline = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(AllRows);
  using _account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
  using _fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if ((init?.method ?? "GET") !== "GET") writes.push(url.pathname);
    if (url.pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
    if (url.pathname === "/api/machines") await listed;
    if (url.pathname === "/api/machines") return Response.json({ machines: machines() });
    if (url.pathname === "/api/session") return Response.json({ snapshot: now });
    if (url.pathname.endsWith("pane/conversation")) return Response.json({ source: "claude-transcript", activity: "idle", turns: [
      { role: "user", ts: "2026-12-23T00:00:00.000Z", parts: [{ kind: "text", text: "How is fix-cart?" }] },
      { role: "assistant", ts: "2026-12-23T00:00:01.000Z", parts: [{ kind: "text", text: REPLY }] },
    ] });
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: view, followHerdrFocus: follow }));
  window.localStorage.setItem("ovis:collie", String(collie));
  storeSelection("local", start);
  let update: ReturnType<typeof useSettings>["update"];
  const Switch = () => { ({ update } = useSettings()); return null; };
  try {
    await page.render(<SettingsProvider><Switch /><App /></SettingsProvider>);
    await actUntil(() => sockets.length > 0, "the page's connection");
    await act(async () => { for (const wire of sockets) { wire.open(); wire.snapshot(["machine-events"]); } });
    const listening = () => sockets.find((wire) => wire.sent.some((frame) => frame.type === "machine-events"));
    const event = async (event: MachineEvent) => {
      await actUntil(() => listening() !== undefined, "the page to ask for its PCs' events");
      await act(async () => { listening()!.read({ type: "machine-event", event }); });
    };
    await check({
      writes,
      turn: (collie) => act(async () => { update({ collie }); }),
      push: (snapshot) => { now = snapshot; return event({ type: "machines", machines: machines() }); },
      herdrFocus: (pane) => event({ type: "machine-message", machine_id: "local", message: { type: "pane-focused", pane_id: pane } }),
      status: async (pane, status) => {
        await event({ type: "machine-message", machine_id: "local", message: { type: "pane-status", pane_id: pane, agent_status: status } });
        await actUntil(() => true, "the frame that draws it");
      },
      says: (...messages) => act(async () => { for (const wire of sockets) for (const message of messages) wire.read(message); }),
    });
  } finally {
    await page.render(null);
  }
}

const all = (selector: string, from: ParentNode = page.container): HTMLElement[] => [...from.querySelectorAll<HTMLElement>(selector)];
const paneOf = (slot: HTMLElement): string => (slot.querySelector(".pane-frame.is-current") ?? slot.querySelector("[data-layout-pane]"))?.getAttribute("data-layout-pane") ?? "none";
/** What the slots show, in their order: each one's pane, `*` on the one in use. */
const slots = (): string => all(".pane-slot").map((slot, _, { length }) => paneOf(slot) + (length === 1 || slot.classList.contains("is-active") ? "*" : "")).join(" ");
const shows = (expected: string) => actUntil(() => slots() === expected, `slots "${expected}"`).catch((error: unknown) => { expect(slots()).toBe(expected); throw error; });
const slotOf = (pane: string): HTMLElement => all(".pane-slot").find((slot) => paneOf(slot) === pane)!;
const names = (pane = "c1"): HTMLButtonElement[] => all(".worktree-name", slotOf(pane)) as HTMLButtonElement[];
const chatDrawn = (pane = "c1") => actUntil(() => slotOf(pane)?.querySelector(".markdown code") != null, `the Chat of ${pane}`);
const click = (element: HTMLElement) => act(async () => { element.click(); });
const press = async (worktree: string) => { await chatDrawn(); await click(names().find((name) => name.textContent === worktree)!); };
const pressInside = (pane: string) => act(async () => { slotOf(pane).dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, cancelable: true }) as unknown as Event); });
const close = (pane: string) => all('button[aria-label="Close this half"]', slotOf(pane));
const sidebar = (workspace: string) => click(page.one(`[data-workspace="${workspace}"] .workspace-select`));
/** The person's own split of two halves, `active` the one that shows the pane the page starts on. */
const ownSplit = (active: "a" | "b", other: SplitTarget): SplitState => ({ root: { dir: "row", ratio: 0.7, first: { slot: "a" }, second: { slot: "b" } }, panes: { [active === "a" ? "b" : "a"]: other }, active });
const here = (paneId: string): SplitTarget => ({ machineId: "local", paneId });
const tab = (pane: string) => click(all(`[role="tab"][data-tab-id="${pane}:t"]`)[0]!);

describe("a worktree's name in its Collie's Chat", () => {
  it("is a button that says what it does, in the Collie's own words and nowhere else", async () => {
    await app(async () => {
      await chatDrawn();
      expect(names().map((name) => [name.tagName, name.textContent, name.getAttribute("aria-label"), name.closest("pre, a") === null])).toEqual([
        ["BUTTON", "fix-cart", "Open fix-cart beside this chat", true],
        ["BUTTON", "fix-tax", "Open fix-tax beside this chat", true],
      ]);
      expect(page.container.textContent).toContain("How is fix-cart?");
    });
  });

  it("opens that worktree's agent beside the Collie in its Chat, and the next name takes the same place", async () => {
    await app(async ({ writes }) => {
      await press("fix-cart");
      await shows("c1* o1");
      await chatDrawn("o1");
      expect(names().map((name) => name.getAttribute("aria-current"))).toEqual(["true", null]);
      expect(all(".pane-slot-worktree").map((label) => [paneOf(label.closest<HTMLElement>(".pane-slot")!), label.textContent])).toEqual([["o1", "fix-cart"]]);
      // only the Collie names worktrees
      expect(names("o1")).toEqual([]);
      await press("fix-tax");
      await shows("c1* z1");
      expect(names().map((name) => name.getAttribute("aria-current"))).toEqual([null, "true"]);
      expect(writes.filter((path) => /layout|focus|split|move|tab/.test(path))).toEqual([]);
    });
  });

  it("closes by the pane's ✕, which only that pane has, and by itself with its worktree", async () => {
    await app(async ({ push }) => {
      await press("fix-cart");
      expect(close("c1")).toEqual([]);
      await click(close("o1")[0]!);
      await shows("c1*");
      await press("fix-cart");
      await push(roster({ w1: ["m1", "c1"], w3: ["z1"] }));
      await shows("c1*");
      expect(names().map((name) => name.textContent)).toEqual(["fix-tax"]);
      await push(roster());
      await shows("c1*");
    });
  });

  it("returns the person who was in the pane to the Collie when its worktree goes", async () => {
    await app(async ({ push }) => {
      await press("fix-cart");
      await chatDrawn("o1");
      await pressInside("o1");
      await shows("c1 o1*");
      await push(roster({ w1: ["m1", "c1"], w3: ["z1"] }));
      await shows("c1*");
    });
  });

  it("keeps the keys with the Collie until the person presses inside the pane", async () => {
    await app(async () => {
      await chatDrawn();
      const box = slotOf("c1").querySelector("textarea")!;
      await act(async () => { box.focus(); });
      const name = names()[0]!;
      // a mouse press moves the focus unless it is stopped
      expect(name.dispatchEvent(new page.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }) as unknown as Event)).toBe(false);
      await click(name);
      await chatDrawn("o1");
      expect(slotOf("c1").contains(document.activeElement)).toBe(true);
      await shows("c1* o1");
      await pressInside("o1");
      await shows("c1 o1*");
      await click(close("o1")[0]!);
      await shows("c1*");
      await press("fix-cart");
      await shows("c1* o1");
      // a press on the ✕ takes the focus along, and the ✕ goes with its pane
      await act(async () => { close("o1")[0]!.focus(); });
      await click(close("o1")[0]!);
      await shows("c1*");
      await actUntil(() => slotOf("c1").querySelector("textarea") === document.activeElement, "the keys to go back to the Collie");
    });
  });

  it("shows another view of the pane beside when one is picked, and the Chat again by its name", async () => {
    await app(async () => {
      await press("fix-cart");
      await chatDrawn("o1");
      await click(all('button[aria-label="Show the terminal"]', slotOf("o1"))[0]!);
      expect(slotOf("o1").textContent).not.toContain("Working on");
      await press("fix-tax");
      await press("fix-cart");
      await chatDrawn("o1");
    });
  });
});

describe("the pane beside a Collie and the rest of the page", () => {
  it("shows the view picked for the agent that took the place of a closed one", async () => {
    await app(async ({ push }) => {
      await push(roster({ ...PLACES, w2: ["o1", "o2"] }));
      await press("fix-cart");
      await shows("c1* o1");
      await push(roster({ ...PLACES, w2: ["o2"] }));
      await shows("c1* o2");
      await chatDrawn("o2");
      await click(all('button[aria-label="Show the terminal"]', slotOf("o2"))[0]!);
      expect(slotOf("o2").textContent).not.toContain("Working on");
    }, { view: "chat" });
  });

  it("is away in another tab or worktree, and there again on coming back", async () => {
    await app(async () => {
      await press("fix-cart");
      await tab("m1");
      await shows("m1*");
      await tab("c1");
      await shows("c1* o1");
      await sidebar("w3");
      await shows("z1*");
      await tab("z1");
      await sidebar("w2");
      // asked for in the sidebar, the worktree itself is shown alone
      await shows("o1*");
    });
  });

  it("is there again after a reload", async () => {
    await app(async () => { await press("fix-tax"); });
    await app(async () => { await shows("c1* z1"); });
  });

  it("is there again after a reload by the person who was inside it", async () => {
    await app(async () => { await press("fix-tax"); await chatDrawn("z1"); await pressInside("z1"); await shows("c1 z1*"); });
    await app(async () => { await shows("c1 z1*"); }, { start: "z1" });
  });

  it("leaves a split the person made as it was", async () => {
    const own = ownSplit("a", here("z1"));
    storeSplit(own);
    const kept = (): unknown => JSON.parse(page.window.sessionStorage.getItem("ovis:split")!);
    await app(async () => {
      await shows("m1* z1");
      await tab("c1");
      await shows("c1* z1");
      await press("fix-cart");
      await shows("c1* o1");
      expect(kept()).toEqual(own);
      await click(close("o1")[0]!);
      await shows("c1* z1");
      await press("fix-cart");
      await tab("m1");
      await shows("m1* z1");
    }, { start: "m1" });
    expect(kept()).toEqual(own);
  });

  it("goes to the other half of the person's own split under it, when that half's pane is asked for", async () => {
    storeSplit(ownSplit("a", here("z1")));
    await app(async () => {
      await shows("c1* z1");
      await press("fix-cart");
      await shows("c1* o1");
      await sidebar("w3");
      await shows("c1 z1*");
    });
  });

  it("goes to that half by the PC switcher too, as without the pane beside", async () => {
    storeSplit(ownSplit("b", { machineId: "pc2", paneId: "r1" }));
    rememberViewedPane("pc", "pc2", "pc2", "r1");
    await app(async () => {
      await shows("r1 c1*");
      await press("fix-cart");
      await shows("o1 c1*");
      await click(page.one("button.pc-switch"));
      await click(all('[role^="menuitem"]', document as unknown as ParentNode).find((item) => item.textContent?.includes("PC 2"))!);
      await shows("r1* c1");
    }, { pcs: [OTHER_PC] });
  });

  it("goes to that half when herdr's focus is followed there", async () => {
    storeSplit(ownSplit("a", here("z1")));
    await app(async ({ herdrFocus }) => {
      await press("fix-cart");
      await shows("c1* o1");
      // the person is in herdr's own window
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      await herdrFocus("z1");
      await shows("c1 z1*");
    }, { follow: true });
  });

  it("opens over the person's own split, which keeps both its panes, by a name in the half not in use", async () => {
    storeSplit(ownSplit("a", here("c1")));
    await app(async () => {
      await shows("m1* c1");
      // no pointerdown before it, as a screen reader presses
      await press("fix-cart");
      await chatDrawn("o1");
      await click(close("o1")[0]!);
      await shows("m1 c1*");
    }, { start: "m1" });
  });

  it("goes to the worktree on a phone, with nothing beside, and Back returns to the Collie", async () => {
    wide = false;
    await app(async () => {
      await chatDrawn();
      expect(names().map((name) => name.getAttribute("aria-label"))).toEqual(["Open fix-cart", "Open fix-tax"]);
      const before = page.window.history.length;
      await press("fix-cart");
      await shows("o1*");
      await chatDrawn("o1");
      expect(page.window.history.length).toBe(before + 1);
      expect(page.window.sessionStorage.getItem("ovis:beside")).toBeNull();
    });
  });

  it("has no names in the Chat of an agent that is no Collie", async () => {
    await app(async () => {
      await chatDrawn("m1");
      expect(all(".worktree-name")).toEqual([]);
    }, { start: "m1", view: "chat" });
  });

  it("does not exist with the switch off", async () => {
    page.window.sessionStorage.setItem("ovis:beside", JSON.stringify([{ machineId: "local", collie: "c1", workspace: "w2", folder: "/w2", pane: "o1", ratio: 0.5, chat: true, inside: false }]));
    await app(async () => {
      await chatDrawn();
      await shows("c1*");
      expect(slotOf("c1").querySelector(".markdown code")?.outerHTML).toBe("<code>fix-cart</code>");
      expect(all(".worktree-name")).toEqual([]);
    }, { collie: false, view: "chat" });
  });

  it("goes and comes back with the switch, on the open page", async () => {
    await app(async ({ turn }) => {
      await press("fix-cart");
      await shows("c1* o1");
      await turn(false);
      await shows("c1*");
      expect(names()).toEqual([]);
      await turn(true);
      await press("fix-tax");
      await shows("c1* z1");
    }, { view: "chat" });
  });
});

// App draws again for many things the panes do not show. The pane area is memoized so that they cost it nothing, which one
// prop made anew in App undoes for every person, also with the switch off.
describe("the pane area while the page draws again with nothing changed", () => {
  /** The props of the pane area that App makes anew each time it is drawn, none being the page's own change. */
  const madeAnew = async (): Promise<string[]> => {
    // what the page still loads changes them too, and is over at some time: only a prop made anew is new every time
    const deadline = Bun.nanoseconds() + 5e9;
    for (;;) {
      const before = memoProps(page.container, AppPaneSlots);
      const drawn = reactProps(page.one(".app"));
      await act(async () => { page.window.dispatchEvent(new page.window.PopStateEvent("popstate")); });
      expect(reactProps(page.one(".app"))).not.toBe(drawn);
      const changed = changedProps(before, memoProps(page.container, AppPaneSlots));
      if (changed.length === 0 || Bun.nanoseconds() > deadline) return changed;
    }
  };

  it.each<[string, { collie?: boolean; phone?: boolean; name?: string; split?: SplitState; shown?: string }]>([
    ["the Collie's switch off", { collie: false }],
    ["a Collie open", {}],
    ["a Collie open on a phone", { phone: true }],
    ["a worktree beside its Collie", { name: "fix-cart", shown: "c1* o1" }],
    ["the person's own split", { split: ownSplit("a", here("z1")), shown: "c1* z1" }],
  ])("is given the same props with %s", async (_, { collie = true, phone = false, name, split, shown = "c1*" }) => {
    wide = !phone;
    if (split) storeSplit(split);
    await app(async () => {
      await chatDrawn();
      if (name) await press(name);
      await shows(shown);
      expect(await madeAnew()).toEqual([]);
    }, { collie, view: "chat" });
  });
});

const chip = (pane = "c1"): HTMLElement | null => slotOf(pane)?.querySelector<HTMLElement>(".collie-look") ?? null;
/** What the box of this Chat says its next message names. */
const chipSays = (pane = "c1"): string | null => chip(pane)?.querySelector(".collie-look-name")?.textContent ?? null;
const goesWith = (pane = "c1"): string | null => chip(pane)?.querySelector(".collie-look-chip")?.getAttribute("title") ?? null;
const leaveOut = () => click(chip()!.querySelector<HTMLElement>(".collie-look-out")!);

describe("the worktree the person looks at, in the box of its Collie's Chat", () => {
  it("is the one beside, follows the next name, and is the last one looked at once it is closed", async () => {
    await app(async ({ writes }) => {
      await chatDrawn();
      expect(chip()).toBeNull();
      await press("fix-cart");
      await chatDrawn("o1");
      expect(chipSays()).toBe("Beside this chat: fix-cart");
      expect(goesWith()).toBe('Goes with your message: [Worktree open beside this chat: "fix-cart" (/w2)]');
      // only the Collie is told
      expect(chip("o1")).toBeNull();
      await press("fix-tax");
      expect(chipSays()).toBe("Beside this chat: fix-tax");
      await click(close("z1")[0]!);
      await shows("c1*");
      expect(chipSays()).toBe("Looked at last: fix-tax");
      expect(writes).toEqual([]);
    });
  });

  it("is the one the person went to in the sidebar, and still after a reload", async () => {
    await app(async () => {
      await sidebar("w3");
      await shows("z1*");
      await sidebar("w1");
      await tab("c1");
      await shows("c1*");
      await chatDrawn();
      expect(chipSays()).toBe("Looked at last: fix-tax");
      expect(goesWith()).toBe('Goes with your message: [Worktree I looked at last: "fix-tax" (/w3)]');
    });
    await app(async () => { await chatDrawn(); expect(chipSays()).toBe("Looked at last: fix-tax"); });
  });

  it("stays left out in another tab and back, and is named again by its name", async () => {
    await app(async () => {
      await press("fix-cart");
      await leaveOut();
      expect(chip()).toBeNull();
      await shows("c1* o1");
      await tab("m1");
      await tab("c1");
      await shows("c1* o1");
      await chatDrawn();
      expect(chip()).toBeNull();
      await press("fix-cart");
      expect(chipSays()).toBe("Beside this chat: fix-cart");
    });
  });

  it("is none once its worktree is gone, nor the worktree that has its place", async () => {
    await app(async ({ push }) => {
      await press("fix-cart");
      expect(chipSays()).toBe("Beside this chat: fix-cart");
      await push(roster({ w1: ["m1", "c1"], w3: ["z1"] }));
      await shows("c1*");
      expect(chip()).toBeNull();
      const other = roster();
      await push({ ...other, workspaces: other.workspaces.map((each) => each.workspace_id === "w2" ? { ...each, label: "fix-login", worktree: { ...each.worktree!, checkout_path: "/elsewhere" } } : each) });
      expect(chip()).toBeNull();
    });
  });

  it("is the one beside the Collie in the person's own split too", async () => {
    storeSplit(ownSplit("a", here("z1")));
    await app(async () => {
      await shows("c1* z1");
      await chatDrawn();
      expect(chipSays()).toBe("Beside this chat: fix-tax");
    });
  });

  it("is the last one looked at on a phone, where nothing stands beside", async () => {
    wide = false;
    await app(async () => {
      await press("fix-cart");
      await shows("o1*");
      await chatDrawn("o1");
      expect(chip("o1")).toBeNull();
      await act(async () => { page.window.history.back(); });
      await shows("c1*");
      await chatDrawn();
      expect(chipSays()).toBe("Looked at last: fix-cart");
    });
  });

  for (const room of ["wide", "phone"]) it(`is not one whose name was pressed with no pane there to go to (${room})`, async () => {
    wide = room === "wide";
    page.window.sessionStorage.setItem("ovis:looked", JSON.stringify([{ machineId: "local", collie: "c1", workspace: "w2", folder: "/w2", told: true, out: false }]));
    await app(async ({ push }) => {
      await chatDrawn();
      await push(roster({ ...PLACES, w2: [] }));
      await press("fix-cart");
      await shows("c1*");
      expect(chip()).toBeNull();
      // one with a pane is named again
      await push(roster());
      await press("fix-cart");
      await shows(wide ? "c1* o1" : "o1*");
      if (wide) expect(chipSays()).toBe("Beside this chat: fix-cart");
    });
  });

  it("does not exist for another agent of the project, nor with the switch off", async () => {
    page.window.sessionStorage.setItem("ovis:looked", JSON.stringify([{ machineId: "local", collie: "c1", workspace: "w2", folder: "/w2", told: false, out: false }]));
    await app(async () => {
      await chatDrawn("m1");
      expect(chip("m1")).toBeNull();
      await tab("c1");
      await chatDrawn();
      expect(chipSays()).toBe("Looked at last: fix-cart");
    }, { start: "m1", view: "chat" });
    await app(async () => {
      await chatDrawn();
      expect(chip()).toBeNull();
      expect(slotOf("c1").querySelector("textarea")!.hasAttribute("aria-describedby")).toBe(false);
    }, { collie: false, view: "chat" });
  });
});

const NOW = Date.now();
const card = (state: AskState, id = "q1", rev = 1, at = NOW + rev): Ask =>
  ({ id, rev, from: "c1", agent: "claude", state, question: "Merge fix-cart?", choices: [{ label: "Merge it" }, { label: "Not yet" }], createdAt: at, updatedAt: at });
const asks = (...cards: Ask[]): ServerMessage => ({ type: "asks", asks: cards });
/** The PC as a connection begins: its clock is before every card's, unless `late`. */
const connects = (late = 0): ServerMessage => ({ type: "features", features: ["machine-events"], connection: "c", herdr_lifetime: "new", server_time: NOW + late });
const tabSays = (pane: string): string | null => all(`[role="tab"][data-tab-id="${pane}:t"] [data-status]`)[0]?.dataset["status"] ?? null;
const rowSays = (workspace: string): string | null => all(`[data-workspace="${workspace}"] [data-status]`)[0]?.dataset["status"] ?? null;

describe("a question card of the Collie, for the person who is elsewhere", () => {
  // the same alert again within DROPLET_REPEAT_MS is left out, also one the case before showed: this clock only goes forward
  const later = () => { setSystemTime(Date.now() + 10 * DROPLET_REPEAT_MS); };
  beforeEach(later);
  afterAll(() => { setSystemTime(); });

  it("marks its row and its tab as any agent that waits for an answer, until it is answered or closed", async () => {
    await app(async ({ says, status }) => {
      await says(connects());
      expect([rowSays("w1"), tabSays("c1")]).not.toContain("blocked");
      await says(asks(card("open")));
      expect([rowSays("w1"), tabSays("c1")]).toEqual(["blocked", "blocked"]);
      expect(tabSays("m1")).not.toBe("blocked");
      expect(document.title).toStartWith("(1)");
      // its turn ends: it still asks
      await status("c1", "done");
      expect([rowSays("w1"), tabSays("c1")]).toEqual(["blocked", "blocked"]);
      await says(asks(card("sending", "q1", 2)));
      expect(tabSays("c1")).toBe("done");
      // the answer did not arrive
      await says(asks(card("undelivered", "q1", 3)));
      expect(tabSays("c1")).toBe("blocked");
      await says(asks(card("withdrawn", "q1", 4)));
      expect(tabSays("c1")).toBe("done");
      expect(document.title).not.toStartWith("(");
    }, { start: "m1" });
  });

  it("alerts once for a question, not for its end, and not for one that waited before the page was there", async () => {
    const drops: string[] = [];
    const stop = onDroplet((drop) => { drops.push(`${drop.paneId} ${drop.kind}`); });
    try {
      await app(async ({ says, status }) => {
        await status("c1", "working");
        await says(connects(5), asks(card("open")));
        await status("c1", "done");
        expect([tabSays("c1"), ...drops]).toEqual(["blocked"]);
        await says(asks(card("open"), card("open", "q2", 1, NOW + 9)));
        expect(drops).toEqual(["c1 blocked"]);
        // every change of any question tells them all again
        later();
        await says(asks(card("open"), card("open", "q2", 1, NOW + 9)));
        expect(drops).toEqual(["c1 blocked"]);
        await status("c1", "working");
        await status("c1", "done");
        await says(asks(card("withdrawn", "q1", 2), card("withdrawn", "q2", 2)));
        expect(drops).toEqual(["c1 blocked"]);
        // the next one is told as ever
        later();
        await status("c1", "working");
        await says(asks(card("open", "q3", 1, NOW + 20)));
        // the connection is lost and there again
        const back: ServerMessage = { type: "snapshot", snapshot: NOTICE_SNAPSHOT, features: ["machine-events"] };
        await says(connects(30), back, asks(card("open", "q3", 1, NOW + 20)));
        expect([tabSays("c1"), ...drops]).toEqual(["blocked", "c1 blocked", "c1 blocked"]);
        // answered while it was away: a PC with no question says nothing of them
        await says(connects(40), back);
        await actUntil(() => tabSays("c1") !== "blocked");
      }, { start: "m1" });
    } finally { stop(); }
  });

  for (const order of ["before the page has its panes", "between the page's own read and its PC's first roster"]) it(`alerts once for a question that comes ${order}`, async () => {
    const drops: string[] = [];
    const stop = onDroplet((drop) => { drops.push(`${drop.paneId} ${drop.kind}`); });
    let list = () => {};
    const listed = new Promise<void>((resolve) => { list = resolve; });
    if (order.startsWith("between")) list();
    try {
      await app(async ({ says, push, status }) => {
        if (order.startsWith("between")) await actUntil(() => rowSays("w1") !== null || tabSays("c1") !== null || all('[role="tab"]').length > 1, "the panes");
        await says(connects(), asks(card("open")));
        list();
        await actUntil(() => tabSays("c1") === "blocked", "the mark");
        await push(roster());
        expect(drops).toEqual(["c1 blocked"]);
        later();
        await push(roster());
        await status("c1", "working");
        await status("c1", "done");
        expect(drops).toEqual(["c1 blocked"]);
      }, { start: "m1", listed });
    } finally { stop(); }
  });

  it("alerts for no question that waited, nor for one that ended, before the page had its panes", async () => {
    const drops: string[] = [];
    const stop = onDroplet((drop) => { drops.push(`${drop.paneId} ${drop.kind}`); });
    let list = () => {};
    const listed = new Promise<void>((resolve) => { list = resolve; });
    try {
      await app(async ({ says, push }) => {
        await says(connects(5), asks(card("open")));
        await says(asks(card("open"), card("open", "q2", 1, NOW + 9)));
        await says(asks(card("withdrawn", "q1", 2), card("withdrawn", "q2", 2, NOW + 10)));
        await says(asks(card("open", "q3", 1, NOW + 1)));
        list();
        await actUntil(() => tabSays("c1") === "blocked", "the mark");
        await push(roster());
        expect(drops).toEqual([]);
      }, { start: "m1", listed });
    } finally { stop(); }
  });

  it("alerts for a prompt of the Collie itself beside its waiting card", async () => {
    const drops: string[] = [];
    const stop = onDroplet((drop) => { drops.push(`${drop.paneId} ${drop.kind}`); });
    try {
      await app(async ({ says, status }) => {
        await status("c1", "working");
        await says(connects(), asks(card("open")));
        expect(drops).toEqual(["c1 blocked"]);
        later();
        await status("c1", "blocked");
        expect([tabSays("c1"), ...drops]).toEqual(["blocked", "c1 blocked", "c1 blocked"]);
        later();
        await status("c1", "working");
        await status("c1", "done");
        expect([tabSays("c1"), ...drops]).toEqual(["blocked", "c1 blocked", "c1 blocked"]);
      }, { start: "m1" });
    } finally { stop(); }
  });

  it("alerts for each card that comes while the Collie stands at a prompt of its own, and for no end of one", async () => {
    const drops: string[] = [];
    const stop = onDroplet((drop) => { drops.push(`${drop.paneId} ${drop.kind}`); });
    try {
      await app(async ({ says, status }) => {
        await says(connects());
        await status("c1", "working");
        await status("c1", "blocked");
        expect(drops.splice(0)).toEqual(["c1 blocked"]);
        later();
        await says(asks(card("open")));
        expect(drops.splice(0)).toEqual(["c1 blocked"]);
        later();
        await says(asks(card("open"), card("open", "q2", 1, NOW + 9)));
        expect(drops.splice(0)).toEqual(["c1 blocked"]);
        later();
        await status("c1", "blocked");
        await says(asks(card("withdrawn", "q1", 2), card("open", "q2", 1, NOW + 9)));
        await says(asks(card("withdrawn", "q1", 2), card("withdrawn", "q2", 2, NOW + 10)));
        expect([tabSays("c1"), ...drops]).toEqual(["blocked"]);
      }, { start: "m1" });
    } finally { stop(); }
  });

  it("leaves the Collie's own Chat as it is: at rest, and its box takes a message", async () => {
    await app(async ({ says, status }) => {
      await chatDrawn();
      const box = () => slotOf("c1").querySelector<HTMLElement>('[role="status"][data-status]')?.dataset["status"];
      const before = box();
      await says(connects(), asks(card("open")));
      expect([tabSays("c1"), box()]).toEqual(["blocked", before]);
      await status("c1", "working");
      expect([tabSays("c1"), box()]).toEqual(["blocked", "working"]);
    }, { view: "chat" });
  });

  it("changes nothing on a device whose switch is off", async () => {
    await app(async ({ says }) => {
      await says(connects());
      const before = [page.container.innerHTML, document.title];
      await says(asks(card("open")));
      expect([page.container.innerHTML, document.title]).toEqual(before);
    }, { collie: false, start: "m1" });
  });
});
