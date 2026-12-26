import { within } from "../outbox.ts";
import { fetch } from "../way.ts";

/** Answers that were asked for before what reads and draws a chat is here, by the address of the chat. */
const asked = new Map<string, Promise<unknown>>();
export const chatAt = (address: string, pane: string): string => `${address}/v1/panes/${encodeURIComponent(pane)}/chat`;

/** The page opens at this chat: its newest entries come beside the page's own parts and not after them. */
export function askAhead(address: string, pane: string): void {
  const at = chatAt(address, pane);
  asked.set(at, fetch(at, { signal: within(20_000) }).then((answer) => answer.ok ? answer.json() : null).catch(() => null));
}
/** What was asked for ahead, once; null where nothing came. */
export function askedAhead(at: string): Promise<unknown> | undefined {
  const answer = asked.get(at);
  asked.delete(at);
  return answer;
}
