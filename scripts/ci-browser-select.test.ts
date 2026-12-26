import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { BROWSER_SURFACES, importedFiles } from "./browser-checks.ts";
import { buildNeed, demoOnlyScripts, type FileImports, partScripts, selectBrowserScripts, serialBrowserScripts } from "./ci-browser-parallel.ts";
import { otherScripts, partsFor, scriptChooser } from "./ci-browser-select.ts";
import { CI_BROWSER_SHARDS } from "./release-ci-reuse.ts";
import { root, runScript } from "./shell-workflow-rules.ts";
import { evaluateValue } from "./workflow-expression.ts";

const all = otherScripts();
const relatedScripts = scriptChooser();
const timings = JSON.parse(readFileSync(join(root, "scripts/ci-browser-timings.json"), "utf8")) as Record<string, number>;
/** The scripts chosen for files of this repository: a test whose file has moved says so instead of testing its name. */
const chosen = (...paths: string[]): string[] => {
  for (const path of paths) expect(existsSync(join(root, path)), `${path} has moved: name it where it is now`).toBe(true);
  const result = relatedScripts(paths);
  if ("every" in result) throw new Error(`${result.every} takes every script`);
  return result.scripts;
};
const ofSurface = (id: string): string[] => all.filter((script) => BROWSER_SURFACES.find((surface) => surface.id === id)!.scripts.test(script));

describe("the browser scripts a pull request's change relates to", () => {
  it.each([
    "bun.lock", "package.json", "tsconfig.json", "apps/web/package.json", "apps/web/vite.config.ts", "apps/web/index.html", "apps/web/site/demo/transport.ts",
    "crates/pty-sidecar/src/main.rs", ".github/workflows/ci.yml", ".github/actions/setup-ci/action.yml",
    "scripts/ci-browser.sh", "scripts/ci-browser-timings.json", "scripts/ci-browser-reach.sh", "scripts/ci-browser-select.ts", "scripts/browser-checks.ts",
    "scripts/check.ts", "scripts/ci-browser-parallel.ts", "scripts/still-page.ts", "scripts/compressed-assets.ts", "scripts/ci-chromium.sh",
    "packages/ghostty-wasm/ghostty-vt.wasm", "apps/web/src/fonts/JetBrainsMono-Regular.woff2",
  ])("are all of them for %s", (path) => {
    expect(existsSync(join(root, path)), "it has moved: name it where it is now").toBe(true);
    expect(relatedScripts(["docs/guide.md", path])).toEqual({ every: path });
  });

  it("are all of them for a folder nobody has placed and a name git quotes", () => {
    for (const path of ["plugins/new/index.ts", "\"docs/\\303\\251.md\""]) expect(relatedScripts([path])).toEqual({ every: path });
  });

  it("are none for what no browser script runs: tests and what they alone load, the docs, the phone app, what the SDK has for programs alone, another workflow, recordings, a client file that is gone", () => {
    expect(chosen(
      "apps/web/src/lib/api.test.ts", "apps/web/src/lib/appWindow.fixture.ts", "docs/development.md", "README.md", "apps/mobile/web/shell.js", "packages/sdk/local.ts",
      ".github/workflows/beta.yml", "packages/crypto/fixtures/acvp-ml-kem-768.json", "packages/crypto/tsconfig.web.json", "apps/host/server-test-helpers.ts",
    )).toEqual([]);
    expect(relatedScripts(["changelog.d/fix.md", "apps/web/src/components/NoLongerThere.tsx"])).toEqual({ scripts: [] });
  });

  it("are a feature's own for one of its files, and most of the others are left to the merge queue", () => {
    const sidebar = chosen("apps/web/src/components/Sidebar.tsx");
    expect(sidebar).toEqual(expect.arrayContaining(ofSurface("sidebar")));
    expect(sidebar.length).toBeLessThan(all.length / 2);
  });

  it("are those of every feature that uses a file whose own name says none", () => {
    // the HTTP client, which nearly every part of the app loads: the app's own, and the SDK's by its package's name
    for (const path of ["apps/web/src/lib/api.ts", "packages/sdk/host-http.ts"]) {
      const api = chosen(path);
      for (const id of ["chat", "files", "settings", "sidebar", "terminal"]) expect(api, `${path}: ${id}`).toEqual(expect.arrayContaining(ofSurface(id)));
    }
  });

  it("are the changed script itself and what reads a changed file by its name, never a UI suite", () => {
    const script = all.at(-1)!;
    expect(chosen(script)).toContain(script);
    expect(chosen("docs/themes.md")).toEqual(["scripts/theme-file-demo-regression.ts"]);
    expect(chosen("apps/host/fixtures/claude-question-words-2.1.311-40.txt")).toEqual(["scripts/chat-fallback-browser-qa.ts"]);
    // a program it starts, which it does not import, and a case of a folder it reads whole
    expect(chosen("scripts/fixtures/queue-pi.ts")).toContain("scripts/ui-access-regression.ts");
    expect(chosen("scripts/skill-menu-cases/claude-rows.ts")).toEqual(expect.arrayContaining(all.filter((script) => script.startsWith("scripts/agent-skill-menu-part"))));
    expect(chosen("scripts/ui-regression.ts", "apps/web/src/App.tsx")).not.toContain("scripts/ui-regression.ts");
    expect(serialBrowserScripts().filter((entry) => !all.includes(entry))).toEqual(["scripts/ui-regression.ts", "scripts/ui-queue-regression.ts", "scripts/ui-uploads-regression.ts"]);
  });

  it("are every script that starts a server for what the server runs and no feature claims, and never one that checks the static demo alone", () => {
    const demoOnly = demoOnlyScripts(all);
    const live = all.filter((script) => !demoOnly.includes(script));
    // its entry, its core, a thread it starts by a path it works out, an alert no such script sees, and a file of scripts/ that it loads
    for (const path of ["apps/host/index.ts", "apps/host/core/server-core.ts", "apps/host/file-worker.ts", "apps/host/services/notify/push-phone.ts", "scripts/server-install.ts"]) expect(chosen(path), path).toEqual(live);
    const account = chosen("apps/host/account/routes.ts");
    expect(account).toEqual(expect.arrayContaining(ofSurface("account").filter((script) => live.includes(script))));
    expect(account.length).toBeLessThan(live.length / 2);
    expect(account.filter((script) => demoOnly.includes(script))).toEqual([]);
    // beside a client file, which has demo scripts of its own
    const client = chosen("apps/web/src/components/Sidebar.tsx");
    expect(chosen("apps/host/account/routes.ts", "apps/web/src/components/Sidebar.tsx").sort()).toEqual([...new Set([...account, ...client])].sort());
  });

  it("are at least one for every file that the client, the demo, the server or a browser script loads, notes apart", () => {
    const loaded = new Set(["apps/web/src/main.tsx", "apps/web/src/pwa.ts", "apps/web/site/demo/transport.ts", "apps/host/index.ts", "apps/host/file-worker.ts", ...all]);
    // a set takes in what is added while it is walked
    for (const file of loaded) for (const next of importedFiles(root, file, readFileSync(join(root, file), "utf8"))) loaded.add(next);
    const none = [...loaded].filter((file) => {
      const choice = relatedScripts([file]);
      return "scripts" in choice && choice.scripts.length === 0;
    });
    // a unit test would be among them
    expect(none.filter((file) => !file.endsWith(".md")), "a change to it would run no browser script on its pull request").toEqual([]);
    expect(loaded.size).toBeGreaterThan(1000);
  }, 60_000);
});

describe("the parts they run in", () => {
  it("each take about the time a part of the whole set takes", () => {
    const seconds = Object.fromEntries(Array.from({ length: 90 }, (_, index) => [`scripts/${index}.ts`, 10]));
    const names = Object.keys(seconds);
    expect(partsFor([], names, seconds)).toEqual([]);
    expect(partsFor(names.slice(0, 1), names, seconds)).toEqual([1]);
    expect(partsFor(names.slice(0, 10), names, seconds)).toEqual([1]);
    expect(partsFor(names.slice(0, 11), names, seconds)).toEqual([1, 2]);
    expect(partsFor(names, names, seconds)).toHaveLength(CI_BROWSER_SHARDS);
    // no more parts than scripts, so that none is empty
    expect(partsFor(["a", "b"], ["a", "b", "c"], { a: 500, b: 500, c: 1 })).toEqual([1, 2]);
  });

  it("leave no part of the lane without a script, and no script without a part", () => {
    const imports = new Map<string, FileImports>();
    const needs = new Map(all.map((script) => [script, buildNeed(script, undefined, imports)]));
    for (const step of [1, 2, 3, 7, 40, 200]) {
      const scripts = all.filter((_, index) => index % step === 0);
      const parts = partsFor(scripts, all, timings);
      const dealt = parts.map((part) => partScripts(scripts, timings, `${part}/${parts.length}`, (script) => needs.get(script)!));
      expect(dealt.filter((part) => part.length === 0), `${scripts.length} scripts in ${parts.length} parts`).toEqual([]);
      expect(dealt.flat().sort()).toEqual([...scripts].sort());
    }
  });
});

describe("ci.yml's use of them", () => {
  type Step = { id?: string; name?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: boolean };
  type Job = { if?: string; outputs?: Record<string, string>; strategy?: { matrix?: { shard?: unknown } }; steps?: Step[] };
  const ci = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> };
  const steps = ci.jobs["changes"]!.steps!;
  const queue = steps.find(({ id }) => id === "queue")!;
  const step = steps.find(({ id }) => id === "related")!;
  const job = ci.jobs["browser-other"]!;
  const lane = job.steps!.find(({ name }) => name === "Browser regression (parallel)")!;
  const run = (outputs: Record<string, string>) => {
    const contexts = { needs: { changes: { outputs: { code: "true", browser: "true", ...outputs } } } };
    return { runs: evaluateValue(job.if, contexts, true), parts: evaluateValue(job.strategy!.matrix!.shard, contexts), scripts: (evaluateValue(lane.env!["BROWSER_SCRIPTS"], contexts) as string | null) ?? "" };
  };

  it("runs every script in every part where Detect changes named none, and a pull request's own in its parts", () => {
    for (const nothing of [{}, { browser_scripts: "", browser_parts: "" }]) {
      const whole = run(nothing);
      expect(whole).toEqual({ runs: true, parts: Array.from({ length: CI_BROWSER_SHARDS }, (_, index) => index + 1), scripts: "" });
      expect(selectBrowserScripts(serialBrowserScripts(), whole.scripts, lane.env!["BROWSER_EXCLUDE"])).toEqual(all);
    }
    expect(run({ browser_scripts: "scripts/a.ts,scripts/b.ts", browser_parts: "[1,2]" })).toEqual({ runs: true, parts: [1, 2], scripts: "scripts/a.ts,scripts/b.ts" });
    expect(run({ browser_scripts: "", browser_parts: "[]" }).runs).toBe(false);
    expect(ci.jobs["changes"]!.outputs).toMatchObject({ browser_scripts: "${{ steps.related.outputs.scripts }}", browser_parts: "${{ steps.related.outputs.parts }}" });
  });

  it("runs the integration tests unless Detect changes left them to the merge queue", () => {
    const { if: condition } = ci.jobs["integration"]!;
    const runs = (outputs: Record<string, string>) => evaluateValue(condition, { needs: { changes: { outputs } } }, true);
    for (const outputs of [{ code: "true" }, { code: "true", integration: "" }]) expect(runs(outputs)).toBe(true);
    for (const outputs of [{ code: "true", integration: "false" }, { code: "false" }, {}]) expect(runs(outputs)).toBe(false);
    expect(ci.jobs["changes"]!.outputs!["integration"]).toBe("${{ steps.filter.outputs.integration || steps.queue.outputs.integration }}");
  });

  it("leaves tests out only in CI's own run of a pull request that the merge queue has not let go", () => withTempDir("ci-related-", async (dir) => {
    const git = (...args: string[]): void => {
      const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir } });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    const commit = (path: string): void => {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), "");
      git("add", path);
      git("commit", "-q", "-m", path);
    };
    git("init", "-q", "-b", "main");
    commit("base.ts");
    git("switch", "-q", "-c", "topic");
    commit("apps/one.ts");
    commit("apps/two.ts");
    git("switch", "-q", "main");
    commit("another-pull-request.ts");
    git("merge", "-q", "--no-ff", "-m", "the run's merge commit", "topic");
    // a gh that counts the times the queue let a pull request go, #12 alone once, and a bun that prints the paths it was given
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/gh"), `#!/bin/sh
[ -z "$GH_DOWN" ] || exit 1
case "$*" in
  *"owner=o "*"name=r "*"number=1 "*REMOVED_FROM_MERGE_QUEUE_EVENT*) echo 0;;
  *"owner=o "*"name=r "*"number=12 "*REMOVED_FROM_MERGE_QUEUE_EVENT*) echo 1;;
esac
`, { mode: 0o755 });
    writeFileSync(join(dir, "bin/bun"), '#!/bin/sh\necho "$1 $(tr \'\\n\' \' \')"\n', { mode: 0o755 });
    const output = join(dir, "output");
    const own = { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, GITHUB_OUTPUT: output, GITHUB_EVENT_NAME: "pull_request", GITHUB_WORKFLOW: "CI", BROWSER: "true", NUMBER: "1", REPOSITORY: "o/r" };
    // what each of the two steps says, the second given what the first said
    const said = async (env: Record<string, string>): Promise<[number, string, string]> => {
      writeFileSync(output, "");
      const { code } = await runScript(queue.run!, dir, { ...own, ...env });
      const first = readFileSync(output, "utf8");
      writeFileSync(output, "");
      await runScript(step.run!, dir, { ...own, ...env, INTEGRATION: /^integration=(.*)$/m.exec(first)?.[1] ?? "" });
      return [code, first, readFileSync(output, "utf8")];
    };
    const LEFT = "integration=false\n";
    expect(await said({})).toEqual([0, LEFT, "scripts/ci-browser-select.ts apps/one.ts apps/two.ts \n"]);
    // a change that cannot reach the browser jobs
    expect(await said({ BROWSER: "false" })).toEqual([0, LEFT, ""]);
    // the merge queue, main, a run by hand, a Release's call of this workflow
    for (const other of [{ GITHUB_EVENT_NAME: "merge_group" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }, { GITHUB_WORKFLOW: "Release" }]) expect(await said(other)).toEqual([0, "", ""]);
    // let go by the queue before, and an answer that says neither
    for (const number of ["12", "13"]) expect(await said({ NUMBER: number })).toEqual([0, "", ""]);
    // a failure leaves nothing out, and does not fail the job
    expect([queue["continue-on-error"], step["continue-on-error"]]).toEqual([true, true]);
    expect(step.env!["INTEGRATION"]).toBe("${{ steps.queue.outputs.integration }}");
    expect(await said({ GH_DOWN: "1" })).toEqual([1, "", ""]);
    git("commit", "-q", "--allow-empty", "-m", "no merge commit");
    expect(await said({})).toEqual([0, LEFT, ""]);
  }));
});
