import { closeSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { fileTask, type FileOperation } from "./file-pool.ts";

/** A file somebody holds an exclusive lock on, with its change time (0 where that cannot be read). */
export interface LockedFile { readonly name: string; readonly changed: number }

const gone = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Windows refuses every read of a file another handle has locked, of an empty one too. The read takes no lock itself. */
function refusesRead(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    readSync(fd, Buffer.alloc(1), 0, 1, 0);
    return false;
  } catch { return true; }
  finally { closeSync(fd); }
}

/**
 * The files of a folder that are locked whole and exclusively (LockFileEx, which Rust's `File::try_lock` calls), not who
 * locked them. One that cannot be looked at counts, one that is gone does not. On Windows only: elsewhere a lock stops no read.
 */
export function windowsLockedFiles(folder: string, locked: (path: string) => boolean = refusesRead): LockedFile[] {
  let names: string[];
  try { names = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name); }
  catch (error) {
    if (gone(error)) return [];
    throw error;
  }
  return names.flatMap((name) => {
    try { return locked(join(folder, name)) ? [{ name, changed: lstatSync(join(folder, name)).ctimeMs }] : []; }
    catch (error) { return gone(error) ? [] : [{ name, changed: 0 }]; }
  });
}

export type WindowsLockedFilesOperation = FileOperation<"windows-locked-files", { readonly path: string }, LockedFile[]>;

declare module "./file-pool.ts" {
  interface FileOperations {
    "windows-locked-files": WindowsLockedFilesOperation;
  }
}

/** windowsLockedFiles on a file thread. A thread that is busy, fails or does not answer in time is no answer: null. */
export async function windowsLockedFilesAsync(folder: string): Promise<LockedFile[] | null> {
  return fileTask({ op: "windows-locked-files", path: folder }).catch(() => null);
}
