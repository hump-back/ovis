/** A TUI on `codex --remote` whose app server runs on this PC, started by hand or by a service, not by its launcher. */
import { realpathSync } from "node:fs";
import { socketListener } from "../../platform/unix-peer.ts";
import { codexAppServerSocket, optionValue } from "../../herdr-core/codex-executable.ts";
import { heldThreadIds } from "./codex-held-threads.ts";
import { loopbackAddress, loopbackListener } from "./codex-loopback-peer.ts";
import { codexProcessArgv } from "./tmux-terminal.ts";

const isRemote = (argv: readonly string[]) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote="));

/**
 * Where the conversation of these processes is: `local` without `--remote`; `here` when an app server that listens on the
 * address they name holds threads of this home loaded, so theirs is among them as among those of the daemon the TUIs of a
 * home share by default; else `elsewhere`. Such a server does not say which thread a TUI shows, and any number of TUIs may
 * be on it: only the screen tells, weighed against every thread loaded. Linux and macOS.
 */
export async function remoteServer(processes: readonly { argv?: string[] }[], home: string): Promise<"local" | "here" | "elsewhere"> {
  if (!processes.some(({ argv = [] }) => isRemote(argv))) return "local";
  const [endpoint, ...others] = new Set(processes.map(({ argv = [] }) => optionValue(argv, "--remote")));
  if (!endpoint || others.length > 0 || process.platform !== "linux" && process.platform !== "darwin") return "elsewhere";
  try {
    const listens = async (pid: number) => endpoint.startsWith("unix:///")
      ? await socketListener(realpathSync(endpoint.slice("unix://".length)), pid) !== null
      : process.platform === "linux" && loopbackAddress(endpoint) !== null && await loopbackListener(endpoint, pid) !== null;
    const writers = new Set([...await heldThreadIds(home) ?? []].flatMap(([, { pid, exec }]) => exec ? [] : [pid]));
    for (const pid of writers) if (codexAppServerSocket(codexProcessArgv(pid) ?? []) === endpoint && await listens(pid)) return "here";
  } catch {}
  return "elsewhere";
}
