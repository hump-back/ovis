/**
 * Formal TLA-ts model of `writeKeptList` and `listIsLost` (`apps/host/services/access/kept-list.ts`): devices.json, and the
 * note in account-pc.json that this PC keeps one.
 *
 * Imports and drives both production functions, on one PC. A person pairs devices, any write may fail, Ovis may stop
 * before any write and start again on what is on the disk, and devices.json may go at any moment and be put back.
 *
 * Verifies:
 * - `aNewPcIsNeverCalledLost`: a PC says its list is gone only if one with a closed gate was on its disk once.
 * - `aLostListOpensToNobody`: once the note of a list landed, no start without the list is open.
 * - `aNoteThatFailedIsMadeUp`: a start that read a closed list and could write has noted it.
 *
 * Bounds: 2 pairings, 2 losses and 3 troubles (a failed write or a stop) in all. Left out: a list lost between its own write
 * and the note, with no start in between that reads it, which looks like a new PC, as every lost list did before.
 *
 * Traceability: `apps/host/services/access/kept-list.ts`, `apps/host/services/access/device-store-core.ts` (`save`),
 * `apps/host/services/access/devices.ts` (constructor, `startOver`)
 */
import { listIsLost, writeKeptList } from "../apps/host/services/access/kept-list.ts";

type Trouble = "none" | "list-fails" | "note-fails" | "stops-before-list" | "stops-before-note";

/** the disk: null for no devices.json, else how many devices it holds, its gate closed */
let list: number | null = null;
let noted = false;
let everListed = false;

/** the process */
let up = true;
let gate = false;
let lost = false;
let devices = 0;
/** this start read a list and none of its writes failed */
let readAndWrote = false;

let pairings = 0;
let losses = 0;
let troubles = 0;

const save = (next: number, trouble: Trouble): void => writeKeptList(true, {
  writeList: () => {
    if (trouble === "stops-before-list") { up = false; throw new Error("stopped"); }
    if (trouble === "list-fails") throw new Error("disk full");
    list = next;
    everListed = true;
  },
  // as DeviceStoreCore.noteRegistry: once, and a failed one fails nothing
  note: () => {
    if (noted) return;
    if (trouble === "stops-before-note") up = false;
    else if (trouble !== "note-fails") noted = true;
  },
});

const meets = (trouble: Trouble): boolean => trouble === "none" || troubles < 3;
const count = (trouble: Trouble): void => { if (trouble !== "none") troubles += 1; };

export const pairs = (trouble: Trouble): void => {
  if (!up || lost || pairings >= 2 || !meets(trouble)) return;
  pairings += 1;
  count(trouble);
  try { save(devices + 1, trouble); } catch { return; }
  devices += 1;
  gate = true;
};

/** A person pairs at the PC while the list is gone. */
export const startsOver = (trouble: Trouble): void => {
  if (!up || !lost || list !== null || !meets(trouble)) return;
  count(trouble);
  try { save(0, trouble); } catch { return; }
  lost = false;
};

export const theListGoes = (): void => {
  if (list === null || losses >= 2) return;
  losses += 1;
  list = null;
};

export const theListIsPutBack = (): void => { if (list === null && everListed) list = 1; };

export const stops = (): void => { if (up && meets("stops-before-list")) { troubles += 1; up = false; } };

export const starts = (trouble: "none" | "note-fails"): void => {
  if (up || !meets(trouble)) return;
  count(trouble);
  up = true;
  lost = listIsLost(list === null ? "missing" : "ok", noted);
  gate = list !== null || lost;
  devices = list ?? 0;
  if (list !== null && !noted && trouble === "none") noted = true;
  readAndWrote = list !== null && trouble === "none";
};

export const aNewPcIsNeverCalledLost = (): boolean => !(noted || (up && lost)) || everListed;
export const aLostListOpensToNobody = (): boolean => !up || !noted || gate;
export const aNoteThatFailedIsMadeUp = (): boolean => !up || !readAndWrote || noted;
