import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { answer, card, withPane } from "./prompt.answers.fixture.ts";

const labels = (prompt: InteractivePrompt) => prompt.options.map((option) => option.label);

// Claude Code's dialogs, recorded: one its reader knows, and the same under words no reader knows. The dot of the call that
// asks blinks as long as the dialog waits, and the working line counts: neither is what the person answers.
const claudeDialogs = JSON.parse(readFileSync(new URL("../fixtures/claude-dialogs-2.1.356.json", import.meta.url), "utf8")) as Record<string, string[]>;
const claudeScreen = (name: string): string => `${claudeDialogs[name]!.join("\n")}\n`;
const UNKNOWN = claudeScreen("auto-check").replace("Auto mode can't check actions in this session", "Something new asks for your word");
const blinks = (screen: string): string => {
  const next = screen.replace(/^● Running/m, "  Running");
  expect(next).not.toBe(screen);
  return next;
};

test("takes the first answer to Claude's approval while the dot over it blinks", async () => {
  const screen = claudeScreen("approve-bash");
  await withPane("claude", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    expect(prompt).toMatchObject({ kind: "approval", title: "Bash command" });
    // the cursor at row `at`, every second read with the dot dark
    const at = (row: number) => screen.replace("❯ 1. ", "  1. ").replace(new RegExp(`  ${row + 1}\\. `), `❯ ${row + 1}. `);
    let reads = 0, row = 0;
    pane.onSent = (sent) => { if (sent === "down") row += 1; };
    pane.onRead = () => { reads += 1; pane.screen = reads % 2 ? blinks(at(row)) : at(row); };
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("No") })).toMatchObject({ status: 200 });
    expect(pane.sent).toEqual(["down", "down", "down", "enter"]);
  });
});

test("takes an answer to a dialog of Claude's no reader knows while the dot over it blinks and its working line counts", async () => {
  const at = (seconds: number) => UNKNOWN.replace("● I'll run the tests first.", `● Bash(sleep 45)\n\n✻ Cogitating… (${seconds}s · ↓ ${seconds}00 tokens)`);
  await withPane("claude", "blocked", at(3), async (pane) => {
    const prompt = (await card())!;
    expect(prompt).toMatchObject({ kind: "menu", fallback: true });
    pane.screen = blinks(at(65).replace("✻ Cogitating", "* Cogitating").replace("(65s)", "(1m 5s)"));
    expect((await card())!.id).toBe(prompt.id);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Esc") })).toMatchObject({ status: 200 });
    expect(pane.sent).toEqual(["esc"]);
  });
});

test.each([
  ["the dialog's own words", (screen: string) => screen.replace("This turn stops", "This turn goes on")],
  ["what a key of it does", (screen: string) => screen.replace("enter to stay in", "enter to leave")],
  ["the call that asks", (screen: string) => screen.replace("npm test", "npm publish")],
  ["a time in the command that asks", (screen: string) => screen.replace("'(1s)'", "'(2s)'")],
  ["a time the dialog itself names", (screen: string) => screen.replace("This turn stops,", "This turn stops (3s left),")],
])("still refuses the answer once %s changed", async (_what, change) => {
  const before = UNKNOWN.replace("npm test --silent", "npm test '(1s)'");
  await withPane("claude", "blocked", before, async (pane) => {
    const prompt = (await card())!;
    pane.screen = change(before);
    expect(pane.screen).not.toBe(before);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toMatchObject({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

// 30 columns: the keys fill their line, so that plain output under them could pass for their next line
test("sends nothing for an approval that was answered in the terminal, with the command's output under its keys", async () => {
  const screen = claudeScreen("approve-bash-30");
  await withPane("claude", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    expect(prompt).toMatchObject({ kind: "approval", title: "Bash command" });
    pane.screen = `${screen}Running tests\n`;
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Yes") })).toMatchObject({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

// the narrow model list's keys: `s` picks a model there, and Enter saves one as the default
test.each([["approve-bash", 1], ["approve-edit", 2]])("sends nothing for %s with the last lines of a later /model under it", async (name, count) => {
  const screen = claudeScreen(name);
  await withPane("claude", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    pane.screen = `${screen}${claudeDialogs["model-46"]!.filter((line) => line.trim()).slice(-count).join("\n")}\n`;
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Yes") })).toMatchObject({ status: 409, code: "prompt_changed" });
    const now = await card();
    if (now) expect(now.fallback).toBe(true);
    expect(pane.sent).toEqual([]);
  });
});

// a dot inside the dialog is no call's: it marks the row Enter takes
test.each([["● Delete", "  Keep"], ["  ● Delete", "    Keep"]])("still refuses the answer once a dot in Claude's dialog moved from %j", async (first, second) => {
  const menu = (rows: string[]) => `● Running it\n\n${"─".repeat(80)}\n  Remove the staging database?\n\n${rows.join("\n")}\n\n  enter to choose · esc to cancel\n`;
  await withPane("claude", "blocked", menu([first, second]), async (pane) => {
    const prompt = (await card())!;
    pane.screen = menu([first.replace("●", " "), second.replace(/ {2}(?=Keep)/, "● ")]);
    expect(await answer(prompt.id, { option_index: labels(prompt).indexOf("Enter") })).toMatchObject({ status: 409, code: "prompt_changed" });
    expect(pane.sent).toEqual([]);
  });
});

// a file taller than the pane: Claude writes how much is above between the answers and its keys
test("offers the answers of an approval whose file is taller than the pane", async () => {
  const screen = claudeScreen("approve-tall");
  expect(screen).toContain("↑ 63 more lines\n");
  await withPane("claude", "blocked", screen, async (pane) => {
    const prompt = (await card())!;
    expect(prompt).toMatchObject({ kind: "menu", fallback: true, question: "Do you want to create tall.ts?" });
    expect(labels(prompt)).toEqual(["Yes", "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)", "No", "Enter", "Esc"]);
    expect((await answer(prompt.id, { option_index: 2 })).status).toBe(200);
    expect(pane.sent).toEqual(["text:3"]);
  });
});

// each answer once, as a person presses it: the key Claude names for it, and nothing else
test.each([["Stay in auto mode", "enter"], ["Leave for accept edits mode and stop", "shift+tab"], ["Cancel", "esc"]])(
  "answers the auto mode screen that has no rows: %s", async (label, key) => {
    await withPane("claude", "working", claudeScreen("auto-check"), async (pane) => {
      const prompt = (await card())!;
      expect(prompt).toMatchObject({ title: "Auto mode can't check actions in this session" });
      pane.onSent = () => { pane.screen = ""; };
      expect(await answer(prompt.id, { option_index: labels(prompt).indexOf(label) })).toMatchObject({ status: 200 });
      expect(pane.sent).toEqual([key]);
      expect(await answer(prompt.id, { option_index: 0 })).toMatchObject({ status: 409 });
      expect(pane.sent).toEqual([key]);
    });
  });
