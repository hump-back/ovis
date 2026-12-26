import { expect, test } from "bun:test";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { openPage } from "../lib/page.fixture.ts";
import type { settleWaitingSends, WaitingSend } from "../lib/sentWaiting.ts";
import { useHermesReplyWait } from "./useHermesReplyWait.ts";

const user: ConversationTurn = { role: "user", ts: null, parts: [{ kind: "text", text: "Question" }] };
const earlierReply: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "text", text: "Earlier" }] };
const reply: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "text", text: "Answer" }] };
const receipt = (): WaitingSend => ({ id: 1, pane: "pane", text: "Question", at: Date.now(), after: null });

function fixture() {
  const page = openPage();
  const matches: { current: ReturnType<typeof settleWaitingSends> } = { current: undefined };
  function View(props: { scope: string; enabled: boolean; loaded: boolean; sends: readonly WaitingSend[]; tail: ConversationTurn | undefined }) {
    return <p>{useHermesReplyWait({ ...props, matches }) ? "waiting" : "clear"}</p>;
  }
  const draw = async (sends: readonly WaitingSend[], tail?: ConversationTurn, enabled = true, scope = "pane", loaded = true) => {
    await page.render(<View scope={scope} enabled={enabled} loaded={loaded} sends={sends} tail={tail} />);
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

import { hasHermesTool, hermesToolDeadline, useHermesToolActivity, useHermesToolPanes } from "../lib/hermesToolActivity.ts";

test("Hermes tool progress bridges a missing status edge and clears on answer, expiry or unmount", async () => {
  const page = openPage();
  const now = Date.now();
  const tool: ConversationTurn = { role: "assistant", ts: new Date(now - 14_000).toISOString(),
    parts: [{kind: "tool", name: "terminal", summary: "check", input: "", output: "ok"}] };
  expect(hermesToolDeadline(tool, now)).toBe(now + 76_000);
  expect(hermesToolDeadline(tool, now + 35_000)).toBe(now + 76_000);
  expect(hermesToolDeadline(tool, now + 76_000)).toBe(0);
  expect(hermesToolDeadline(tool, now - 15_000)).toBe(0);
  expect(hermesToolDeadline(user, now)).toBe(0);
  function Chat({ tail }: { tail: ConversationTurn }) {
    return <p>{useHermesToolActivity("lab", "p", tail) ? "working" : "rest"}</p>;
  }
  function Badge() {
    const panes = useHermesToolPanes();
    return <div>{String(hasHermesTool(panes, "lab", "p"))}/{String(hasHermesTool(panes, "mac", "p"))}</div>;
  }
  try {
    await page.render(<><Badge/><Chat tail={tool}/></>);
    expect(page.container.textContent).toBe("true/falseworking");
    await page.render(<><Badge/><Chat tail={reply}/></>);
    expect(page.container.textContent).toBe("false/falserest");
    await page.render(<><Badge/><Chat tail={tool}/></>);
    await page.render(<><Badge/></>);
    expect(page.container.textContent).toBe("false/false");
  } finally { await page.close(); }
});

test("switching pane scope clears the old wait and never reopens it, even after remounting", async () => {
  const { page, draw } = fixture();
  const send = receipt();
  try {
    expect(await draw([send])).toBe("waiting");
    expect(await draw([send], undefined, true, "new pane")).toBe("clear");
    expect(await draw([send])).toBe("clear");
  } finally { await page.close(); }
  const remounted = fixture();
  try {
    expect(await remounted.draw([send])).toBe("clear");
  } finally { await remounted.page.close(); }
});

test("an unmatched send survives initial load of an older assistant turn and clears once a new reply arrives", async () => {
  const { page, draw } = fixture();
  try {
    const send = receipt();
    expect(await draw([send], undefined, true, "pane", false)).toBe("waiting");
    expect(await draw([send], earlierReply, true, "pane", true)).toBe("waiting");
    expect(await draw([send], reply, true, "pane", true)).toBe("clear");
  } finally { await page.close(); }
});

test("superseded pending receipts on initial render stay dismissed after remounting", async () => {
  const { page, draw } = fixture();
  const older = receipt();
  const newer: WaitingSend = { ...receipt(), id: 2 };
  try {
    expect(await draw([older, newer])).toBe("waiting");
    expect(await draw([older, newer], undefined, false)).toBe("clear");
  } finally { await page.close(); }
  const remounted = fixture();
  try {
    expect(await remounted.draw([older])).toBe("clear");
  } finally { await remounted.page.close(); }
});
