// Copyright (c) The xterm.js authors. MIT License.
// Adapted for Ovis.

export function prepareTextForTerminal(text: string): string {
  return text.replace(/\r?\n/g, "\r");
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * The text with each whole paste marker in it dropped (until none is left, so dropping one cannot form another): an end
 * marker inside a bracketed paste would end it early, and what follows would reach the program as typed.
 * One pass: each marker goes the moment its last byte arrives, so one that dropping another forms goes too.
 */
export function withoutPasteMarkers(text: string): string {
  const kept: string[] = [];
  for (let i = 0; i < text.length; i++) {
    kept.push(text[i]!);
    const from = kept.length - PASTE_START.length;
    if (from >= 0 && kept[from] === "\x1b" && (kept.slice(from).join("") === PASTE_START || kept.slice(from).join("") === PASTE_END)) kept.length = from;
  }
  return kept.join("");
}

export function bracketTextForPaste(text: string, enabled: boolean): string {
  return enabled ? PASTE_START + withoutPasteMarkers(text) + PASTE_END : text;
}

export function paste(text: string, textarea: HTMLTextAreaElement, bracketed: boolean, send: (text: string) => void): void {
  send(bracketTextForPaste(prepareTextForTerminal(text), bracketed));
  textarea.value = "";
}

/**
 * Answers a copy with what is marked. Blanks alone, as of two presses on an empty place, leave what was copied before: the
 * browser's own copy, which would take what the hidden field holds, is held back all the same.
 */
export function copyMarked(event: ClipboardEvent, words: string): void {
  if (words) event.clipboardData?.setData("text/plain", words);
  event.preventDefault();
}

export function handlePasteEvent(event: ClipboardEvent, pasteText: (text: string) => void): void {
  event.stopPropagation();
  if (event.clipboardData) pasteText(event.clipboardData.getData("text/plain"));
}

export function moveTextAreaUnderMouseCursor(event: MouseEvent, textarea: HTMLTextAreaElement, screen: HTMLElement): void {
  const rect = screen.getBoundingClientRect();
  Object.assign(textarea.style, {
    width: "20px", height: "20px", left: (event.clientX - rect.left - 10) + "px",
    top: (event.clientY - rect.top - 10) + "px", zIndex: "1000",
  });
  textarea.focus();
}
