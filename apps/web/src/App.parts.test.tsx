import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act } from "react";

import type { Machine } from "../../../packages/protocol/machines.ts";
import type { ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { App } from "./App.tsx";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { installAppGlobals } from "./lib/appWindow.fixture.ts";
import { drawnWorkspaceRows } from "./lib/adjacentTarget.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "../../../packages/terminal/ghostty/terminal.ts";
import { openPage, reactProps, type Page } from "./lib/page.fixture.ts";
import { paneContentKey } from "./lib/panePresentation.ts";
import { PANE_TABPANEL_ID } from "./lib/paneRegion.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

// The desktop App with one workspace of two tabs, the first with two panes: what its header, its pane slot, its actions
// and its dialogs draw and do.
const snapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [{ workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 2, pane_count: 3, focused: true, agent_status: "idle", worktree: null }],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "First", number: 1, pane_count: 2, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w1", label: "Second", number: 2, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p3", workspace_id: "w1", tab_id: "t1", terminal_id: "term3", revision: 1, focused: false, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w1", tab_id: "t2", terminal_id: "term2", revision: 1, focused: false, agent_status: "idle", cwd: "/work/beta", restore_error: "No test terminal" },
  ],
};

let page: Page;
beforeEach(() => { page = openPage("http://localhost:4882/"); });
afterEach(async () => { await page.close(); });

type Sent = { pathname: string; body: unknown };

const tabCreated = (): Response => Response.json({ pane_id: "p9", tab_id: "t9", workspace_id: "w1" });

interface AppSetup {
  /** this test's own answers, before the ones below */
  readonly answer?: (pathname: string) => Response | undefined;
  readonly settings?: object;
  /** the browser's storage as App finds it */
  readonly stored?: () => void;
  /** the build whose panes throw as they draw (lib/crashProbe.ts) */
  readonly crashingPane?: true;
}

async function renderApp(check: (sent: (pathname: string) => Sent[], wire: DeviceNoticeWire) => Promise<void>, tabCreate: (body: unknown) => Response = tabCreated, setup: AppSetup = {}): Promise<void> {
  const { window } = page;
  const matchesQuery = (query: string): boolean => query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)";
  const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
  window.happyDOM.setViewport({ width: 1440, height: 900 });
  Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
  page.setGlobals({ matchMedia, HTMLInputElement: window.HTMLInputElement, HTMLTextAreaElement: window.HTMLTextAreaElement });
  const sockets: DeviceNoticeWire[] = [];
  installAppGlobals(page, class extends DeviceNoticeWire {
    constructor(url: string) { super(url); sockets.push(this); }
  });
  if (setup.crashingPane) page.setGlobals({ __HERDR_TEST_HOOKS__: true });

  const calls: Sent[] = [];
  const sent = (pathname: string): Sent[] => calls.filter((call) => call.pathname === pathname);
  using _terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  using _account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
  using _fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), window.location.href);
    const own = setup.answer?.(pathname);
    if (own !== undefined) {
      calls.push({ pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return own;
    }
    if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
    calls.push({ pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    if (pathname === "/api/machines") return Response.json({ machines: [{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot }] });
    if (pathname === "/api/tab/create") return tabCreate(calls.at(-1)!.body);
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));

  window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", ...setup.settings }));
  storeSelection("local", "p1");
  setup.stored?.();
  try {
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    await check(sent, sockets.at(-1)!);
  } finally {
    await page.render(null);
  }
}

const press = (key: string, code: string) => act(async () => {
  page.window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
});
const headerTab = (): string | null => page.container.querySelector('header .header-tabs [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id") ?? null;
const panelLabel = (): string | null => page.container.querySelector(`#${PANE_TABPANEL_ID}`)?.getAttribute("aria-label") ?? null;
const currentPane = (): string | null => page.container.querySelector(".pane-frame.is-current")?.getAttribute("data-layout-pane") ?? null;

it("draws the selected pane's tab row, lens switch, Files and connection in the header, and its slot below", async () => {
  await renderApp(async () => {
    const header = page.one("header.app-header.is-zoned");
    expect(headerTab()).toBe("t1");
    expect(header.querySelector('.view-switch[role="group"][aria-label="Chat / Terminal"]')).not.toBeNull();
    expect(header.querySelector('.header-files-button[aria-label="Browse files"]')).not.toBeNull();
    expect(header.querySelector('.header-meta .conn[role="status"]')).not.toBeNull();
    const slot = page.one('.pane-split > .pane-slot[data-slot="a"]');
    expect(slot.getAttribute("data-machine")).toBe("local");
    const panel = page.one(`#${PANE_TABPANEL_ID}`);
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panelLabel()).toBe("First");
    expect(slot.contains(panel)).toBe(true);
  });
});

it("moves to the next pane inside a tab, to the next tab, and round to the first pane after the last", async () => {
  await renderApp(async () => {
    expect([headerTab(), currentPane()]).toEqual(["t1", "p1"]);
    await press("ArrowDown", "ArrowDown");
    expect([headerTab(), currentPane()]).toEqual(["t1", "p3"]);
    await press("}", "BracketRight");
    expect([headerTab(), panelLabel(), currentPane()]).toEqual(["t2", "Second", "p2"]);
    await press("ArrowDown", "ArrowDown");
    expect([headerTab(), panelLabel(), currentPane()]).toEqual(["t1", "First", "p1"]);
  });
});

it("opens New workspace and the palette from their shortcuts", async () => {
  const waitForSelector = async (selector: string) => {
    const deadline = Date.now() + 5_000;
    while (!page.window.document.querySelector(selector)) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${selector}`);
      await Bun.sleep(10);
      await act(async () => {});
    }
    return page.window.document.querySelector(selector);
  };
  await renderApp(async () => {
    expect(page.window.document.querySelector(".new-session-modal")).toBeNull();
    await press("O", "KeyO");
    const titleEl = await waitForSelector("#new-session-title");
    const title = titleEl?.textContent ?? null;
    expect(title?.startsWith("New workspace")).toBe(true);
    expect(page.window.document.querySelector('.command-palette[role="dialog"]')).toBeNull();
    await press("K", "KeyK");
    expect(await waitForSelector('.command-palette[role="dialog"][aria-label="Command palette"]')).not.toBeNull();
  });
});

it("asks for a shell tab in the selected pane's workspace and folder from the header's +", async () => {
  await renderApp(async (sent) => {
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create").map((call) => call.body)).toEqual([{ workspace_id: "w1", cwd: "/work/alpha", label: null, agent: null }]);
  });
});

it("asks again without the folder when the workspace's folder is gone, so the server starts the tab at home (#4819)", async () => {
  const gone = (body: unknown): Response => (body as { cwd: string | null }).cwd === null ? tabCreated()
    : Response.json({ error: { code: "invalid_cwd", message: "cwd must be an existing directory" } }, { status: 400 });
  await renderApp(async (sent) => {
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create").map((call) => call.body)).toEqual([
      { workspace_id: "w1", cwd: "/work/alpha", label: null, agent: null },
      { workspace_id: "w1", cwd: null, label: null, agent: null },
    ]);
  }, gone);
});

it("says why, and opens nothing at home, when the workspace's folder is there but cannot be opened (#6612)", async () => {
  const closed = (): Response => Response.json({ error: { code: "permission_denied", message: "cwd cannot be opened (EACCES)" } }, { status: 400 });
  await renderApp(async (sent) => {
    await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
    expect(sent("/api/tab/create").map((call) => call.body)).toEqual([{ workspace_id: "w1", cwd: "/work/alpha", label: null, agent: null }]);
    expect(page.one('header .header-tabs [role="alert"]').textContent).toBe("New terminal failed: This folder cannot be opened.");
  }, closed);
});

it.each([
  ["lets the subscribed roster supply the new terminal without an extra machines read", true],
  ["reads the machines once when the subscribed roster does not bring the new terminal", false],
] as const)("%s", async (_, brought) => {
  // The page's own timers move only when told: the read a new tab asks for is due half a second after it, and a busy
  // machine takes longer than that to come to the roster's push below.
  jest.useFakeTimers();
  try {
    await renderApp(async (sent, wire) => {
      const roster = (told: SessionSnapshot) => act(async () => wire.read({ type: "machine-event", event: { type: "machines", machines: [
        { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: told },
      ] } }));
      await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
      expect(wire.sent.some((frame) => frame.type === "machine-events")).toBe(true);
      await roster(snapshot); // a subscription is answered with the roster, and the page's own reads come every 30 s from then on
      const reads = sent("/api/machines").length;
      await act(async () => { page.one<HTMLButtonElement>("header .header-tabs .tab-strip-add").click(); });
      expect(sent("/api/tab/create")).toHaveLength(1);
      if (brought) {
        await roster({
          ...snapshot,
          panes: [...snapshot.panes, { ...snapshot.panes[2]!, pane_id: "p9", tab_id: "t9", terminal_id: "term9" }],
          tabs: [...snapshot.tabs, { ...snapshot.tabs[1]!, tab_id: "t9", number: 3 }],
        });
        expect(headerTab()).toBe("t9");
      }
      await act(async () => { jest.advanceTimersByTime(10_000); });
      expect(sent("/api/machines").length - reads).toBe(brought ? 0 : 1);
    });
  } finally {
    jest.useRealTimers();
  }
});

it("updates the waiting badge and selected title through the feed without committing any of the 21 peer tabs", async () => {
  Object.defineProperty(page.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() {
    return this.classList.contains("tab-strip") ? 4096 : 0;
  } });
  await renderApp(async (_, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    const many = structuredClone(snapshot);
    for (let i = 3; i <= 22; i++) {
      many.tabs.push({ ...snapshot.tabs[1]!, tab_id: `t${i}`, label: `Tab ${i}`, number: i });
      many.panes.push({ ...snapshot.panes[2]!, pane_id: `extra${i}`, tab_id: `t${i}`, terminal_id: `extra${i}` });
    }
    many.workspaces[0]!.tab_count = many.tabs.length;
    many.workspaces[0]!.pane_count = many.panes.length;
    const push = (snapshot: SessionSnapshot) => act(async () => wire.read({ type: "machine-event", event: { type: "machines", machines: [
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
    ] } }));
    await push(many);
    const tabs = [...page.container.querySelectorAll('[role="tab"][data-tab-id]')];
    expect(tabs).toHaveLength(22);
    const second = page.one('[role="tab"][data-tab-id="t2"]');
    const before = tabs.map(reactProps);
    const root = page.one(".app");
    const appProps = reactProps(root);
    await act(async () => {
      wire.read({ type: "machine-event", event: { type: "machine-message", machine_id: "local",
        message: { type: "pane-status", pane_id: "p2", agent_status: "blocked" } } });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(second.querySelector('[data-status="blocked"]')).not.toBeNull();
    expect(document.title).toStartWith("(1) ");
    expect(tabs.filter((el, i) => reactProps(el) !== before[i]).map((el) => el.getAttribute("data-tab-id"))).toEqual(["t2"]);
    expect(reactProps(root) === appProps).toBe(true);

    const peer = reactProps(second);
    const renamed = structuredClone(many);
    renamed.panes[0]!.terminal_title = "Build report";
    renamed.panes[2]!.agent_status = "blocked";
    await push(renamed);
    expect(document.title).toContain("Build report");
    expect(page.one("h1").textContent).toBe("Build report");
    expect(reactProps(second) === peer).toBe(true);
  });
});

it("keeps actionable PC and pairing requests outside NoticeSlot while folding passive notices inside it", async () => {
  await renderApp(async (_, wire) => {
    await act(async () => {
      wire.open();
      wire.snapshot(["machine-events"]);
      wire.read({
        type: "machine-event",
        event: {
          type: "machines",
          machines: [
            { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
            { id: "remote-1", name: "Build box", kind: "address", enabled: true, state: "connected", error: null, updating: { job_id: "job-1", step: "Asking this PC's own Ovis to update itself…", ovis: true }, snapshot: null },
          ],
        },
      });
      wire.read({
        type: "machine-event",
        event: { type: "device-removed", event_id: "ev-1", device_id: "dev-1", label: "Old phone", removed_at: new Date().toISOString() },
      });
      wire.read({
        type: "machine-event",
        event: { type: "device-removed", event_id: "ev-2", device_id: "dev-2", label: "Old tablet", removed_at: new Date().toISOString() },
      });
    });

    const slot = page.one(".notice-slot");

    const machineBanner = [...page.container.querySelectorAll<HTMLElement>(".update-notice")].find((el) => el.textContent?.includes("Build box"));
    expect(machineBanner !== undefined).toBe(true);
    expect(machineBanner!.closest(".notice-slot") === null).toBe(true);
    expect(machineBanner!.hasAttribute("data-notice-folded")).toBe(false);

    const removedInSlot = slot.querySelectorAll(".is-paired");
    expect(removedInSlot.length).toBe(2);
    expect(slot.getAttribute("data-count")).toBe("2");
  });
});

const rosterOf = (own: SessionSnapshot, ...others: Machine[]): ServerMessage => ({ type: "machine-event", event: { type: "machines", machines: [
  { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: own }, ...others,
] } });

it("steps to a background workspace that just became blocked, while its PC is folded among several (#6607)", async () => {
  const own = structuredClone(snapshot);
  for (const [n, label] of [[2, "Beta"], [3, "Nightly"]] as const) {
    own.workspaces.push({ ...snapshot.workspaces[0]!, workspace_id: `w${n}`, number: n, label, active_tab_id: `w${n}t`, tab_count: 1, pane_count: 1, focused: false, ...(n === 3 ? { tokens: { role: "background" } } : {}) });
    own.tabs.push({ ...snapshot.tabs[1]!, tab_id: `w${n}t`, workspace_id: `w${n}`, label: `${label} tab`, number: 1 });
    own.panes.push({ ...snapshot.panes[2]!, pane_id: `w${n}p`, tab_id: `w${n}t`, workspace_id: `w${n}`, terminal_id: `w${n}term`, agent: "codex" });
  }
  const other: Machine = { id: "box", name: "Build box", kind: "address", enabled: true, state: "connected", error: null, snapshot: { ...NOTICE_SNAPSHOT } };
  await renderApp(async (_, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    await act(async () => wire.read(rosterOf(own, other)));
    const status = (agent_status: "blocked" | "idle") => act(async () => {
      wire.read({ type: "machine-event", event: { type: "machine-message", machine_id: "local", message: { type: "pane-status", pane_id: "w3p", agent_status } } });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    // the folded PC draws no row, so the key goes by the roster
    expect(drawnWorkspaceRows("local")).toBeNull();
    await press("Y", "KeyY");
    expect(panelLabel()).toBe("Beta tab");
    await press("Y", "KeyY");
    expect(panelLabel()).toBe("First");
    await press("Y", "KeyY");
    await status("blocked");
    await press("Y", "KeyY");
    expect(panelLabel()).toBe("Nightly tab");
  }, tabCreated, {
    settings: { sidebarBackgroundWorkspaces: true, shortcutOverrides: { "next-workspace": "y" } },
    stored: () => page.window.localStorage.setItem("ovis:pc-collapsed:local", "1"),
  });
});

it("names a split's pane by its title now, where its half could not be drawn, when only the title changed (#6607)", async () => {
  page.window.history.replaceState(null, "", "/?crash=pane");
  using _error = spyOn(console, "error").mockImplementation(() => {});
  await renderApp(async (_, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    const titled = (first: string, second: string) => {
      const own = structuredClone(snapshot);
      own.panes[0]!.terminal_title = first;
      own.panes[2]!.terminal_title = second;
      return act(async () => wire.read(rosterOf(own)));
    };
    const titles = () => [...page.container.querySelectorAll(".pane-slot-title")].map((title) => title.textContent);
    await titled("Build", "Review");
    expect(titles()).toEqual(["Build", "Review"]);
    await titled("Build report", "Review");
    expect(titles()).toEqual(["Build report", "Review"]);
    await titled("Build report", "Review notes");
    expect(titles()).toEqual(["Build report", "Review notes"]);
  }, tabCreated, {
    crashingPane: true,
    stored: () => page.window.sessionStorage.setItem("ovis:split", JSON.stringify({ other: { machineId: "local", paneId: "p2" }, bSide: "right", active: "a" })),
  });
});

it("names the pane area by its tab, which a new pane title leaves and a renamed tab changes at once (#6607)", async () => {
  await renderApp(async (_, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    const own = structuredClone(snapshot);
    own.panes[0]!.terminal_title = "Build report";
    await act(async () => wire.read(rosterOf(own)));
    expect(panelLabel()).toBe("First");
    const renamed = structuredClone(own);
    renamed.tabs[0]!.label = "Reports";
    await act(async () => wire.read(rosterOf(renamed)));
    expect(panelLabel()).toBe("Reports");
  });
});

it("tells the PC of a finish read just before the page locked, once it is unlocked (#6607)", async () => {
  let authenticated = true, seenAnswers = false;
  const own = structuredClone(snapshot);
  Object.assign(own, { finish_epoch: "server-a" });
  Object.assign(own.panes[0]!, { agent: "codex", agent_status: "done", finish_id: 7 });
  delete own.panes[0]!.restore_error; // a pane that did not come back is not one read
  const thisPc: Machine = { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: own };
  await renderApp(async (sent, wire) => {
    await act(async () => { wire.open(); wire.snapshot(["machine-events"]); });
    await act(async () => wire.read(rosterOf(own)));
    const told = () => sent("/api/seen").map((call) => (call.body as { pane: string; id: number }));
    expect(told()).toMatchObject([{ pane: "p1", id: 7 }]);
    // another pane is in front by the time the page locks: nothing shows the finished one again
    await press("}", "BracketRight");
    expect(panelLabel()).toBe("Second");
    const look = () => act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    authenticated = false;
    await look();
    expect(page.container.querySelector(".pane-slot")).toBeNull();
    const refused = told().length; // a slow computer may have tried again before the lock
    authenticated = true; seenAnswers = true;
    await look();
    expect(page.container.querySelector(".pane-slot")).not.toBeNull();
    const deadline = Date.now() + 5_000;
    while (told().length === refused && Date.now() < deadline) await act(async () => { await Bun.sleep(25); });
    expect(told().slice(refused)).toMatchObject([{ pane: "p1", id: 7 }]);
  }, tabCreated, { stored: () => {
    // no terminal draws here: what a drawn one says of itself, in either view
    for (const view of ["terminal", "chat"] as const) {
      const drawn = document.createElement("i");
      drawn.setAttribute("data-pane-content", paneContentKey(thisPc, own.panes[0]!, view)!);
      document.body.append(drawn);
    }
  }, answer: (pathname) => pathname === "/api/seen" ? new Response(null, { status: seenAnswers ? 200 : 502 })
    : pathname === "/api/health" ? Response.json({ auth: { required: true, authenticated, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } })
      : pathname === "/api/machines" ? authenticated ? Response.json({ machines: [thisPc] })
        : Response.json({ error: { code: "unauthorized", message: "sign in" } }, { status: 401 }) : undefined });
});
