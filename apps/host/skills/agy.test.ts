import { afterEach, expect, it } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paneCommands } from "../panes/command-catalog.ts";
import { commandSendFrom } from "../panes/command-sends.ts";
import { commandOutcome } from "../panes/outcome.ts";
import type { CommandForm, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { source } from "./agy.ts";

const temp = tempFolders("agy-skills-");
afterEach(temp.removeAll);
function put(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}
function skill(path: string, fields = ""): void {
  put(join(path, "SKILL.md"), `---\ndescription: Probe skill. More detail.\n${fields}---\nProbe body\n`);
}

it("discovers each agy root with nearest-project precedence and no undocumented global root", () => {
  const home = temp(), repo = join(home, "repo"), cwd = join(repo, "sub");
  put(join(repo, ".git"), "gitdir: fixture");
  for (const prefix of [".agents", ".agent", "_agents", "_agent"]) skill(join(repo, prefix, "skills", prefix.slice(1)));
  skill(join(repo, ".agents", "skills", "collision"));
  skill(join(cwd, ".agents", "skills", "collision"));
  skill(join(home, ".gemini", "config", "skills", "personal"));
  skill(join(home, ".gemini", "config", "skills", "collision"));
  skill(join(home, ".gemini", "config", "plugins", "sample", "skills", "plugin-skill"));
  skill(join(home, ".gemini", "antigravity-cli", "builtin", "skills", "bundled-skill"));
  skill(join(home, ".gemini", "antigravity-cli", "skills", "wrong-global"));
  skill(join(home, ".agents", "skills", "outside-repo"));
  const commands = paneCommands("agy", cwd, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name, origin }) => [name, origin])).toEqual([
    ["agent", "project"], ["agents", "project"], ["collision", "project"],
    ["personal", "user"], ["plugin-skill", "plugin"],
  ]);
  expect(commands.find(({ name }) => name === "personal")).toMatchObject({
    id: join(home, ".gemini", "config", "skills", "personal", "SKILL.md"),
    provenance: { transport: "scan", verified: false },
  });
});

it("requires descriptions, skips disabled skills, and scans only one level by default", () => {
  const home = temp(), root = join(home, ".gemini", "config", "skills");
  skill(join(root, "enabled"), "name: renamed\n");
  skill(join(root, "disabled"), "disable-slash-command: true\n");
  skill(join(root, "group", "nested"));
  put(join(root, "missing", "SKILL.md"), "---\nname: missing\n---\nBody\n");
  put(join(root, "blank", "SKILL.md"), '---\ndescription: " "\n---\n');
  const commands = paneCommands("agy", null, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name }) => name)).toEqual(["renamed"]);
});

it("loads nested include_only registrations with path resolution and excludes", () => {
  const home = temp(), repo = join(home, "repo"), cwd = join(repo, "sub");
  put(join(repo, ".git"), "gitdir: fixture");
  mkdirSync(cwd, { recursive: true });
  skill(join(repo, "shared", "category", "nested"));
  skill(join(repo, "shared", "category", "excluded"));
  skill(join(home, "extra", "home-skill"));
  skill(join(home, "absolute", "absolute-skill"));
  put(join(repo, ".agents", "skills.json"), JSON.stringify({ entries: [
    { path: "shared", include_only: ["category/nested", "category/excluded"], exclude: ["category/excluded"] },
    { path: "~/extra" }, { path: join(home, "absolute") },
  ] }));
  const commands = paneCommands("agy", cwd, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name, origin }) => [name, origin])).toEqual([
    ["absolute-skill", "project"], ["home-skill", "project"], ["nested", "project"],
  ]);
});

it("offers only bundled skills loaded by the CLI", () => {
  const home = temp(), bundled = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
  for (const name of ["agy-customizations", "plugin", "kept"]) skill(join(bundled, name));
  const commands = paneCommands("agy", null, home);
  expect(commands.filter(({ name }) => name === "agy-customizations").map(({ source }) => source)).toEqual(["builtin"]);
  expect(commands.filter(({ source }) => source === "skill").map(({ name }) => name)).toEqual([]);
});

it("lists the Chat-usable builtins of agy 1.5.30 and 1.6.2 and omits terminal-only screens and retired names", () => {
  const commands = paneCommands("agy", null, temp());
  expect(source.pin).toEqual(["1.5.30", "1.6.2"]);
  expect(commands.map(({ name }) => name).sort()).toEqual([
    "add-dir", "agy-customizations", "antigravity-guide", "boost", "branch", "browser",
    "btw", "clear", "compact", "copy", "effort", "exit", "fork", "goal", "grill-me",
    "learn", "model", "new", "open", "plan", "plugin", "quit", "remote-control", "rename", "resume",
    "schedule", "skills", "statusline", "swarm", "teamwork", "title",
  ].sort());
  expect(commands.every(({ source }) => source === "builtin")).toBeTrue();
  expect(commands.filter(({ chatPaletteHidden }) => chatPaletteHidden)).toEqual([]);
  // Chat picks these two commands' argument in the pane's model switch
  expect(commands.flatMap(({ name, picker }) => picker ? [[name, picker]] : [])).toEqual([["effort", "effort"], ["model", "model"]]);
});

it("gives each builtin its typed forms, with no bare form where a bare send opens a TUI surface", () => {
  const forms = new Map(paneCommands("agy", null, temp()).map(({ name, forms }) => [name, forms]));
  const bare: CommandForm[] = [{ match: "bare", interaction: "unknown" }], other: CommandForm[] = [{ match: "other", interaction: "unknown" }];
  for (const name of ["clear", "new", "exit", "quit", "resume"]) expect(forms.get(name)).toEqual(bare);
  for (const name of ["agy-customizations", "antigravity-guide", "compact", "copy", "fork", "branch", "grill-me", "learn", "plan",
    "remote-control", "title"]) expect(forms.get(name)).toEqual([...bare, ...other]);
  for (const name of ["add-dir", "boost", "browser", "btw", "effort", "goal", "model", "open", "rename", "schedule", "swarm", "teamwork"]) {
    expect(forms.get(name)).toEqual(other);
  }
  const subs = (...names: string[]): CommandForm[] => names.map((sub) => ({ match: { sub }, interaction: "unknown" }));
  expect(forms.get("plugin")).toEqual(subs("install", "uninstall", "enable", "disable", "list"));
  expect(forms.get("skills")).toEqual(subs("reload"));
  expect(forms.get("statusline")).toEqual(subs("on", "off", "enable", "disable", "reset"));
});

it("lists only the bundled skills loaded by Antigravity CLI", () => {
  const home = temp(), bundled = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
  for (const name of [
    "agy-customizations", "antigravity-guide", "automation", "browser", "browser-agent",
    "code-review", "creative-writing", "data-analysis", "design",
  ]) skill(join(bundled, name));
  for (const name of ["agy-customizations", "antigravity-guide"]) skill(join(home, ".gemini", "config", "skills", name));
  const commands = paneCommands("agy", null, home);
  expect(commands.filter(({ source }) => source === "builtin").map(({ name }) => name)).toEqual(expect.arrayContaining([
    "agy-customizations", "antigravity-guide",
  ]));
  expect(commands.filter(({ source, origin }) => source === "skill" && origin === "bundled").map(({ name }) => name)).toEqual([]);
});

/** the form a typed line was matched to, and what Chat says of it right after the send */
function sent(text: string) {
  const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "idle", focused: false, revision: 0 } as HerdrPane;
  const send = commandSendFrom(pane, "agy", paneCommands("agy", null, temp()), text);
  return send && { command: send.invocations[0]?.name, form: send.form?.match ?? null, state: commandOutcome("p", send, { now: send.at }).state };
}

it.each([
  ["/model", "model"], ["/skills", "skills"], ["/effort", "effort"], ["/plugin", "plugin"], ["/btw", "btw"], ["/swarm", "swarm"],
])("marks a bare %s, which opens a TUI panel or waits for its argument, terminal-required", (text, command) => {
  expect(sent(text)).toEqual({ command, form: null, state: "terminal-required" });
});

it.each([
  ["/model gemini-flash summarize this", "model", "other"], ["/skills reload", "skills", { sub: "reload" }], ["/plan", "plan", "bare"],
  ["/plan add a cache", "plan", "other"], ["/compact", "compact", "bare"],
] as const)("sends %s as the command it is, with no terminal needed", (text, command, form) => {
  expect(sent(text)).toEqual({ command, form, state: "accepted" });
});

// each typed into agy 1.6.2: none of them starts a swarm
it.each(["/swarm board", "  /swarm   board ", "/swarm Board", "/swarm board --channel general", "/swarm board games"])("offers the terminal for %j, the full-screen live board", (text) => {
  expect(sent(text)).toEqual({ command: "swarm", form: "other", state: "terminal-required" });
});

it.each(["/swarm do work", "/swarm boards for the club", "/swarm draw the board"])("sends %j to a swarm as its task", (text) => {
  expect(sent(text)).toEqual({ command: "swarm", form: "other", state: "accepted" });
});

it("lists a skill reached through a symlinked alias root once, identified by its real file", () => {
  const home = temp(), config = join(home, ".gemini", "config");
  skill(join(config, "skills", "aliased"));
  mkdirSync(join(config, "plugins", "mirror"), { recursive: true });
  symlinkSync(join(config, "skills"), join(config, "plugins", "mirror", "skills"), "dir");
  const rows = paneCommands("agy", null, home).filter(({ name }) => name === "aliased");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ origin: "user", id: realpathSync(join(config, "skills", "aliased", "SKILL.md")) });
});
