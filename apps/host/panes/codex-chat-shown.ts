import type { CodexChat } from "../dialogs/codex-side-chat.ts";
import { remember } from "../platform/remember.ts";

export interface ShownCodexChat { readonly terminal: string; readonly chat: CodexChat; readonly at: number }

/** Chat reads its page again every 10 s at the latest, so an older answer is on nobody's screen. */
const SHOWN_MS = 30_000;
const shown = new Map<string, ShownCodexChat>();

/** Which of the two the newest page read for this pane was, or null when it showed neither. */
export function noteCodexChat(paneId: string, terminal: string, chat: CodexChat | null): void {
  if (chat === null) shown.delete(paneId);
  else remember(shown, paneId, { terminal, chat, at: Date.now() }, 128);
}

/** What a message written now is meant for, taken as it comes: a page read after that says nothing about it. */
export function codexChatShown(paneId: string): ShownCodexChat | undefined {
  const last = shown.get(paneId);
  return last && Date.now() - last.at <= SHOWN_MS ? last : undefined;
}

/** The chat that names on this terminal; undefined where no recent page said, or it was another terminal's. */
export const codexChatOn = (last: ShownCodexChat | undefined, terminal: string | undefined): CodexChat | undefined =>
  last?.terminal === terminal ? last?.chat : undefined;
