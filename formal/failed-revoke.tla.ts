/**
 * Formal TLA-ts model of `DeviceRevocations.revoke` (`apps/host/services/access/device-revocations.ts`): one Revoke, whose
 * Revoke of a key (account-tombstones.json) and list without the row (devices.json) are two writes.
 *
 * Imports and drives the production class over the state it keeps, on one PC with a phone (a key) and a browser (a cookie,
 * no key). A person presses Revoke on either, and again; any write may fail; Ovis may stop before any write and start again
 * on what is on the disk.
 *
 * Verifies:
 * - `aRevokedDeviceStaysOut`: from the press on, the device gets in no more in that run, saved or not. One whose Revoke
 *   was answered as done gets in never again, nor does a phone whose Revoke is on the disk.
 * - `aFailedRevokeCanBeTriedAgain`: while a failed Revoke keeps the PC closed, a device it was for is still in the list.
 * - `aFinishedRevokeOpensThePc`: a Revoke answered as done leaves the PC closed only for another that is still unsaved.
 * - `theListAndTheRevokesAgree`: a device answered as done is off the list on the disk.
 *
 * Bounds: 2 devices, 3 troubles (a failed write or a stop) in all. Left out: Revoke all and its own file, account rows, the
 * PC's own account state, and the browser's row coming back after a stop before its one write landed, as nothing on the disk
 * knows of that press. `starts` drops a row with a Revoke of its key, as `DeviceRegistryLoad.finishInterruptedWrites` does.
 *
 * Traceability: `apps/host/services/access/device-revocations.ts`, `apps/host/services/access/device-registry-load.ts`
 */
import { DeviceRevocations } from "../apps/host/services/access/device-revocations.ts";

type Name = "phone" | "browser";
type Trouble = "none" | "fails-first" | "fails-second" | "stops-first" | "stops-second";
interface Row { readonly id: Name; readonly relay_public_key?: string; readonly created_at: string }
const NAMES: readonly Name[] = ["phone", "browser"];
const row = (id: Name): Row => id === "phone" ? { id, relay_public_key: "key", created_at: "1" } : { id, created_at: "1" };

/** the disk */
let list: Name[] = ["phone", "browser"];
let tombstoned = false;

/** pressed in this run, and answered as done in any */
const pressed = new Set<Name>();
const done = new Set<Name>();
let troubles = 0;

let up = true;
let trouble: Trouble = "none";
let writes = 0;

const holding = (names: readonly Name[]) => ({
  devices: names.map(row), gateClosedAt: "1", failedDenies: new Set<string>(), failedRows: new Set<string>(),
  unsavedRemovals: [] as { gone: Row[]; ids: string[] }[], denyProblem: null as string | null, revokeAllIntent: null, pending: null,
  revocations: new Map<string, Set<() => void>>(), unconfirmedFirstPairs: [], waitingForListedRestore: false,
});
let state = holding(list);

const write = (land: () => void): void => {
  writes += 1;
  const nth = writes === 1 ? "first" : "second";
  if (!up || trouble === `stops-${nth}`) { up = false; throw new Error("stopped"); }
  if (trouble === `fails-${nth}`) throw new Error("disk full");
  land();
};

const core = {
  error: null, joinedRows: null, pc: { raiseGen: () => {} },
  get failsClosed() { return state.denyProblem !== null; },
  revokeAllPending: () => false, assertWritable: () => {}, keepOutNodesOf: () => {},
  anyRow: (id: string) => state.devices.find((device) => device.id === id),
  tombstone: (rows: readonly Row[]) => { if (rows[0]?.relay_public_key !== undefined && !tombstoned) write(() => { tombstoned = true; }); },
  save: (devices: readonly Row[] = state.devices) => { write(() => { list = devices.map((device) => device.id); }); },
  removals: { dropWaiting: () => false, announceRemoval: () => {} }, pairing: { endPairing: () => {} }, listeners: { listedChanged: () => {} },
  accountRows: { closeAccountSessions: () => {}, recheckListedSessions: () => {} },
};
const open = (): DeviceRevocations => new DeviceRevocations(state as never, core as never);
let revocations = open();

/** as DeviceStoreCore.list: what the person can press Revoke on */
const listed = (): Name[] => [...state.devices.map((device) => device.id), ...state.unsavedRemovals.flatMap(({ gone }) => gone.map((device) => device.id))];

export const presses = (name: Name, kind: Trouble): void => {
  if (!up || !listed().includes(name) || (kind !== "none" && troubles >= 3)) return;
  pressed.add(name);
  trouble = kind;
  writes = 0;
  let answered = false;
  try { answered = revocations.revoke(name); } catch { /* the person is told it failed, or Ovis is gone */ }
  if (answered) done.add(name);
  if (kind !== "none") troubles += 1;
  trouble = "none";
  writes = 0;
};

export const starts = (): void => {
  if (up) return;
  up = true;
  pressed.clear();
  list = list.filter((name) => name !== "phone" || !tombstoned);
  state = holding(list);
  revocations = open();
};

export const stops = (): void => { if (up && troubles < 3) { troubles += 1; up = false; } };

/** as DeviceMatching and DeviceStoreCore.stale: nobody while the PC fails closed, and no row that failed or whose key is revoked */
const getsIn = (name: Name): boolean => up && state.denyProblem === null && state.devices.some((device) => device.id === name)
  && !state.failedRows.has(name) && !(name === "phone" && tombstoned);

export const aRevokedDeviceStaysOut = (): boolean => NAMES.every((name) => !getsIn(name) || !(pressed.has(name) || done.has(name)));
export const aFailedRevokeCanBeTriedAgain = (): boolean => !up || state.denyProblem === null || listed().some((name) => pressed.has(name) && !done.has(name));
export const aFinishedRevokeOpensThePc = (): boolean => !up || state.denyProblem === null || [...pressed].some((name) => !done.has(name));
export const theListAndTheRevokesAgree = (): boolean => [...done].every((name) => !list.includes(name));
