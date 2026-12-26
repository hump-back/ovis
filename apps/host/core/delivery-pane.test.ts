import { afterEach, expect, it, mock, spyOn } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { ProcessInfo } from "../herdr/client.ts";
import * as herdr from "../herdr/client.ts";
import { HerdrLifetime } from "../herdr-host/herdr-lifetime.ts";
import { StatusRoster } from "./status-roster.ts";
import { readDeliveryPane } from "./delivery-pane.ts";
import { attachedQueue } from "./pending.fake.ts";
import * as selection from "../panes/agy-selection.ts";
import * as agyStore from "../agents/agy/agy-store.ts";
import * as processStart from "../platform/process-start.ts";

afterEach(() => mock.restore());

function example(agent = "agy") {
  const pane: HerdrPane = { pane_id: "p", terminal_id: "terminal", agent, agent_status: "idle", focused: false, revision: 1, tab_id: "t", workspace_id: "w" };
  const roster = new StatusRoster(() => {}, () => null);
  const session = { socket: "initial" };
  const lifetime = new HerdrLifetime(() => session.socket);
  const source = { roster, lifetime, stopped: false, remoteHc: false, guarded: () => false };
  const others = Array.from({ length: 79 }, (_, i) => ({ ...pane, pane_id: String(i) }));
  const accept = () => roster.accept([...others, { ...pane }], roster.beginRead());
  accept();
  const info: ProcessInfo = { pane_id: "p", shell_pid: 40000, foreground_processes: [{ pid: 41001, name: agent, argv: [agent] }] };
  const read = {
    get: mock(async (_id: string) => ({ ...pane })),
    processes: mock(async (_id: string) => info),
    select: mock(async () => pane),
  };
  return { pane, source, session, info, read, accept, resolve: () => readDeliveryPane(source, "p", read) };
}

it("one fresh native report leaves all 79 unrelated occupants alone", async () => {
  for (const kind of ["agy", "claude", "codex"]) {
    const x = example(kind);
    if (kind === "claude") {
      x.pane.agent_session = { agent: "claude", source: "ovis", kind: "id", value: "one", selection: "one" };
      x.accept();
    }
    if (kind === "agy") x.info.foreground_processes![0] = { pid: 41001, name: "antigravity", argv: ["/opt/bin/antigravity"] };
    x.pane.revision++;
    expect((await x.resolve())?.revision).toBe(2);
    expect(x.read.get.mock.calls.map(([id]) => id)).toEqual(["p"]);
    expect(x.read.processes.mock.calls.map(([id]) => id)).toEqual(["p"]);
    expect(x.source.roster.all()).toHaveLength(80);
    expect(x.source.roster.pane("p")?.revision).toBe(1);
  }
});

it("delegates ambiguous, new, busy and changed visits to the complete status path", async () => {
  type Fixture = ReturnType<typeof example>;
  const cases: ((x: Fixture) => void)[] = [
    x => { x.source.guarded = () => true; }, x => { x.source.stopped = true; },
    x => { x.source.remoteHc = true; }, x => { x.pane.terminal_id = "replacement"; },
    x => { x.pane.agent_status = "blocked"; }, x => { x.pane.agent_status = "working"; },
    x => { x.pane.agent = "claude"; }, x => { x.pane.pane_id = "other"; },
    x => { x.pane.agent_session = { agent: "agy", kind: "id", source: "other", value: "replacement" }; },
    x => { x.info.pane_id = "other"; }, x => { x.info.other_machine = true; },
    x => { x.info.foreground_processes = []; }, x => { x.info.shell_pid = 41001; },
    x => { x.info.foreground_processes!.push({ pid: 41002, name: "shell" }); },
    x => { x.info.foreground_processes![0] = { pid: 41001, name: "bash", argv: ["bash"] }; },
    x => { x.read.processes.mockImplementation(async () => { x.session.socket = "new"; return x.info; }); },
    x => { x.read.processes.mockImplementation(async () => { x.source.roster.close("p"); return x.info; }); },
    x => { x.read.processes.mockImplementation(async () => { x.accept(); return x.info; }); },
    x => { x.read.processes.mockImplementation(async () => { x.source.roster.event("p", "agy", Date.now()); return x.info; }); },
  ];
  for (const change of cases) {
    const x = example();
    change(x);
    expect(await x.resolve()).toBeUndefined();
  }
  expect(await example("claude").resolve()).toBeUndefined();
  expect(await example("pi").resolve()).toBeUndefined();
});

it("uses the fresh row in the submit lane and keeps the full lookup on ambiguity or a failed optional read", async () => {
  const x = example();
  spyOn(herdr, "agentGet").mockRejectedValue(new herdr.HerdrError("connect_failed", "synthetic agent"));
  spyOn(herdr, "paneProcessInfo").mockResolvedValue(x.info);
  spyOn(agyStore, "agyVisit").mockReturnValue("v");
  spyOn(selection, "agySelection").mockResolvedValue("v");
  spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
  for (const mode of ["native", "ambiguous", "error"]) {
    const all = mock(() => x.pane);
    const submitText = mock(async () => {});
    const { delivery, owner } = attachedQueue(all, () => {}, {
      submitText, deliveryPane: async () => {
        if (mode === "error") throw new Error("no single-pane result");
        return mode === "native" ? x.resolve() : undefined;
      },
    });
    try {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "example", payload: "example" });
      expect(submitText).toHaveBeenCalledTimes(1);
      expect(all).toHaveBeenCalledTimes(mode === "native" ? 0 : 1);
    } finally { delivery.stopPending(); }
  }
});
