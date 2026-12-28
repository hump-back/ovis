import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readFileSync, readlinkSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { toolSummary } from "../common/transcript-records.ts";
import { trimOutput } from "../common/tool-output.ts";
import type { ConversationPart, ConversationTurn, PaneContext } from "../../../../packages/protocol/protocol.ts";
import { qwenOriginalAttachedPrompt, qwenPrompt, qwenRecord as record, qwenResult, qwenTextAttachment } from "../../../../next/agents/qwen/format.ts";
import { envEntry, processEnviron } from "../../platform/process-env.ts";
import { fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { authorizedTranscript } from "../common/transcript-store.ts";
import { ConversationUnavailable, type FileIdentity } from "../common/conversation-shared.ts";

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

type Tool = Extract<ConversationPart, { kind: "tool" }>;

/** A result record may contain several responses. The UUID and part index identify one output. */
export function qwenToolOutput(line: string, uuid: string, index: number): string | null {
  let entry: Record<string, unknown>;
  try { entry = record(JSON.parse(line)); } catch { return null; }
  if (entry.uuid !== uuid || entry.type !== "tool_result" || entry.isSidechain === true || entry.isMeta === true) return null;
  const parts = record(entry.message).parts;
  if (!Array.isArray(parts)) return null;
  const response = record(record(parts[index]).functionResponse);
  return response.response === undefined || typeof response.id !== "string" ? null : qwenResult(entry, response, response.id).text;
}

function finishTool(tool: Tool, entry: Record<string, unknown>, response: Record<string, unknown>, index: number): void {
  const { ok, text: output } = qwenResult(entry, response, tool.call_id!);
  tool.state = ok ? "ok" : "error";
  if (!ok) tool.error = true;
  if (typeof entry.uuid === "string" && /^[a-zA-Z0-9_-]{1,96}$/u.test(entry.uuid)) {
    trimOutput(tool, output, `qwen:${entry.uuid}:${index}`);
  } else tool.output = output;
}

export function parseQwenTranscript(text: string): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  const pending = new Map<string, { tool: Tool; turn: ConversationTurn }>();
  let attachment: ReturnType<typeof qwenTextAttachment>;
  for (const line of text.split("\n")) {
    if (!line) continue;
    let entry: Record<string, unknown>;
    try { entry = record(JSON.parse(line)); } catch { continue; }
    if (entry.isSidechain === true || entry.isMeta === true) continue;
    const ts = typeof entry.timestamp === "string" ? entry.timestamp : null;
    const attached = qwenTextAttachment(entry);
    if (attached !== undefined) {
      attachment = attached;
      continue;
    }
    if (entry.subtype === "rewind") attachment = undefined;
    const original = attachment && qwenOriginalAttachedPrompt(entry, attachment);
    const user = original ?? qwenPrompt(entry);
    if (user !== null) {
      const paths = original === undefined ? undefined : attachment?.paths;
      turns.push({
        role: "user", ts, parts: [{ kind: "text", text: user }],
        ...(paths?.length ? { attachments: paths } : {}),
      });
      attachment = undefined;
      continue;
    }
    const message = record(entry.message);
    if (!Array.isArray(message.parts)) continue;
    if (entry.type === "tool_result") {
      for (const [index, part] of message.parts.entries()) {
        const response = record(record(part).functionResponse);
        if (typeof response.id !== "string") continue;
        const owner = pending.get(response.id);
        if (!owner) continue;
        finishTool(owner.tool, entry, response, index);
        if (ts) owner.turn.end_ts = ts;
        pending.delete(response.id);
      }
      continue;
    }
    if (entry.type !== "assistant" || message.role !== "model") continue;
    const parts: ConversationPart[] = [];
    const calls: { id: string; tool: Tool }[] = [];
    let prose = "";
    const flush = () => {
      if (prose.trim()) parts.push({ kind: "text", text: prose.trim() });
      prose = "";
    };
    for (const item of message.parts) {
      const part = record(item);
      if (part.thought === true) continue;
      if (typeof part.text === "string") prose += part.text;
      const call = record(part.functionCall);
      if (typeof call.name !== "string" || typeof call.id !== "string" || !call.id) continue;
      flush();
      const args = record(call.args);
      const name = call.name === "run_shell_command" ? "shell" : call.name;
      const tool: Tool = {
        kind: "tool", name, call_id: call.id, state: "pending", summary: toolSummary(name, args),
        input: JSON.stringify(args), output: "",
      };
      parts.push(tool);
      calls.push({ id: call.id, tool });
    }
    flush();
    if (!parts.length) continue;
    const previous = turns.at(-1);
    let turn: ConversationTurn;
    if (previous?.role === "assistant") {
      previous.parts.push(...parts);
      if (ts) previous.end_ts = ts;
      turn = previous;
    } else {
      turn = { role: "assistant", ts, ...(ts === null ? {} : { end_ts: ts }), parts };
      turns.push(turn);
    }
    for (const { id, tool } of calls) pending.set(id, { tool, turn });
  }
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    let hasLaterTool = false;
    for (let index = turn.parts.length - 1; index >= 0; index--) {
      const part = turn.parts[index]!;
      if (part.kind === "tool") hasLaterTool = true;
      if (part.kind === "text" && hasLaterTool) part.phase = "commentary";
    }
  }
  return turns;
}

export interface QwenRewinds {
  ends: Map<string, number>;
  hidden: [number, number][];
  models: { start: number; model: string; context?: PaneContext }[];
  attachmentStarts: Map<number, number>;
  attachment?: { at: number; value: NonNullable<ReturnType<typeof qwenTextAttachment>> };
}

/** A rewind appends a marker whose parent is the last record retained by Qwen. */
export function followQwenRewind(state: QwenRewinds, line: Buffer, start: number, end: number): void {
  if (!line.includes('"uuid"')) return;
  let entry: Record<string, unknown>;
  try { entry = record(JSON.parse(line.toString("utf8"))); } catch { return; }
  if (typeof entry.uuid !== "string" || entry.isSidechain === true) return;
  if (entry.type === "system" && entry.subtype === "rewind") {
    const from = entry.parentUuid === null ? 0 : typeof entry.parentUuid === "string" ? state.ends.get(entry.parentUuid) : undefined;
    // Without the retained parent, the transcript cannot prove which turns survived.
    if (from === undefined) throw new ConversationUnavailable("branch_unreadable");
    if (from < start) {
      state.hidden.push([from, start]);
      while ((state.models.at(-1)?.start ?? -1) >= from) state.models.pop();
    }
  }
  // Link the separate @ record before the bounded page scanner selects
  // its first user record. A page may start on either side of that link.
  const attached = qwenTextAttachment(entry);
  if (attached !== undefined) state.attachment = { at: start, value: attached };
  else if (entry.type === "user" && state.attachment) {
    if (qwenOriginalAttachedPrompt(entry, state.attachment.value) !== undefined) {
      state.attachmentStarts.set(start, state.attachment.at);
    }
    delete state.attachment;
  } else if (entry.subtype === "rewind") delete state.attachment;
  // Qwen's context indicator uses the latest request's input tokens. Pair
  // promptTokenCount with the window recorded on that same assistant entry.
  if (entry.type === "assistant" && entry.isMeta !== true && record(entry.message).role === "model" && typeof entry.model === "string") {
    const model = entry.model.trim();
    const previous = state.models.at(-1);
    const { promptTokenCount: used } = record(entry.usageMetadata);
    const window = entry.contextWindowSize;
    const context = typeof used === "number" && Number.isSafeInteger(used) && used > 0
      && typeof window === "number" && Number.isSafeInteger(window) && window > 0 ? { used, window }
      : previous?.model === model && (window === undefined || window === previous.context?.window) ? previous.context : undefined;
    if (model !== "" && (previous?.model !== model || previous.context?.used !== context?.used || previous.context?.window !== context?.window)) {
      state.models.push({ start, model, ...(context && { context }) });
    }
  }
  state.ends.set(entry.uuid, end);
}
