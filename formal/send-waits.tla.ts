/**
 * Formal TLA-ts model of the wait of a message kept for a turn for its pane's terminal
 * (`apps/web/src/lib/wsSubmit.ts`, `untilInput` in `submit`).
 *
 * The PC takes such a message only from a page whose terminal takes input, and the page hears of that a moment after Chat
 * looks live. Drives the production `submit`, `resolveRequest` and `settleSubmits` over a real `SocketState`: the
 * terminal comes, goes, is attached anew, let go or lost, the box is edited, the conversation, the role and the
 * connection change, a liveness probe runs, and the wait's bound runs out, in any order.
 *
 * Verifies, for a press of Send:
 * - `neverTwice`: at most one frame leaves, whatever comes back.
 * - `neverBeforeTheTerminal`: it leaves while the terminal takes input, or at the end of the wait.
 * - `neverAfterALoss`: not once the page let the terminal go, lost it or only watched, also when it has it again.
 * - `neverAChangedMessage`: not once a message that waited was changed in the box.
 * - `neverElsewhere`: not to another conversation, on another connection, or from a page that only watches.
 * - `neverLeftWaiting`: nothing waits on once the terminal takes input, or once the message must not go.
 * - `aPressEnds`: the press is answered.
 *
 * Bounds: 1 press (the box sends one message at a time); the terminal comes twice and goes once, and is lost once; the role
 * changes twice; one probe.
 * Left out: the wait for the PC's feature list (`ws-submit-probe`), which events of the socket call `noteInputChange` and
 * `loseInput` (ws.submit.test.ts), what the PC does with the frame, and what counts as a change of the box
 * (`ComposerDraftStore.holds`, ComposerLease). An edit alone wakes nothing: it counts when the message would leave.
 *
 * Traceability: `apps/web/src/lib/wsSubmit.ts`, `apps/web/src/lib/wsState.ts`, `apps/web/src/lib/wsDispatch.ts`, `apps/web/src/lib/ws.ts`
 */
import type { OvisChannel } from "../packages/sdk/channel.ts";
import { SocketState, type AttachState, type SocketPorts } from "../apps/web/src/lib/wsState.ts";
import { DISCONNECTED, INPUT_WAIT_MS, resolveRequest, settleSubmits, submit } from "../apps/web/src/lib/wsSubmit.ts";

const PANE = "p1";

/** The wait's bound, run by `boundRunsOut`; no other timer fires here. */
let bound: (() => void) | null = null;
(globalThis as Record<string, unknown>)["window"] = {
  setTimeout: (run: () => void, ms: number) => { if (ms === INPUT_WAIT_MS) bound = run; return 1; },
};

const conn = new SocketState();
conn.socket = {} as OvisChannel;
conn.features = new Set(["submit", "input-ready", "pending-input"]);
conn.featuresKnown = true;
const attachment = (): AttachState => ({ cols: 80, rows: 24, keepSize: false, releaseSizeOwed: false, windowsFit: false, announcementOwed: false });
conn.attached.set(PANE, attachment());

let connected = true;
let probed: ((alive: boolean) => void) | null = null;
let probing = false;
let sameConversation = true;
let pressed = false;
let comings = 0, goings = 0, losses = 0, probes = 0, roles = 0;

/** The press under way: what has happened since it. */
let press: { waits: boolean; frames: number; lost: boolean; changed: boolean; late: boolean; elsewhere: boolean } | null = null;
let twice = false, early = false, afterLoss = false, changedWent = false, wentElsewhere = false;

const ports = {
  trace: { record: () => {} },
  connected: () => connected,
  rawSend: () => {
    if (press === null) return;
    press.frames++;
    if (press.frames > 1) twice = true;
    if (!press.waits) return;
    if (press.lost) afterLoss = true;
    else if (!conn.inputReady.has(PANE) && !press.late) early = true;
    if (press.changed) changedWent = true;
    if (press.elsewhere || conn.mode === "observe") wentElsewhere = true;
  },
  probe: () => {},
  probeSettled: async (socket: OvisChannel) => {
    if (probing) await new Promise<boolean>((resolve) => { probed = resolve; });
    return connected && conn.socket === socket;
  },
  canHoldMessages: () => false,
} as unknown as SocketPorts;

export const pressSend = (): void => {
  if (pressed || !connected || conn.mode === "observe" || !conn.attached.has(PANE)) return;
  pressed = true;
  const mine = { waits: !conn.inputReady.has(PANE), frames: 0, lost: false, changed: false, late: false, elsewhere: false };
  press = mine;
  sameConversation = true;
  void submit(conn, ports, PANE, "hello", "hello", false, "queue", undefined, false, undefined, undefined, false, false, undefined, undefined,
    { expectedTarget: undefined, current: () => sameConversation }, undefined, () => !mine.changed)!.then(() => { press = null; bound = null; });
};

export const terminalComes = (): void => {
  if (!connected || !conn.attached.has(PANE) || conn.inputReady.has(PANE) || comings >= 2) return;
  comings++;
  conn.inputReady.add(PANE);
  conn.noteInputChange();
};

/** The PC restarts its attachment, or the page attaches the pane anew for its size. */
export const terminalGoes = (): void => {
  if (!conn.inputReady.has(PANE) || goings >= 1) return;
  goings++;
  conn.inputReady.delete(PANE);
  conn.noteInputChange();
};

/** A detach, someone else in the pane, or its end. */
export const terminalLost = (detached: boolean): void => {
  if (!conn.attached.has(PANE) || losses >= 1) return;
  losses++;
  conn.inputReady.delete(PANE);
  if (detached) conn.attached.delete(PANE);
  if (press) press.lost = true;
  conn.loseInput(PANE);
};

export const attachAgain = (): void => {
  if (conn.attached.has(PANE)) return;
  conn.attached.set(PANE, attachment());
  conn.noteInputChange();
};

export const editTheMessage = (): void => { if (press && press.frames === 0) press.changed = true; };

export const conversationChanges = (): void => {
  if (!press || press.frames > 0) return;
  sameConversation = false;
  press.elsewhere = true;
};

export const roleChanges = (): void => {
  if (roles >= 2) return;
  roles++;
  conn.changeRole(conn.mode === "observe" ? "interact" : "observe");
  if (press && conn.mode === "observe") press.lost = true;
};

export const probeBegins = (): void => {
  if (probing || !connected || probes >= 1) return;
  probes++;
  probing = true;
};

/** @fair */
export const probeEnds = (): void => {
  if (!probing) return;
  probing = false;
  probed?.(true);
  probed = null;
};

export const connectionDrops = (): void => {
  if (!connected || !press) return;
  connected = false;
  probing = false;
  conn.socket = null;
  probed?.(false);
  probed = null;
  press.elsewhere = press.frames === 0;
  settleSubmits(conn, DISCONNECTED);
};

export const connectsAgain = (): void => {
  if (connected) return;
  connected = true;
  conn.socket = {} as OvisChannel;
  conn.inputReady.clear();
};

/** @fair */
export const boundRunsOut = (): void => {
  if (bound === null) return;
  const run = bound;
  bound = null;
  if (press) press.late = true;
  run();
};

/** The PC's answer, or the deadline of a request it left unanswered. @fair */
export const answered = (took: boolean): void => {
  const id = [...conn.submits.keys()][0];
  if (id !== undefined) resolveRequest(conn, ports, id, took ? { ok: true } : { ok: false, code: "input_not_ready", message: "The pane is not attached and ready" });
};

export const neverTwice = (): boolean => !twice;
export const neverBeforeTheTerminal = (): boolean => !early;
export const neverAfterALoss = (): boolean => !afterLoss;
export const neverAChangedMessage = (): boolean => !changedWent;
export const neverElsewhere = (): boolean => !wentElsewhere;
export const neverLeftWaiting = (): boolean => press === null || press.frames > 0 || probing
  || !(conn.inputReady.has(PANE) || press.late || press.lost || !connected || conn.mode === "observe");

const _noPress = (): boolean => press === null;
void _noPress;
/** @leadsTo _noPress */
export const aPressEnds = (): boolean => press !== null;
