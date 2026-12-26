import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_STRICT_RERUNS, failedTests, passed, retryAlone } from "./queue-flakes.ts";
import { parseStat } from "./test-leftovers.ts";

const CI_TESTS = join(import.meta.dir, "ci-tests.ts");

/**
 * scripts/ci-tests.ts's unit run, for real, over test files of a scratch checkout: `flaky` fails its first run and passes
 * after, `broken` always fails, `fine` always passes. The PTY host it checks for first is a stand-in that answers that
 * check; none of these files starts a terminal.
 */
/** The planted children a file recorded (`<pid> <start time>` lines), each with its start time. */
const plantedChildren = (planted: string): { pid: number; started: string }[] => existsSync(planted)
  ? readFileSync(planted, "utf8").split("\n").slice(0, -1).map((line) => ({ pid: Number(line.split(" ")[0]), started: line.split(" ")[1] ?? "" }))
  : [];

const stillRunning = (pid: number, started: string): boolean => {
  let stat: string | null = null;
  try { stat = readFileSync(`/proc/${pid}/stat`, "utf8"); } catch { return false; }
  const proc = parseStat(pid, stat);
  return proc !== null && proc.started === started && proc.state !== "Z" && proc.state !== "X";
};

/** The planted children still running once the runner has ended, each waited for within 5 s, as it may still be exiting. */
async function plantedSurvivors(planted: string): Promise<number[]> {
  const deadline = Date.now() + 5_000;
  let alive = plantedChildren(planted).filter(({ pid, started }) => stillRunning(pid, started));
  while (alive.length > 0 && Date.now() < deadline) {
    await Bun.sleep(25);
    alive = alive.filter(({ pid, started }) => stillRunning(pid, started));
  }
  return alive.map(({ pid }) => pid);
}

async function unitRun(event: string, names: readonly ("flaky" | "broken" | "fine" | "leaky")[], workers = "2") {
  const dir = mkdtempSync(join(tmpdir(), "queue-flakes-test-"));
  const mark = join(dir, "flaky-ran");
  // where the planted child writes its pid and start time, the harness's own record of it: its cleanup does not hang on
  // the runner's output reaching it
  const planted = join(dir, "planted");
  const bodies = {
    flaky: `import { describe, expect, test } from "bun:test";\nimport { existsSync, writeFileSync } from "node:fs";\ndescribe("grp", () => {\n  test("races", () => {\n    const first = !existsSync(${JSON.stringify(mark)});\n    if (first) writeFileSync(${JSON.stringify(mark)}, "");\n    expect(first).toBe(false);\n  });\n});\n`,
    broken: `import { expect, test } from "bun:test";\ntest("always fails", () => { expect(1).toBe(2); });\n`,
    fine: `import { expect, test } from "bun:test";\ntest("passes", () => { expect(1).toBe(1); });\n`,
    leaky: `import { appendFileSync, readFileSync } from "node:fs";\nimport { expect, test } from "bun:test";\ntest("leaves a detached child", () => {\n  const child = Bun.spawn(["sleep", "300"], { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });\n  child.unref();\n  const stat = readFileSync(\`/proc/\${child.pid}/stat\`, "utf8");\n  appendFileSync(${JSON.stringify(planted)}, \`\${child.pid} \${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}\\n\`);\n  console.log(\`LEAKED \${child.pid}\`);\n  expect(child.pid).toBeGreaterThan(0);\n});\n`,
  };
  mkdirSync(join(dir, "scripts"));
  for (const name of names) writeFileSync(join(dir, "scripts", `${name}.test.ts`), bodies[name]);
  const host = join(dir, "pty-host");
  writeFileSync(host, '#!/bin/sh\nif [ "$#" -eq 0 ]; then echo "pty-sidecar: usage: stand-in" >&2; exit 2; fi\nexit 0\n', { mode: 0o755 });
  const summary = join(dir, "summary.md");
  try {
    const child = Bun.spawn([process.execPath, CI_TESTS, "unit"], {
      cwd: dir,
      env: {
        PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: dir,
        OVIS_PTY_SIDECAR_BIN: host, UNIT_TEST_WORKERS: workers, CHECK_DIR: join(dir, ".ci"),
        GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: event, GITHUB_STEP_SUMMARY: summary,
      },
      stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 60_000,
    });
    const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return {
      code, text: text + err, survivors: await plantedSurvivors(planted),
      summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
    };
  } finally {
    // a planted child the runner missed is this harness's to end, after it was counted: by its pid, only while its start
    // time is the one recorded
    for (const { pid, started } of plantedChildren(planted)) if (stillRunning(pid, started)) try { process.kill(pid, "SIGKILL"); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("a unit test file that passes only when run again", () => {
  it("does not fail a merge queue run", async () => {
    const run = await unitRun("merge_group", ["flaky", "fine"]);
    expect(run.code).toBe(0);
    expect(run.text).toContain("--- scripts/flaky.test.ts (run again alone,");
    expect(run.text).toContain("FLAKY scripts/flaky.test.ts: failed, then passed when run again alone (failed first: grp > races)");
    expect(run.summary).toContain("### Runner resources (unit)");
  }, 70_000);

  it("does not fail a merge queue run with one worker either", async () => {
    const run = await unitRun("merge_group", ["flaky", "fine"], "1");
    expect(run.code).toBe(0);
  }, 70_000);

  it("still fails a merge queue run when another file fails again when run alone", async () => {
    const run = await unitRun("merge_group", ["flaky", "broken"]);
    expect(run.code).toBe(1);
    expect(run.text).toContain("FAILED AGAIN scripts/broken.test.ts");
    expect(run.text).toMatch(/^FAILED scripts\/broken\.test\.ts$/m);
    expect(run.text).not.toMatch(/^FAILED scripts\/flaky\.test\.ts$/m);
  }, 70_000);

  it("still fails a pull request's run over it", async () => {
    const run = await unitRun("pull_request", ["flaky", "fine"]);
    expect(run.code).toBe(1);
    expect(run.text).toMatch(/^FAILED scripts\/flaky\.test\.ts$/m);
    expect(run.text).toContain("FLAKY scripts/flaky.test.ts: failed, then passed when run again alone (failed first: grp > races); the job still fails");
  }, 70_000);
});

describe.skipIf(process.platform !== "linux")("a unit test file that leaves a process running", () => {
  const leaked = (text: string): number[] => [...text.matchAll(/^LEAKED (\d+)$/gm)].map((match) => Number(match[1]));
  it("fails the run naming the detached child's pid and command, and ends it", async () => {
    const run = await unitRun("pull_request", ["leaky", "fine"]);
    const pids = leaked(run.text);
    expect(run.code).toBe(1);
    // a strict run runs a failed file once more, alone (scripts/queue-flakes.ts): it leaks again, and both are named
    expect(pids.length).toBe(2);
    for (const pid of pids) expect(run.text).toContain(`pid ${pid}: sleep 300`);
    expect(run.text).toContain("FAILED AGAIN scripts/leaky.test.ts");
    expect(run.text).toMatch(/^FAILED scripts\/leaky\.test\.ts$/m);
    expect(run.text).not.toMatch(/^FAILED scripts\/fine\.test\.ts$/m);
    expect(run.survivors).toEqual([]);
  }, 70_000);

  it("still fails a merge queue run over a file that leaves one again when run alone", async () => {
    const run = await unitRun("merge_group", ["leaky", "fine"]);
    const pids = leaked(run.text);
    expect(run.code).toBe(1);
    expect(pids.length).toBe(2);
    expect(run.text).toContain("FAILED AGAIN scripts/leaky.test.ts");
    expect(run.survivors).toEqual([]);
  }, 70_000);
});

describe("reading a file's run", () => {
  it("names each test bun reported as failed once, without its time", () => {
    expect(failedTests("(pass) a [1.00ms]\n\x1b[31m(fail)\x1b[0m grp > b [2.50ms]\n(fail) c\n(fail) grp > b [3.00ms]\n")).toEqual(["grp > b", "c"]);
  });

  it("counts a run as passed only with exit 0 and bun's counts saying no test failed", () => {
    expect(passed({ code: 0, output: " 3 pass\n 0 fail\n" })).toBe(true);
    expect(passed({ code: 0, output: "the process ended before bun printed anything" })).toBe(false);
    expect(passed({ code: 1, output: " 3 pass\n 0 fail\n" })).toBe(false);
  });
});

describe("a strict run's reruns", () => {
  const pass = async () => ({ code: 0, output: " 1 pass\n 0 fail\n" });
  it("runs up to MAX_STRICT_RERUNS failed files again, still failing each that passes; past that, none", async () => {
    const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request" };
    const failures = Array.from({ length: MAX_STRICT_RERUNS + 1 }, (_, n) => ({ file: `scripts/f${n}.test.ts`, output: "" }));
    let reruns = 0;
    const counted = async () => { reruns++; return pass(); };
    const many = await retryAlone("unit", failures, counted, env, () => {});
    expect([reruns, many.length]).toEqual([0, MAX_STRICT_RERUNS + 1]);
    const some = await retryAlone("unit", failures.slice(0, MAX_STRICT_RERUNS), counted, env, () => {});
    expect([reruns, some.length]).toEqual([MAX_STRICT_RERUNS, MAX_STRICT_RERUNS]);
  });
});

describe("a run again that cannot start", () => {
  it("counts as failed again, and the other files are still run", async () => {
    const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "merge_group" };
    const failures = [{ file: "scripts/a.test.ts", output: "" }, { file: "scripts/b.test.ts", output: "" }];
    const rerun = async (file: string) => { if (file === "scripts/a.test.ts") throw new Error("spawn failed"); return { code: 0, output: " 1 pass\n 0 fail\n" }; };
    expect(await retryAlone("unit", failures, rerun, env, () => {})).toEqual(["scripts/a.test.ts"]);
  });
});
