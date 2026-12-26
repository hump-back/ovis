import { expect, it } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { findBrowserChecks, importedFiles } from "./browser-checks.ts";

it("selects live account browser checks for a moved host route, and recognizes packaged hc sources", () => {
  const account = findBrowserChecks(["apps/host/account/routes.ts"], { limit: 0 });
  expect(account.surfaces).toContain("account");
  expect(account.matches.some((match) => match.reasons.some((reason) => reason.startsWith("surface account")))).toBe(true);
  expect(account.matches.filter((match) => match.kind === "demo")).toEqual([]);
  expect(findBrowserChecks(["packages/hc/snapshot.ts"]).surfaces).toContain("machines");
});

it("selects the account browser checks for a change in the account client's package", () => {
  const account = findBrowserChecks(["packages/account/store.ts"], { limit: 0 });
  expect(account.surfaces).toContain("account");
  expect(account.matches.some((match) => match.reasons.some((reason) => reason.startsWith("surface account")))).toBe(true);
});

it("indexes source tokens under the host, compatibility and hc roots", async () => {
  await withTempDir("browser-host-index-", async (root) => {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/ci-browser.sh"), "run_script scripts/check-fixture.ts\n");
    writeFileSync(join(root, "scripts/check-fixture.ts"), 'const route = "/api/fixture-token";');
    for (const dir of ["apps/host/account", "server", "packages/hc"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, "fixture.ts"), 'export const route = "/api/fixture-token";');
    }
    for (const dir of ["apps/host/account", "server", "packages/hc"]) {
      expect(findBrowserChecks([`${dir}/fixture.ts`], { root }).matches[0]?.reasons).toContain("tokens /api/fixture-token");
    }
  });
});

it("follows a client file no surface names up to the features that load it, and a data file to the scripts that name it", () => withTempDir("browser-importers-", (root) => {
  const write = (files: Record<string, string>): void => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), text);
    }
  };
  write({
    "scripts/ci-browser.sh": ["sidebar-one", "chat-one", "diff-one", "terminal-one", "files-one"].map((name) => `run_script scripts/${name}-regression.ts\n`).join(""),
    "scripts/sidebar-one-regression.ts": "", "scripts/chat-one-regression.ts": "", "scripts/terminal-one-regression.ts": "", "scripts/files-one-regression.ts": "", "scripts/diff-one-regression.ts": 'const page = "../docs/sample.txt"; const started = join(repo, "scripts", "tools", "start.ts"); writeFileSync(join(dir, "docs", "written.md"), ""); say("open docs/said.md"); const cases = join(import.meta.dir, "diff-cases");',
    // a unit test there is not one of the cases, and what it loads is not the script's
    "scripts/diff-cases/one.ts": "", "scripts/diff-cases/one.test.ts": 'import { label } from "../../apps/web/src/lib/label.ts"; export const tested = label;',
    // clock.ts is loaded by a sidebar file, through label.ts by a chat file, by its package's name by a file of the
    // terminal and by the files' worker, which its URL names; the diff loads its types alone
    "packages/protocol/clock.ts": "export const now = 1; export type Clock = number;",
    "apps/web/src/components/Terminal.tsx": 'import { now } from "@ovis/protocol/clock"; export const terminal = now;',
    "apps/web/src/lib/parse.worker.ts": 'import { now } from "../../../../packages/protocol/clock.ts"; export const parsed = now;',
    "apps/web/src/components/FilesDialog.tsx": 'export const worker = () => new Worker(new URL("../lib/parse.worker.ts", import.meta.url), { type: "module" });',
    "apps/web/src/lib/label.ts": 'import { now } from "../../../../packages/protocol/clock.ts"; export const label = now;',
    "apps/web/src/components/SidebarRow.tsx": 'import { now } from "../../../../packages/protocol/clock.ts"; export const row = now;',
    "apps/web/src/components/ChatRow.tsx": 'import { label } from "../lib/label.ts"; export const chat = label;',
    "apps/web/src/components/DiffRow.tsx": 'import type { Clock } from "../../../../packages/protocol/clock.ts"; export const diff: Clock = 1;',
    // a server file's importers say nothing of what it can break
    "apps/host/clock.ts": "export const tick = 1;", "apps/host/git.ts": 'import { tick } from "./clock.ts"; export const git = tick;',
  });
  const picked = (path: string): string[] => findBrowserChecks([path], { root, limit: 0 }).matches.map((match) => match.script).sort();
  expect(picked("packages/protocol/clock.ts")).toEqual(["chat", "files", "sidebar", "terminal"].map((name) => `scripts/${name}-one-regression.ts`));
  expect(picked("apps/web/src/lib/label.ts")).toEqual(["scripts/chat-one-regression.ts"]);
  expect(picked("apps/web/src/components/SidebarRow.tsx")).toEqual(["scripts/sidebar-one-regression.ts"]);
  expect(picked("apps/host/clock.ts")).toEqual([]);
  // two files it names, one of a folder it reads whole, and one that is no longer there
  for (const read of ["docs/sample.txt", "scripts/tools/start.ts", "scripts/diff-cases/one.ts", "scripts/diff-cases/gone.ts"]) expect(picked(read), read).toEqual(["scripts/diff-one-regression.ts"]);
  for (const other of ["other/sample.txt", "docs/written.md", "docs/said.md", "docs/diff-cases/one.ts"]) expect(picked(other), other).toEqual([]);
}));

it("follows each import of the app that Bun resolves to a file of this repository", () => {
  const repo = join(import.meta.dir, "..");
  const seen = new Set<string>();
  const next = ["apps/web/src/main.tsx", "apps/web/src/pwa.ts", "apps/web/src/theme-bootstrap.ts"];
  const missed: string[] = [];
  while (next.length > 0) {
    const file = next.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) continue;
    const text = readFileSync(join(repo, file), "utf8");
    const followed = importedFiles(repo, file, text);
    for (const { path } of new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" }).scanImports(text)) {
      const target = relative(repo, realpathSync(Bun.resolveSync(path.replace(/[?#].*$/, ""), join(repo, dirname(file)))));
      if (target.startsWith("..") || target.includes("node_modules/")) continue;
      if (!followed.includes(target)) missed.push(`${file} loads ${path}`);
      next.push(target);
    }
  }
  // what a change to a file of the app selects is found by who loads it: an import that is not followed hides those
  expect(missed, "teach importedFiles this way to name a file").toEqual([]);
  expect(seen.size).toBeGreaterThan(500);
});
