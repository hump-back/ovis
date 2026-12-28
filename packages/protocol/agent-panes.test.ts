import { describe, expect, it } from "bun:test";

import { AgentPanes } from "./agent-panes.ts";

const shell = { agent: null, agent_status: "unknown" as const, terminal_id: "term_1" };

describe("the panes an agent runs or ran in", () => {
  it("knows an agent by its name or by a status, and remembers it once it quit", () => {
    const panes = new AgentPanes();
    panes.see("named", { ...shell, agent: "claude" });
    panes.see("named", shell);
    panes.see("working", { ...shell, agent_status: "working" });
    panes.see("shell", shell);
    panes.heard("shell", "unknown");
    panes.heard("early", "working");
    panes.see("early", shell);
    expect(["named", "working", "shell", "early", "never listed"].map((key) => panes.had(key))).toEqual([true, true, false, true, false]);
  });

  it("follows a move, and starts over when the ID names another terminal", () => {
    const panes = new AgentPanes();
    panes.see("a", { ...shell, agent: "codex" });
    panes.moved("a", "b");
    expect([panes.had("a"), panes.had("b")]).toEqual([false, true]);
    panes.see("b", { ...shell, terminal_id: "term_2" });
    expect(panes.had("b")).toBe(false);
  });

  it("knows the agent of a new terminal under the ID of a shell that closed, told by its status before any roster", () => {
    const panes = new AgentPanes();
    panes.see("a", shell);
    panes.heard("a", "working");
    panes.see("a", { ...shell, terminal_id: "term_2" });
    expect(panes.had("a")).toBe(true);
    panes.see("a", { ...shell, terminal_id: "term_3" });
    expect(panes.had("a")).toBe(false);
  });
});
