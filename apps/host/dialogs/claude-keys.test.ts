import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { answerKeys } from "../panes/prompt-answer-keys.ts";
import { parseInteractivePrompt, waitingKindOf } from "../panes/prompt-read.ts";
import { claudeKeys, leaves } from "./claude-keys.ts";
import { claudeListWaits } from "./claude.ts";
import { registry } from "./registry.ts";

/**
 * Every dialog of Claude Code 2.1.353 to 2.1.356, as its terminal drew it (through Herdr 1 and herdr-core, at 119 to 200
 * columns; `-46` and `-30`: at that many), the paths renamed.
 */
const VERSIONS = ["2.1.353", "2.1.354", "2.1.355", "2.1.356"] as const;
const recorded = Object.fromEntries(VERSIONS.map((version) =>
  [version, JSON.parse(readFileSync(new URL(`../fixtures/claude-dialogs-${version}.json`, import.meta.url), "utf8")) as Record<string, string[]>]));
const screen = (name: string, version: string = "2.1.356"): string => {
  const lines = recorded[version]![name];
  if (!lines) throw new Error(`no ${name} of ${version}`);
  return `${lines.join("\n")}\n`;
};
const read = (shown: string): InteractivePrompt | null => parseInteractivePrompt("claude", shown);
const labels = (prompt: InteractivePrompt | null) => prompt?.options.map((option) => option.label);
const AUTO = "Yes, and switch to auto mode · auto mode handles these prompts for you";
const ACCEPT = "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)";

const CARDS: Record<string, { kind: string; title?: string; question?: string; body?: RegExp; labels: (string | RegExp)[] }> = {
  "approve-bash": { kind: "approval", title: "Bash command", question: "Do you want to proceed?", body: /touch probe-\d+ && npm\stest --silent/, labels: ["Yes", /^Yes, and don't ask again for touch probe-\d+ \* and npm test \* commands in \//, AUTO, "No"] },
  "approve-rm": { kind: "approval", question: "Do you want to proceed?", body: /rm -rf /, labels: ["Yes", /^Yes, and always allow /, AUTO, "No"] },
  "approve-long": { kind: "approval", title: "Bash command", question: "Do you want to proceed?", body: /touch part-0/, labels: ["Yes", /^Yes, and don't ask again for /, AUTO, "No"] },
  "approve-huge": { kind: "approval", question: "Do you want to proceed?", labels: ["Yes", /^Yes, and don't ask again for [^↑]+$/, AUTO, "No"] },
  "approve-edit": { kind: "approval", title: "Edit file", question: "Do you want to make this edit to cart.ts?", body: /let sum = 0/, labels: ["Yes", ACCEPT, "No"] },
  "approve-write": { kind: "approval", title: "Create file", question: "Do you want to create discount.ts?", body: /discount\.ts/, labels: ["Yes", ACCEPT, "No"] },
  "approve-fetch": { kind: "approval", title: "Fetch", question: "Do you want to allow Claude to fetch this content?", body: /https:\/\/example\.com\/pricing/, labels: ["Yes", "Yes, and don't ask again for example.com", "No, and tell Claude what to do differently"] },
  "plan": { kind: "plan", title: "Ready to code?", question: "Would you like to proceed?", body: /Add src\/discount\.ts/, labels: ["Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"] },
  "plan-tall": { kind: "plan", question: "Would you like to proceed?", labels: ["Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"] },
  "question-one": { kind: "question", question: "Which database should the cart use?", labels: ["SQLite (Recommended)", "Postgres"] },
  "auto-default": { kind: "menu", title: "Make auto mode your default permission mode?", body: /risky actions/, labels: ["Yes, set auto mode as my default permission mode", "No, keep manual mode"] },
  "auto-check": { kind: "menu", title: "Auto mode can't check actions in this session", body: /leave for accept edits mode/, labels: ["Stay in auto mode", "Leave for accept edits mode and stop", "Cancel"] },
  "auto-ask": { kind: "approval", title: "Bash command", question: "Do you want to proceed?", body: /touch probe-\d+ && npm\stest --silent/, labels: ["No", "Yes"] },
  "trust": { kind: "menu", labels: ["No, exit", "Yes, I trust this folder"] },
  "model": { kind: "question", labels: ["Default (recommended)", "Opus", "Fable", "Sonnet", "Haiku"] },
  "model-switch": { kind: "menu", title: "Switch model?", labels: [/^Yes, switch to /, "No, go back"] },
  "effort": { kind: "question", labels: ["low", "medium", "high", "xhigh", "max", /^Turn Ultracode o/] },
  "goal": { kind: "menu", title: "Goal", labels: ["Close"] },
  "goal-active": { kind: "menu", title: "Goal active", labels: ["Close"] },
};

/** Claude's input box with its footer, as it stands under all it wrote while no dialog is open */
const BOX = `${"─".repeat(119)}\n❯ \n${"─".repeat(119)}\n  ⏸ manual mode on · ? for shortcuts\n`;
const APPROVALS = ["approve-bash", "approve-edit", "approve-fetch", "approve-huge", "auto-ask", "approve-bash-46", "approve-bash-30"];
const HINTS = /(?:tab to amend|enter to confirm) · esc to cancel/;

const drawn = VERSIONS.flatMap((version) => Object.keys(recorded[version]!).map((name) => [version, name] as const));

describe("every dialog Claude Code 2.1.353 and later draws", () => {
  test.each(drawn.filter(([, name]) => name.replace(/-\d\d$/, "") in CARDS))("%s's %s", (version, name) => {
    const wanted = CARDS[name.replace(/-\d\d$/, "")]!;
    const prompt = read(screen(name, version));
    // every line of it on a tall pane: more than a reader takes for one approval, so the raw card asks (fallback.ts)
    if (name === "approve-huge" && recorded[version]!["approve-huge"]!.length > 60) return expect(prompt).toBeNull();
    // a pane too narrow for the model list's names, for the slider, or for the row that tells the first answer from the second
    if (["model-46", "model-30", "effort-30", "auto-default-30"].includes(name)) {
      expect(prompt).toBeNull();
      expect(registry.waits("claude", screen(name, version))).toBe(name !== "auto-default-30");
      return;
    }
    expect(prompt).toMatchObject({ kind: wanted.kind, ...(wanted.title ? { title: wanted.title } : {}), ...(wanted.question ? { question: wanted.question } : {}) });
    if (wanted.body) expect(prompt!.body).toMatch(wanted.body);
    // at 30 columns a plan's answers end where the pane does
    if (name === "plan-30") return expect(labels(prompt)).toEqual(["Yes, and use auto", "Yes, manually", "Tell Claude what to"]);
    expect(labels(prompt)).toHaveLength(wanted.labels.length);
    for (const [at, label] of wanted.labels.entries()) {
      if (typeof label === "string") expect(labels(prompt)![at]).toBe(label); else expect(labels(prompt)![at]).toMatch(label);
    }
  });

  // a dialog no reader answers: a file taller than the pane, whose top nobody can read here, and /rewind
  test.each(drawn.filter(([, name]) => !(name.replace(/-\d\d$/, "") in CARDS)))("%s's %s makes no card of its own", (version, name) => {
    expect(["approve-tall", "rewind", "rewind-confirm"]).toContain(name.replace(/-\d\d$/, ""));
    expect(read(screen(name, version))).toBeNull();
  });

  test("an agent that asks is waiting for its person, a list the person opened is not", () => {
    const kind = (name: string) => waitingKindOf(read(screen(name))!);
    for (const name of ["approve-bash", "approve-edit", "approve-fetch", "auto-ask"]) expect(kind(name), name).toBe("permission");
    expect(kind("auto-default")).toBeNull();
    expect(kind("auto-check")).toBeNull();
    for (const name of ["model", "effort", "goal"]) expect(kind(name), name).toBeUndefined();
  });

  test("a chat message is held back while /model or /effort is open, and not once it closed", () => {
    for (const [version, name] of drawn.filter(([, name]) => /^(?:model|effort)(?:-\d\d)?$/.test(name))) {
      expect(claudeListWaits(screen(name, version)), `${version} ${name}`).toBe(true);
      expect(claudeListWaits(`${screen(name, version)}● Kept the model.\n`), `${version} ${name}`).toBe(false);
    }
    expect(claudeListWaits(screen("approve-bash"))).toBe(false);
  });
});

// what an answered dialog leaves its keys above: plain words, right under them, with no mark of Claude's
describe("a dialog with output right under its keys is answered", () => {
  const OUTPUT = ["Running tests", "ok", "AuthenticationFailed", "3 files changed", "Kept · esc to cancel", "Searched 2 patterns · ctrl+o to expand"];
  const cut = (shown: string, columns: number) => shown.split("\n").map((line) => line.slice(0, columns)).join("\n");
  const open = (shown: string) => read(shown) !== null || registry.waits("claude", shown);

  test.each(drawn.filter(([version, name]) => open(screen(name, version))))("%s's %s", (version, name) => {
    for (const output of OUTPUT) expect(open(`${screen(name, version)}${output}\n`), output).toBe(false);
  });

  // the keys fill the pane's line almost to its end, so that the output's first word had no room beside them
  test.each([
    ["approve-bash-30", 30, "Running tests"], ["approve-bash-46", 46, "AuthenticationFailed"], ["model", 80, "Model set to sonnet"],
    ["auto-check", 100, "Auto mode kept"], ["plan", 80, "Starting implementation"],
  ])("%s at %i columns, under it %j", (name, columns, output) => {
    expect(open(cut(screen(name), columns))).toBe(true);
    expect(open(`${cut(screen(name), columns)}${output}\n`)).toBe(false);
  });

  test.each(["Esc to cancel · Tab to amend", "Esc to cancel · ctrl+x ctrl+k twice to stop background agents", "tab to amend · esc to skip"])("under %j", (hints) => {
    const asked = screen("approve-bash-46").replace(HINTS, hints);
    expect(open(asked)).toBe(true);
    for (const output of OUTPUT) expect(open(`${asked}${output}\n`), output).toBe(false);
  });
});

describe("an answered dialog with another dialog's keys on the screen's last lines", () => {
  /** The last `count` drawn lines of a dialog. */
  const tail = (name: string, count: number) => recorded["2.1.356"]![name]!.filter((line) => line.trim()).slice(-count).join("\n");
  const cards = drawn.filter(([version, name]) => read(screen(name, version)) !== null);
  const kinds = ["approve-bash", "approve-edit", "approve-fetch", "auto-ask", "auto-default", "auto-check", "effort", "goal", "model", "model-switch", "plan", "question-one", "trust"];
  const keys = [...new Set([...kinds, "model-46", "effort-46", "plan-46", "auto-check-46", "approve-bash-30"].flatMap((name) => [1, 2, 3].map((count) => tail(name, count))))]
    .filter((lines) => read(`${lines}\n`) === null);

  test.each(cards)("%s's %s is no card", (version, name) => {
    for (const lines of keys) for (const between of ["", "Some output\n"]) expect(read(`${screen(name, version)}${between}${lines}\n`), lines).toBeNull();
  });

  // the first line of the narrow model list's keys alone, and its last two, which name `s`
  test.each([["approve-bash", 1], ["approve-edit", 2], ["approve-fetch", 2]])("%s over the last %i of the narrow model list's lines", (name, count) => {
    expect(tail("model-46", 1).trim()).toStartWith("· esc to cancel");
    for (const version of VERSIONS) expect(read(`${screen(name, version)}${tail("model-46", count)}\n`), version).toBeNull();
  });

  test("the whole new dialog under it is the card, with its own title and words", () => {
    for (const under of kinds) {
      const lines = recorded["2.1.356"]![under]!;
      const whole = `${lines.slice(lines.findLastIndex((line) => /^(?:─{8,}|▔{3,}.*)$/.test(line.trimEnd()))).join("\n")}\n`;
      const alone = read(screen(under))!;
      for (const [version, name] of cards) {
        const both = read(screen(name, version) + whole);
        expect({ title: both?.title, question: both?.question, labels: labels(both) }, `${version} ${name} + ${under}`).toEqual({ title: alone.title, question: alone.question, labels: labels(alone) });
        if (alone.kind === "approval") expect(both!.body).toBe(alone.body);
      }
    }
  });
});

describe("the auto mode screen that has keys for answers", () => {
  const keys = (shown: string) => {
    const prompt = read(shown);
    return prompt?.options.map(({ label }, index) => [label, answerKeys(prompt, { option_index: index }).flatMap((step) => step.keys ?? [])]);
  };

  test("sends for each answer the key Claude names for it", () => {
    const answers = [["Stay in auto mode", ["enter"]], ["Leave for accept edits mode and stop", ["shift+tab"]], ["Cancel", ["esc"]]];
    for (const version of VERSIONS) expect(keys(screen("auto-check", version)), version).toEqual(answers);
    expect(keys(screen("auto-check-46"))).toEqual(answers);
    // named in another order, a key still does what stands beside it
    expect(keys(screen("auto-check").replace("enter to stay in auto mode · shift+tab to leave for accept edits mode and stop", "shift+tab to stay in auto mode · enter to leave for accept edits mode and stop")))
      .toEqual([["Stay in auto mode", ["shift+tab"]], ["Leave for accept edits mode and stop", ["enter"]], ["Cancel", ["esc"]]]);
  });

  test("makes no card with a key it cannot send, nor once it was answered or only quoted", () => {
    expect(read(screen("auto-check").replace("shift+tab to", "ctrl+y to"))).toBeNull();
    expect(read(`${screen("auto-check")}● Stayed in auto mode.\n`)).toBeNull();
    expect(read(`● It says:\n${screen("auto-check").split("\n").slice(-20).map((line) => `  ${line}`).join("\n")}\n${BOX}`)).toBeNull();
  });
});

describe("an approval, whatever its line of keys says", () => {
  test.each([
    "Esc to cancel · Tab to amend", "tab to amend · esc to cancel", "tab to amend · ctrl+e to explain · esc to cancel",
    "ctrl+e to explain · esc to reject · tab to amend", "Enter to confirm · Tab to add a note · Esc to go back", "esc to cancel",
    "tab to amend · esc to\n cancel", "tab to amend ·\n esc to cancel", "Esc to cancel · ctrl+x ctrl+k twice to stop background agents",
  ])("is the same card under %j", (hints) => {
    const as = read(screen("approve-bash"))!;
    const prompt = read(screen("approve-bash").replace(HINTS, hints));
    expect(prompt).toMatchObject({ kind: "approval", title: as.title, body: as.body, question: as.question });
    expect(labels(prompt)).toEqual(labels(as)!);
  });

  test.each([
    "Esc to cancel Password:", "Password:", "tab to amend · esc to cancel · Password:", "Claude says: esc to cancel", "● tab to amend · esc to cancel",
    "tab to amend · esc to interrupt", "tab to amend", "Type esc to cancel the build", "", "⏸ manual mode on · ? for shortcuts",
  ])("is none under %j, which is no line of keys that leaves a dialog", (hints) => {
    expect(read(screen("approve-bash").replace(HINTS, hints))).toBeNull();
  });

  test.each(APPROVALS)("%s: answered, quoted or with anything under it, is not open", (name) => {
    const asked = screen(name);
    expect(read(asked)).toMatchObject({ kind: "approval" });
    for (const under of ["● Done. The tests pass.\n", "  ⎿  Interrupted by user\n", BOX, `\n● Running it now.\n\n${BOX}`, "✻ Cogitating… (3s · esc to interrupt)\n"]) {
      expect(read(asked + under), under).toBeNull();
    }
    // quoted in an answer, the input box under it, and with another dialog's keys ending the screen
    expect(read(`● Claude asked this:\n${asked.split("\n").map((line) => `  ${line}`).join("\n")}\n${BOX}`)).toBeNull();
    for (const other of ["rewind", "model", "effort", "goal"]) {
      const under = read(asked + screen(other));
      expect(under?.kind, other).not.toBe("approval");
    }
  });
});

describe("Claude's line of keys", () => {
  const keys = (...lines: string[]) => {
    const found = claudeKeys(lines);
    return found && { start: found.start, end: found.end, does: Object.fromEntries(found.does) };
  };

  test("is read as what each key does, over as many lines as a narrow pane wraps it on", () => {
    expect(keys(" tab to amend · esc to cancel")).toEqual({ start: 0, end: 0, does: { tab: "amend", esc: "cancel" } });
    expect(keys("text", "", " ↑/↓ to navigate · s to use th", " is session only · enter to save ·", " esc to cancel"))
      .toEqual({ start: 2, end: 4, does: { "↑/↓": "navigate", s: "usethissessiononly", enter: "save", esc: "cancel" } });
    expect(keys(" enter to confirm · esc to", " decline")).toMatchObject({ start: 0, does: { esc: "decline" } });
    // from Esc's hint on, one that runs over a line's end says only what Claude is known to say: the rest may be output
    expect(keys(" tab to amend · esc to cancel", " Done")).toBeNull();
    expect(keys(" enter to confirm · esc to skip")).toMatchObject({ does: { esc: "skip" } });
    expect(keys(" enter to confirm · esc to", " skip")).toBeNull();
    // a word that starts a line is no key of one letter: `stop` is not `s to p`
    expect(keys(" shift+tab to leave for accept edits mode and", " stop · esc to cancel")).toMatchObject({ start: 0, does: { "shift+tab": "leaveforaccepteditsmodeandstop" } });
    for (const lines of [[" Esc to cancel · ctrl+x ctrl+k twice to", " stop background agents"], [" Esc to cancel · ctrl+x", " ctrl+k twice to stop", " background agents"]]) {
      expect(keys(...lines), lines[0]).toEqual({ start: 0, end: lines.length - 1, does: { esc: "cancel", "ctrl+xctrl+k": "stopbackgroundagents" } });
    }
    // of two dialogs' keys, or with a later hint where Esc's was not the first, it is not one line
    expect(keys(" tab to amend · esc to cancel", " · esc to cancel")).toBeNull();
    expect(keys(" enter to confirm · esc to cancel", " · tab to amend")).toBeNull();
    expect(keys(" Esc to cancel ·", " Tab to amend")).toEqual({ start: 0, end: 1, does: { esc: "cancel", tab: "amend" } });
    // another line of keys over it is not its first line
    expect(keys("  ←/→ to adjust", "  enter to save · esc to cancel")).toMatchObject({ start: 1 });
  });

  test("is not a line of words, one that quotes keys, or Claude's own footer", () => {
    for (const line of ["press esc to cancel", "esc", "● esc to cancel", "❯ esc to cancel", "esc to cancel · done", "? for shortcuts", "⏸ manual mode on · ? for shortcuts", "", "─".repeat(20)]) {
      expect(keys(line), line).toBeNull();
    }
    expect(leaves(claudeKeys(["esc to interrupt"]))).toBe(false);
  });
});
