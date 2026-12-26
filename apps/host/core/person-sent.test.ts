import { afterEach, expect, it, mock, spyOn } from "bun:test";

import * as herdr from "../herdr/client.ts";
import * as processStart from "../platform/process-start.ts";
import { markHostConnection, markSdkConnection } from "./connection-kinds.ts";
import type { SocketData } from "./connections.ts";
import { attachedQueue } from "./pending.fake.ts";

/** Whose message makes a worker's pane its person's again (worker-finish.ts): one a page sent, as soon as it is accepted. */

afterEach(() => { mock.restore(); });

function sender(mark: (data: SocketData) => unknown) {
  const sent: string[] = [];
  spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv: ["codex"] }] } as never);
  spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
  const queue = attachedQueue(() => ({ pane_id: "p", terminal_id: "t", agent: "codex", agent_status: "working" }), () => {});
  queue.delivery.pendingFrames.tasks.onPersonSent = (paneId) => { sent.push(paneId); };
  mark(queue.owner.data);
  const submit = async (extra: object = {}): Promise<string[]> => {
    await queue.delivery.pendingFrames.submit(queue.owner, { type: "submit", id: 1, pane_id: "p", text: "stop", payload: "stop", delivery: "queue", ...extra });
    return sent;
  };
  return submit;
}

it("is a page's, once it is taken", async () => {
  expect(await sender(() => {})()).toEqual(["p"]);
});

it("is none that was refused", async () => {
  expect(await sender(() => {})({ resend_id: "none" })).toEqual([]);
});

it.each([["the host's own task", markHostConnection], ["an agent's or a script's over the SDK", markSdkConnection]] as const)("is not %s", async (_whose, mark) => {
  expect(await sender(mark)()).toEqual([]);
});
