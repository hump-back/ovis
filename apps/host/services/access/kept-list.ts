/**
 * The two files that together say whether a missing devices.json is a new PC or a lost list: devices.json itself, and the
 * note in account-pc.json that this PC keeps one (PcDoc.registry_written). The note is written after the list and never
 * before it, so a stop between the two leaves a list without its note, which the next start that reads the list writes,
 * and never a note without a list, which would tell a new PC that it lost one.
 */
export interface KeptListFiles {
  /** devices.json, whole; throws when the disk does not take it */
  writeList(): void;
  /** the note, once; one that does not land is no failure of the write it follows */
  note(): void;
}

/** `closed`: the list holds a device or a closed gate. An open and empty one is what a new PC has, and is not noted. */
export function writeKeptList(closed: boolean, files: KeptListFiles): void {
  files.writeList();
  if (closed) files.note();
}

/** What a start makes of the list it read. */
export function listIsLost(read: "missing" | "ok" | "bad", noted: boolean): boolean {
  return read === "missing" && noted;
}
