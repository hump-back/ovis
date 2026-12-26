import { readlinkSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileReader, VERSION_WINDOW_BYTES } from "../common/agent-version.ts";
import { isAgyProcessName } from "./agy-store.ts";

/**
 * The version of the agy in front of a pane, by the processes its runtime names there. Agy's conversations record none,
 * but every agy writes a log of its own, which says its version in the first lines and is that process's standard
 * error. The log folder holds one for each agy of this PC, so the file is found through the process, never by its date.
 *
 * Null where that cannot be told, and outside Linux, where the link is not read. Only the command list asks: it stays
 * out of `versionReader`, whose versions the usage counts send for the agents docs/guide.md names, agy not among them.
 */
export function agyRunningVersion(processes: readonly { pid?: number | undefined; name?: string | undefined }[] | undefined): string | null {
  if (process.platform !== "linux") return null;
  const front = (processes ?? []).filter(({ name, pid }) => isAgyProcessName(name) && Number.isSafeInteger(pid));
  if (front.length !== 1) return null;
  try {
    // by its name first: a standard error that is a terminal must not be opened, let alone read
    const log = readlinkSync(`/proc/${front[0]!.pid}/fd/2`);
    if (basename(dirname(log)) !== "log" || !/^cli-[\w-]+\.log$/.test(basename(log))) return null;
    const head = new TextDecoder().decode(fileReader.read(log, 0, VERSION_WINDOW_BYTES));
    return /^I\d{4} .*\] Language server version: (\d+\.\d+\S*)$/m.exec(head)?.[1] ?? null;
  } catch { return null; }
}
