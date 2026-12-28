import type { Making } from "./calls.ts";

const json = (body: unknown, method = "POST"): RequestInit => ({ method, headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) });
const nowhere = "00000000-0000-4000-8000-000000000000";

/** Requests a shipped client makes without a function of its own: by the words of the route in its code, how it asks. */
export const OTHERS = async ({ names, need }: Making): Promise<Record<string, [address: string, init?: RequestInit]>> => {
  const claude = encodeURIComponent(names.claude);
  const output = encodeURIComponent(await need("output"));
  return {
    "fs/file": [`/api/fs/file?pane_id=${claude}&path=README.md`],
    "pane/conversation/tool-output": [`/api/pane/conversation/tool-output?pane_id=${claude}&ref=${output}`],
    "machines/events": ["/api/machines/events"],
    "machines/legacy-relay/": ["/api/machines/legacy-relay/made-up", { method: "DELETE", headers: { "x-herdr-machine": "1", "x-herdr-update": "1" } }],
    "connection-diagnostics": ["/api/connection-diagnostics", json({
      client_id: "11111111-2222-4333-8444-555555555555", target: "local", events: [{ seq: 1, at: 1_767_600_000_000, connection: 1, kind: "connect", socket_state: 0, visibility: "visible", online: true }],
    })],
    "audit": ["/api/audit"],
    "fonts": ["/api/fonts"],
    "ghostty-config": ["/api/ghostty-config"],
    "native-tasks": ["/api/native-tasks"],
    "delegations/cancel": ["/api/delegations/cancel", json({ id: "made-up" })],
    "account/status": ["/api/account/status?fresh=1"],
    "account/move": ["/api/account/move"],
    "account/relay-account": ["/api/account/relay-account", json({ account: nowhere, provider: "github" })],
    "account/one-press": ["/api/account/one-press", json({ account: nowhere })],
    "account/pc-proof": ["/api/account/pc-proof", json({})],
    "account/link": ["/api/account/link", json({ record: {} })],
    "account/enroll": ["/api/account/enroll", json({ account: nowhere, records: [], last: true, held: [] })],
    "account/records": ["/api/account/records", json({ records: [] })],
    "account/ssh-add": ["/api/account/ssh-add", json({ job_id: nowhere, server_id: "made-up" })],
  };
};

/** Routes a shipped client names that no recording has, and why. */
export const LEFT_OUT: Record<string, string> = {
  "access/tailscale/open": "opens an app on the PC",
  "access/tailscale/serve": "changes the PC's Tailscale",
  "runtime/move/install": "installs a program",
  "machines/relay/account": "the beginning of the addresses below it",
  "voice/transcribe": "today's host has no voice: `voice` in the recording says so",
};
