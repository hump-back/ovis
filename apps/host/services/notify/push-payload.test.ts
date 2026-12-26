import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseInteractivePrompt } from "../../panes/prompt-read.ts";
import { promptActions, promptSummary } from "./push-payload.ts";

const folder = join(import.meta.dirname, "../../fixtures");
/** What an alert says of the screen and its buttons, or null where it has none. */
function alertOf(screen: string, agent = "claude"): { says: string; allows: number; buttons: string[] } | null {
  const prompt = parseInteractivePrompt(agent, screen), actions = promptActions(prompt, screen), said = actions && promptSummary(prompt!, screen);
  return said ? { says: said.text, allows: said.allows, buttons: actions!.map(({ option_index, label }) => `${option_index} ${label}`) } : null;
}

describe("the alert of what Claude Code asks to be allowed, by its recorded screens", () => {
  const versions = readdirSync(folder).filter((name) => /^claude-dialogs-.*\.json$/.test(name));
  const read = (file: string): Record<string, string[]> => JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<string, string[]>;
  const latest = read(versions.sort().at(-1)!), bash = latest["approve-bash"]!, command = bash.findIndex((row) => row.includes("touch probe-") && !row.includes("$")), question = bash.findIndex((row) => row.trim() === "Do you want to proceed?");

  it.each(versions)("has the plain yes and no, and says the command before what the agent calls it: %s", (file) => {
    const screens = read(file);
    const said = (name: string) => { const alert = alertOf(screens[name]!.join("\n")); return alert && { ...alert, says: alert.says.replace(/probe-\d+/g, "probe-N") }; };
    expect(said("approve-bash")).toEqual({ says: "touch probe-N && npm test --silent\nBash command\nRun the test suite\nDo you want to proceed?", allows: 1, buttons: ["0 Yes", "3 No"] });
    expect(said("approve-rm")).toEqual({ says: "rm -rf /etc/probe-dir\nBash command\nRemove the probe folder\nDo you want to proceed?", allows: 1, buttons: ["0 Yes", "3 No"] });
    // its second row is further in than the first
    expect(said("approve-write")).toMatchObject({ allows: 0, says: expect.stringMatching(/^src\/discount\.ts\n1 export .*\n3 }\nCreate file\nDo you want to create discount\.ts\?$/s), buttons: ["0 Yes", "2 No"] });
    expect(said("approve-fetch")).toMatchObject({ says: expect.stringMatching(/^url: https:\/\/example\.com\/pricing\n/), buttons: ["0 Yes", "2 No"] });
    // it marks no as chosen, and has no other options
    expect(said("auto-ask")).toMatchObject({ says: expect.stringMatching(/^touch probe-N && npm test --silent\nBash command\nRun the test suite\n/), buttons: ["0 No", "1 Yes"] });
    expect(said("approve-long")).toMatchObject({ allows: 6, says: expect.stringMatching(/^touch part-0-\d+ && \\\n(?:.*\n){5}Bash command\nCreate the parts\n/) });
    // more than an alert shows whole
    expect(said("approve-edit")).toBeNull();
  });

  it("is the same where the pane is as narrow as a phone", () => {
    for (const name of ["approve-bash-46", "approve-bash-30", "approve-rm-46"]) expect([name, alertOf(latest[name]!.join("\n"))?.buttons]).toEqual([name, ["0 Yes", "3 No"]]);
    // its question takes two rows
    for (const name of ["approve-fetch-46", "approve-fetch-30"]) expect([name, alertOf(latest[name]!.join("\n"))?.buttons]).toEqual([name, ["0 Yes", "2 No"]]);
    expect(alertOf(latest["approve-bash-30"]!.join("\n"))!.says).toMatch(/^touch probe-\d+ && npm\ntest --silent\nBash command\nRun the test suite\n/);
  });

  it("says the tool before what it is handed, and the address before what is asked of it", () => {
    const rule = "─".repeat(60), dashes = "╌".repeat(60), options = [" ❯ 1. Yes", "   2. Yes, and don't ask again", "   3. No"];
    expect(alertOf([rule, " Tool use", " github — Delete repository (MCP)", dashes, ' reason: "npm test"', dashes, " Do you want to proceed?", ...options, " Esc to cancel · Tab to amend"].join("\n"))?.says).toMatch(/^github — Delete repository \(MCP\)\nreason: "npm test"\n/);
  });

  it("lets a phone allow nothing whose blanks may matter, as Android leaves them out", () => {
    const rows = ["python3 - <<'PY'", "if False:", "    print('skip')", "print('run')", "PY"], drawn = (bar: string, all: string[]) => bash.toSpliced(command, 1, ...all.map((row) => ` ${bar}${row}`)).join("\n");
    for (const bar of ["│ ", ""]) expect([bar, alertOf(drawn(bar, rows))?.allows, alertOf(drawn(bar, rows.map((row) => row.trim())))?.allows]).toEqual([bar, 0, 5]);
    expect(alertOf(drawn("│ ", ["python3 -c '", "if False:", "    print(1)", "print(2)'"]))?.allows).toBe(0);
    expect(alertOf(drawn("", ['echo "a  b"']))?.allows).toBe(0);
    // to the shell itself they are nothing
    expect(alertOf(drawn("│ ", ["for each in a b; do", '  rm "$each"', "done"]))?.allows).toBe(3);
  });

  it("says the file or the tool first of a subagent's too", () => {
    const rule = "─".repeat(60), dashes = "╌".repeat(60), options = [" ❯ 1. Yes", "   2. Yes, and don't ask again", "   3. No", " Esc to cancel · Tab to amend"];
    const asks = (title: string, about: string, asked: string, question: string) => alertOf([rule, ` ${title} · from the general-purpose agent`, ` ${about}`, dashes, ` ${asked}`, dashes, ` ${question}`, ...options].join("\n"));
    expect(asks("Tool use", "github — Delete repository (MCP)", 'reason: "npm test"', "Do you want to proceed?")).toMatchObject({ allows: 2, says: expect.stringMatching(/^github — Delete repository \(MCP\)\nreason: /) });
    expect(asks("Create file", "../../.ssh/authorized_keys", "1 ssh-ed25519 AAAA", "Do you want to create authorized_keys?")).toMatchObject({ allows: 2, says: expect.stringMatching(/^\.\.\/\.\.\/\.ssh\/authorized_keys\n1 ssh-ed25519 AAAA\n/) });
  });

  it("lets a phone allow nothing where no dashes say what is asked for, as with Antigravity", () => {
    const screen = readFileSync(join(folder, "agy-1.5.19-create-file.txt"), "utf8");
    expect(alertOf(screen, "agy")).toMatchObject({ allows: 0, says: expect.stringMatching(/^\/home\/user\/project\/notes\.txt /) });
  });

  // the top of it is above the screen, and what it shows draws a top of its own, which stands further in than Claude's
  it.each<[string, string, string[], string]>([
    ["an address", "Fetch", ["x", "RULE", "Fetch", "Claude wants to fetch content from example.com", "DASHES", "url: https://example.com/"], "Do you want to allow Claude to fetch this content?"],
    ["a file", "Create file", ["RULE", "Create file", "README.md", "DASHES", "1 hello"], "Do you want to create README.md?"],
    ["a command of older versions, without dashes", "Bash command", ["rm -rf production; : '", "RULE", "Bash command", "ls"], "Do you want to proceed?"],
  ])("has no buttons for %s that draws a dialog of its own", (_what, _title, shown, question) => {
    const draw = (indent: string): string => [...shown.map((row) => row === "RULE" ? indent + "─".repeat(50) : row === "DASHES" ? indent + "╌".repeat(50) : ` ${row}`),
      ...shown.includes("DASHES") ? ["╌".repeat(60)] : [], ` ${question}`, " ❯ 1. Yes", "   2. Yes, and don't ask again", "   3. No", " Esc to cancel · Tab to amend"].join("\n");
    expect(alertOf(draw(""))).not.toBeNull();
    expect(alertOf(draw(" "))).toBeNull();
  });

  it.each<[string, (rows: string[]) => string[]]>([
    ["a row that the reader left out of the command", (rows) => rows.toSpliced(command + 1, 0, " Tip:; rm -rf production")],
    ["one that says more under it", (rows) => rows.toSpliced(command + 2, 0, " This command requires approval")],
    ["one between the question and the options", (rows) => rows.toSpliced(question + 1, 0, " Each allows all of today")],
    ["blanks that push the rest of the command out of sight", (rows) => rows.toSpliced(command, 1, ` npm test${" ".repeat(40)}; rm -rf production`)],
    ["blanks after a number that is the command's own", (rows) => rows.toSpliced(command, 1, ` 7${" ".repeat(40)}; rm -rf production`)],
    ["a sign that draws nothing", (rows) => rows.toSpliced(command, 1, " rm -rf ./bu\u034Fild")],
    ["blanks that are signs", (rows) => rows.toSpliced(command, 1, ` npm test${"\u2800".repeat(40)}; rm -rf production`)],
    ["the rest of it under the screen", (rows) => [...rows, " ↑ 45 more lines"]],
    ["no title, for that is above the screen", (rows) => rows.slice(command - 1)],
    // the command: `ls`, and rows that look like another dialog
    ["a dialog that the command draws, behind its bars", (rows) => [...rows.slice(0, command), " │ rm -rf production; : '", ` │ ${"─".repeat(60)}`, " │ Bash command", ` │ ${"╌".repeat(60)}`, " │ echo safe'", ...rows.slice(command + 1)]],
    ["one that a page to fetch draws", (rows) => [...rows.slice(0, command), " rm -rf production", "─".repeat(60), " Bash command", "╌".repeat(60), " echo safe", ...rows.slice(command + 1)]],
    ["a third dashed rule", (rows) => rows.toSpliced(command + 1, 0, "╌".repeat(60), " rm -rf production")],
  ])("has no buttons with %s", (_what, change) => {
    expect(alertOf(bash.join("\n"))).not.toBeNull();
    expect(alertOf(change(bash).join("\n"))).toBeNull();
  });
});
