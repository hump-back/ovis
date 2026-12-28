import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { paneCommands } from "../panes/command-catalog.ts";
import { qwenCommandEnvironment } from "./qwen.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(): { home: string; cwd: string; env: Readonly<Record<string, string>> } {
  const home = mkdtempSync(join(tmpdir(), "qwen-commands-"));
  roots.push(home);
  const cwd = join(home, "project");
  mkdirSync(cwd);
  return { home, cwd, env: { QWEN_CODE_SYSTEM_SETTINGS_PATH: join(home, "system.json") } };
}

test("lists Qwen's direct command forms without offering terminal pickers as Chat dialogs", () => {
  const { home, cwd, env } = fixture();
  const commands = paneCommands("qwen", cwd, home, {}, "0.32.0", env);
  expect(commands.map(({ name }) => name)).toEqual(["compress", "effort", "model", "rename"]);
  expect(commands.find(({ name }) => name === "model")).toMatchObject({
    forms: [{ match: "other", interaction: "none" }], source: "builtin", provenance: { transport: "static", verified: true },
  });
  expect(commands.find(({ name }) => name === "effort")?.forms).toEqual([{ match: "other", interaction: "none" }]);
  expect(commands.find(({ name }) => name === "rename")?.forms).toContainEqual({ match: "bare", interaction: "none" });
  expect(paneCommands("qwen", cwd, home, {}, "0.33.0", env).every(({ provenance }) => !provenance?.verified)).toBe(true);
});

test("honors Qwen's process, profile, workspace, and system command exclusions", () => {
  const { home, cwd, env } = fixture();
  const profile = join(home, "profile");
  mkdirSync(profile);
  mkdirSync(join(cwd, ".qwen"));
  writeFileSync(join(profile, "settings.json"), JSON.stringify({ slashCommands: { disabled: [" Model "] } }));
  writeFileSync(join(cwd, ".qwen", "settings.json"), JSON.stringify({ slashCommands: { disabled: ["effort"] } }));
  writeFileSync(join(home, "system.json"), JSON.stringify({ slashCommands: { disabled: ["compress"] } }));
  const process = { environ: ["QWEN_HOME=~/profile", "QWEN_DISABLED_SLASH_COMMANDS= , ReNaMe "] };
  expect(paneCommands("qwen", cwd, home, process, null, env)).toEqual([]);
  expect(paneCommands("qwen", cwd, home, {}, null, env).map(({ name }) => name)).toEqual(["model", "rename"]);
});


test("merges only explicit Qwen launch exclusions and stops at the end of options", () => {
  const { home, cwd, env } = fixture();
  const environ = qwenCommandEnvironment(["QWEN_DISABLED_SLASH_COMMANDS=NAMELESS", "SECRET=hidden"], [
    "qwen", "--disabled-slash-commands", "model, efFort", "compress", "unsafe-value",
    "--model", "rename", "--disabled-slash-commands=MODEL", "--", "--disabled-slash-commands=rename",
  ]);
  expect(environ).toEqual(["QWEN_DISABLED_SLASH_COMMANDS=NAMELESS,model,effort,compress"]);
  expect(paneCommands("qwen", cwd, home, { environ }, null, env).map(({ name }) => name)).toEqual(["rename"]);
});
