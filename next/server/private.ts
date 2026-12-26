import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/** Writes a file that only its owner reads, whole or not at all. `lasts`: also through a power cut a moment later, for what nobody can make again. */
export function writePrivate(path: string, text: string, lasts = false): void {
  const beside = `${path}.${process.pid}.tmp`, file = openSync(beside, "w", 0o600);
  try {
    try {
      for (let left = Buffer.from(text); left.length;) left = left.subarray(writeSync(file, left));
      if (lasts) fsyncSync(file);
    } finally { closeSync(file); }
    renameSync(beside, path);
  } catch (error) { rmSync(beside, { force: true }); throw error; }
  if (!lasts || process.platform === "win32") return;
  const folder = openSync(dirname(path), "r");
  try { fsyncSync(folder); } catch { /* some file systems have no such thing */ } finally { closeSync(folder); }
}
