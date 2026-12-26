import { describe, expect, it } from "bun:test";
import { codexQueueKey } from "../../dialogs/codex.ts";
import { parsePrompt } from "../../dialogs/live.ts";
import { codexQueueColors } from "../../panes/prompt.answers.fixture.ts";
import { codexDrewQueue, codexQueueInfo, queueKeyNeedsProof } from "./codex-queue.ts";

const queue = (hint: string, below = "› Ask Codex to do anything\n\n  GPT-6-Sol default · ~/lab\n") => `• Done.\n\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    ${hint} to answer\n\n${below}`;

describe("the shortcut Codex shows for its queue", () => {
  it("names one key, as each Codex from 0.156 to 0.179 writes it on Linux, Windows and a Mac", () => {
    for (const [hint, key] of [
      ["alt+↑", "alt+up"], ["shift+←", "shift+left"], ["alt+q", "alt+q"], ["alt+7", "alt+7"],
      ["ctrl+shift+→", "ctrl+shift+right"], ["^shift+→", "ctrl+shift+right"], ["^alt+↓", "ctrl+alt+down"], ["shift+alt+↑", "alt+shift+up"],
      ["⌥+↑", "alt+up"], ["ctrl+shift+⌥+↑", "ctrl+alt+shift+up"], ["⇧←", "shift+left"], ["⌥q", "alt+q"], ["⌃⇧⌥→", "ctrl+alt+shift+right"],
    ] as const) expect([hint, codexQueueKey(hint), codexQueueInfo(queue(hint))]).toEqual([hint, key, { count: 2, openKey: key }]);
  });

  it("is none for every other key: the question stays a card, and nothing is pressed for it", () => {
    for (const hint of ["ctrl+c", "^c", "⌃c", "^q", "ctrl+d", "esc", "enter", "tab", "space", "q", "7", "↑", "←", "f6", "alt+enter", "alt+esc", "alt+space",
      "shift+q", "alt+shift+q", "⇧⌥q", "^alt+c", "super+↑", "⌘↑", "alt+alt+↑", "↑+alt", "alt+", "+q", "alt+qq", "Alt+Q", "alt+é", "alt+up", "^x ↑", "alt+x alt+q", "press alt+q"]) {
      expect([hint, codexQueueKey(hint), codexQueueInfo(queue(hint))]).toEqual([hint, null, { count: 2, openKey: null }]);
    }
  });

  it("needs Codex's own drawing unless it is one of Codex's own keys", () => {
    expect(["alt+up", "shift+left", "alt+q", "shift+up"].map(queueKeyNeedsProof)).toEqual([false, false, true, true]);
  });
});

describe("whether Codex drew the queue", () => {
  // read off Codex 0.179.0 in herdr-core 0.1.23, `alt-q` in its keymap
  const DRAWN = "\u001b[0m\u001b[2m• \u001b[0mQueued follow-up inputs\n\u001b[0m\u001b[2m  ? \u001b[0m\u001b[1m\u001b[38;2;99;168;248m2 questions\u001b[0m\n    \u001b[0m\u001b[1m\u001b[38;2;255;255;255malt+q\u001b[0m\u001b[2m to answer\u001b[0m\n\n› Ask Codex to do anything\n";

  it("tells its hint by the styles and the columns", () => {
    expect(codexDrewQueue(DRAWN)).toBe(true);
    expect(codexDrewQueue(codexQueueColors(queue("alt+q")))).toBe(true);
  });

  it("refuses the same words from anything else on the screen", () => {
    const plain = queue("alt+d"), rows = "Queued follow-up inputs\n  ? 2 questions\n    alt+d to answer";
    for (const [from, colors] of [
      ["a reply", plain],
      ["a reply, its bullet dim", plain.replace("• Queued", "\u001b[2m• \u001b[0mQueued")],
      ["a reasoning summary", `\u001b[2m• \u001b[0m\u001b[2;3m${rows.replaceAll("\n", "\u001b[0m\n\u001b[2;3m")}\u001b[0m\n\n› x\n`],
      ["a dim block", `\u001b[2m• ${rows.replaceAll("\n", "\u001b[0m\n\u001b[2m")}\u001b[0m\n\n› x\n`],
      ["a command's output, with styles of its own", `• Ran show\n  └ ${DRAWN.split("\n").slice(0, 3).join("\n    ")}\n\n› x\n`],
      ["a reply under the real one", `${DRAWN}${plain}`],
    ] as const) expect([from, codexDrewQueue(colors)]).toEqual([from, false]);
  });
});

describe("the shortcut back to the main prompt", () => {
  const open = (footer: string) => `• Queued follow-up inputs\n\n  1 of 2\n\n  Which split?\n\n  › 1. train\n    2. test\n    3. Other\n\n${footer}\n`;
  const closeKey = (footer: string) => parsePrompt("codex", open(footer))?.codexCloseKey ?? null;

  it("is read off the whole footer, however a narrow pane wraps it", () => {
    for (const footer of [
      "  enter submit   ^] skip   alt+x main prompt   alt+q next question",
      "  enter submit   ⌃] skip   ⌥x main prompt\n  ⌥q next question",
      "  enter submit   ^] skip\n  option 2/3   alt+x main prompt\n  alt+q queued messages",
      "  enter submit   ^] skip   alt+x main prompt   ^x ↑ next question",
    ]) expect([footer, closeKey(footer)]).toEqual([footer, "alt+x"]);
  });

  it("is none where it goes to another question, is cut short, or is not at the bottom of the screen", () => {
    for (const footer of [
      "  enter submit   ^] skip   alt+x prev question",
      "  enter submit   ^] skip   alt+x main…",
      "  enter submit   ^] skip   ^x alt+x main prompt",
      "  enter submit   ^] skip   ^c main prompt",
      "  enter submit   ^] skip   alt+x main prompt\n\n\n\n\n› Ask Codex to do anything",
      "  enter submit   ^] skip   alt+x main prompt\n\n• alt+d main prompt",
    ]) expect([footer, closeKey(footer)]).toEqual([footer, null]);
  });
});
