import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { qwenRecord as record } from "../../../../next/agents/qwen/format.ts";
import { envEntry, processEnviron } from "../../platform/process-env.ts";
import { fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { authorizedTranscript } from "../common/transcript-store.ts";
import type { FileIdentity } from "../common/conversation-shared.ts";

const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u;
const SIDECAR = ".runtime.json";
const SIDECAR_BYTES = 8192;
const DIRECTORY_ENTRIES = 20000;

export interface QwenBinding {
  path: string;
  file: FileIdentity;
  owner: string;
}
type QwenSession = QwenBinding | { path: string; file: null; owner: string };

export interface QwenProcess {
  pid: number;
  cwd: string;
  runtime: string;
  start: string;
  namespace: number;
}

function localQwenProcess(pid: number, cwd: string, parentPid?: number): QwenProcess | null {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const root = `/proc/${pid}`;
    const env = processEnviron(pid);
    if (env === null) return null;
    const configured = envEntry(env, "QWEN_RUNTIME_DIR") ?? envEntry(env, "QWEN_HOME");
    const home = envEntry(env, "HOME");
    const runtime = configured !== null ? resolve(cwd, configured) : home === null ? null : join(home, ".qwen");
    if (runtime === null || !isAbsolute(runtime)) return null;
    const stat = readFileSync(join(root, "stat"), "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/u);
    // Check the launcher relationship in the same stat read as the start token.
    if (parentPid !== undefined && fields[1] !== String(parentPid)) return null;
    const ticks = fields[19] ?? "";
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const namespace = readlinkSync(join(root, "ns/pid"));
    const id = /^pid:\[(\d+)\]$/u.exec(namespace)?.[1];
    if (fields[0] === "Z" || !/^\d+$/u.test(ticks) || !boot || id === undefined || namespace !== readlinkSync("/proc/self/ns/pid")) return null;
    return { pid, cwd, runtime, start: `${boot}:${ticks}`, namespace: Number(id) };
  } catch { return null; }
}

function readSidecar(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > SIDECAR_BYTES) return null;
    const buffer = Buffer.alloc(SIDECAR_BYTES + 1);
    const length = readSync(fd, buffer);
    if (length > SIDECAR_BYTES) return null;
    return JSON.parse(buffer.toString("utf8", 0, length)) as unknown;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Qwen's sidecar binds one interactive session to its PID, boot, PID namespace and work directory. */
export function qwenTranscript(process: QwenProcess): QwenSession | null {
  const { pid, cwd, runtime, start, namespace } = process;
  let directory: ReturnType<typeof opendirSync> | undefined;
  try {
    const projects = realpathSync(join(runtime, "projects"));
    const canonicalCwd = realpathSync(cwd);
    // Qwen's sanitizeCwd replaces each non-alphanumeric character with a dash.
    const project = cwd.replace(/[^a-zA-Z0-9]/g, "-");
    const chats = realpathSync(join(projects, project, "chats"));
    const subpath = relative(projects, chats);
    if (!subpath || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)) return null;
    directory = opendirSync(chats);
    let match: QwenSession | null = null;
    let count = 0;
    for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
      if (++count > DIRECTORY_ENTRIES) return null;
      if (!entry.isFile() || !entry.name.endsWith(SIDECAR)) continue;
      const session = entry.name.slice(0, -SIDECAR.length);
      if (!SESSION_ID.test(session)) continue;
      const runtime = record(readSidecar(join(chats, entry.name)));
      if (runtime.schema_version !== 1 || runtime.pid !== pid || runtime.proc_start !== start
        || runtime.pid_ns !== namespace || runtime.session_id !== session
        || typeof runtime.work_dir !== "string" || !isAbsolute(runtime.work_dir)) continue;
      let sessionCwd: string;
      try { sessionCwd = realpathSync(runtime.work_dir); } catch { continue; }
      if (sessionCwd !== canonicalCwd) continue;
      // Count both claims even if one has no transcript yet.
      if (match !== null) return null;
      const path = join(chats, `${session}.jsonl`);
      const owner = `${pid}:${start}:${namespace}:${session}`;
      const transcript = authorizedTranscript(path, chats);
      if (transcript === null) {
        // Qwen creates the runtime marker before the first prompt, and the
        // transcript only after it. A refused file is never an empty session.
        if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) return null;
        match = { path, file: null, owner };
        continue;
      }
      if (transcript.path !== path) return null;
      const [dev, ino] = transcript.identity.split(":");
      match = { path, file: { dev: BigInt(dev!), ino: BigInt(ino!) }, owner: `${owner}:${transcript.identity}` };
    }
    return match;
  } catch { return null; }
  finally { directory?.closeSync(); }
}

export function qwenTranscriptForProcess(pid: number, cwd: string, parentPid?: number): QwenSession | null {
  const process = localQwenProcess(pid, cwd, parentPid);
  return process === null ? null : qwenTranscript(process);
}

interface QwenOwner { pid: number; cwd: string; parentPid?: number }
export type QwenDiscoverOperation = FileOperation<"qwen-discover", QwenOwner, QwenSession | null>;

declare module "../../platform/file-pool.ts" {
  interface FileOperations { "qwen-discover": QwenDiscoverOperation }
}

const discovering = new Map<string, Promise<QwenSession | null>>();
/** Resolve the pane's own session on a file thread, including the process and sidecar checks. */
export function discoverQwen(owner: QwenOwner): Promise<QwenSession | null> {
  const key = JSON.stringify([owner.pid, owner.cwd, owner.parentPid]);
  const pending = discovering.get(key);
  if (pending) return pending;
  // Share concurrent reads only. A new read must still check who owns the file now.
  const answer = fileTask({ op: "qwen-discover", ...owner }).finally(() => discovering.delete(key));
  discovering.set(key, answer);
  return answer;
}
