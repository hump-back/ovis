import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { parseWorkflow, root, runScript } from "./shell-workflow-rules.ts";
import { evaluateValue } from "./workflow-expression.ts";

const { jobs } = parseWorkflow(join(root, ".github/workflows/full-ci.yml"));

/** A step's script with a gh that writes its arguments down, one call a line, and answers `answer`, or fails. */
const step = (job: string, answer: string | null, env: Record<string, string>) => withTempDir("full-ci-", async (dir) => {
  const gh = join(dir, "gh"), output = join(dir, "output"), calls = join(dir, "calls");
  writeFileSync(gh, `#!/bin/sh\necho "$*" >> "$CALLS"\n${answer === null ? "exit 1" : `printf '%s\\n' '${answer}'`}\n`);
  chmodSync(gh, 0o755);
  writeFileSync(output, "");
  const { code } = await runScript(jobs[job]!.steps![0]!.run!, dir, {
    PATH: `${dir}:${process.env.PATH ?? ""}`, CALLS: calls, GITHUB_OUTPUT: output, REPO: "o/r", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", GITHUB_REF_NAME: "main", ...env,
  });
  return { code, output: readFileSync(output, "utf8"), calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
});

describe.skipIf(process.platform === "win32")("full-ci.yml", () => {
  it("runs all of CI unless main's commit passed it already, by hand always", async () => {
    const [now, before] = ["a".repeat(40), "b".repeat(40)];
    const moved = async (event: string, passed: string | null) => (await step("moved", passed, { GITHUB_EVENT_NAME: event, GITHUB_SHA: now })).output;
    expect(await moved("schedule", now)).toBe("");
    // another commit passed, none ever did, GitHub does not answer
    for (const passed of [before, "", null]) expect(await moved("schedule", passed)).toBe("moved=true\n");
    expect(await moved("workflow_dispatch", now)).toBe("moved=true\n");
    expect(jobs["ci"]).toMatchObject({ if: "needs.moved.outputs.moved == 'true'", uses: "./.github/workflows/ci.yml" });
  });

  it("tells the maintainer of a run that did not pass, in one issue", async () => {
    const tells = (moved: string, ci: string) => evaluateValue(jobs["report"]!.if, { needs: { moved: { result: moved }, ci: { result: ci } } }, true);
    for (const ci of ["failure", "cancelled"]) expect(tells("success", ci)).toBe(true);
    expect(tells("failure", "skipped")).toBe(true);
    for (const [moved, ci] of [["success", "success"], ["success", "skipped"], ["skipped", "skipped"]] as const) expect(tells(moved, ci)).toBe(false);
    const env = { TITLE: "Daily full CI failed", GITHUB_SHA: "a".repeat(40) };
    const first = await step("report", "", env);
    expect([first.code, first.calls.length]).toEqual([0, 2]);
    expect(first.calls[1]).toStartWith("issue create --repo o/r --title Daily full CI failed --assignee ");
    expect(first.calls[1]).toContain("https://github.com/o/r/actions/runs/7");
    expect((await step("report", "12", env)).calls[1]).toStartWith("issue comment 12 --repo o/r --body ");
  });
});
