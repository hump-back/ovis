import { expect, test } from "bun:test";
import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { checksPromptCards, HERDR, HERDR_CORE, readsPromptCards, supportsJobs } from "./capabilities.ts";

const methods = ["terminal.run", "terminal.get", "terminal.read", "terminal.kill"];

for (const [runtime, core] of [[HERDR, false], [HERDR_CORE, true]] as const) {
  test(`${runtime.runtime} honors common prompt safety and declares its own history and job support`, () => {
    for (const agent of ["claude", "codex", "pi"]) expect(checksPromptCards(runtime, agent)).toBe(true);
    expect(checksPromptCards(runtime, null)).toBe(false);
    expect(checksPromptCards(runtime, "opencode")).toBe(core);
    for (const status of ["unknown", "blocked", "working", "unexpected", undefined]) expect(isAgentAtRest(status)).toBe(false);
    expect(runtime.attach).toBe(core ? "hc" : "pty-cli");
    expect(runtime.focus).toBe(!core);
    expect(runtime.seen).toBe(core ? "label" : null);
    expect(supportsJobs(runtime, methods)).toBe(core);
    for (const missing of methods) expect(supportsJobs(runtime, methods.filter(method => method !== missing))).toBe(false);
    expect(supportsJobs({ ...runtime, runtime: "renamed" }, methods)).toBe(core);
  });
}

test("a pane at rest is read for a card only where its rest may be a question still to be looked at", () => {
  const reads = (runtime: typeof HERDR, agent: string, agent_status: string, rested: boolean) => readsPromptCards(runtime, { agent, agent_status }, rested);
  for (const rest of ["idle", "done"]) {
    for (const agent of ["pi", "claude"]) {
      expect(reads(HERDR, agent, rest, true)).toBe(true);
      expect(reads(HERDR, agent, rest, false)).toBe(false);
    }
    for (const [runtime, agent] of [[HERDR, "codex"], [HERDR_CORE, "claude"], [HERDR_CORE, "pi"]] as const) expect(reads(runtime, agent, rest, true)).toBe(false);
  }
  expect(reads(HERDR, "pi", "working", false)).toBe(true);
  expect(reads(HERDR, "pi", "blocked", true)).toBe(false);
});
