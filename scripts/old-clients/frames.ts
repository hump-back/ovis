import type { World } from "./world.ts";

/**
 * The messages of the WebSocket that the visit in the browser does not send, for each version that knows the word. The
 * plain terminal (`shell`) takes what is typed, so that nothing of it meets Claude Code's question.
 */
export const FRAMES: Record<string, (names: World["names"]) => Record<string, unknown>> = {
  "ping": () => ({ id: 1 }),
  "attach": ({ shell }) => ({ pane_id: shell, cols: 80, rows: 24, flow_control: "ack" }),
  "input": ({ shell }) => ({ pane_id: shell, text: "echo sheep" }),
  "keys": ({ shell }) => ({ pane_id: shell, keys: ["enter"] }),
  "insert": ({ shell }) => ({ id: 2, pane_id: shell, text: "wool" }),
  "secret": ({ shell }) => ({ id: 3, pane_id: shell, prompt: "Password:", secret: "made-up" }),
  "take-over": ({ shell }) => ({ pane_id: shell }),
  "pending-action": ({ claude }) => ({ id: 4, pane_id: claude, pending_id: "made-up", action: "discard" }),
  "task-lookup": ({ claude }) => ({ pane_id: claude, request_id: "made-up" }),
  "prompt-watch": ({ claude }) => ({ pane_id: claude, enabled: true }),
  "watch": ({ claude }) => ({ pane_id: claude, cols: 40, rows: 10 }),
  "unwatch": ({ claude }) => ({ pane_id: claude }),
};
