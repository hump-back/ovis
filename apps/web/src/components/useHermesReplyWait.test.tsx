import { expect, test } from "bun:test";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { openPage } from "../lib/page.fixture.ts";
import type { settleWaitingSends, WaitingSend } from "../lib/sentWaiting.ts";
import { useHermesReplyWait } from "./useHermesReplyWait.ts";

const user: ConversationTurn = { role: "user", ts: null, parts: [{ kind: "text", text: "Question" }] };
const reply: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "text", text: "Answer" }] };
const receipt = (): WaitingSend => ({ id: 1, pane: "pane", text: "Question", at: Date.now(), after: null });

function fixture() {
  const page = openPage();
  const matches: { current: ReturnType<typeof settleWaitingSends> } = { current: undefined };
  function View(props: { scope: string; enabled: boolean; sends: readonly WaitingSend[]; tail: ConversationTurn | undefined }) {
    return <p>{useHermesReplyWait({ ...props, matches }) ? "waiting" : "clear"}</p>;
  }
  const draw = async (sends: readonly WaitingSend[], tail?: ConversationTurn, enabled = true, scope = "pane") => {
    await page.render(<View scope={scope} enabled={enabled} sends={sends} tail={tail} />);
    return page.one("p").textContent;
  };
  return { page, draw, matches };
}

test("a confirmed send stays waiting as its bubble becomes a recorded user turn, until Herdr starts work", async () => {
  const { page, draw, matches } = fixture();
  try {
    const send = receipt();
    expect(await draw([])).toBe("clear");
    expect(await draw([send])).toBe("waiting");
    matches.current = new Map([[send, user]]);
    expect(await draw([send], user)).toBe("waiting");
    matches.current = undefined;
    expect(await draw([], structuredClone(user))).toBe("waiting");
    expect(await draw([], user, false)).toBe("clear");
    expect(await draw([], user)).toBe("clear");
  } finally { await page.close(); }
});

test("a reply that is already recorded, a stale receipt, and an unanswered bubble do not show a wait", async () => {
  const { page, draw, matches } = fixture();
  try {
    const send = receipt();
    matches.current = new Map([[send, user]]);
    expect(await draw([send], reply)).toBe("clear");
    matches.current = undefined;
    expect(await draw([{ ...send, id: 2, at: 0 }])).toBe("clear");
    expect(await draw([{ ...send, id: 3, unanswered: true }])).toBe("clear");
  } finally { await page.close(); }
});

test("switching pane scope clears the old wait and never reopens it", async () => {
  const { page, draw } = fixture();
  try {
    const send = receipt();
    expect(await draw([send])).toBe("waiting");
    expect(await draw([send], undefined, true, "new pane")).toBe("clear");
    expect(await draw([send])).toBe("clear");
  } finally { await page.close(); }
});
