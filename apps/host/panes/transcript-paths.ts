import { remember } from "../platform/remember.ts";
import { createHash } from "node:crypto";
import { closeSync, readSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import nodePath, { basename, dirname, relative, sep, type PlatformPath } from "node:path";
import { forgetDshRun, finishedDsh, retainDsh, isDshProcess, jobDsh, resolveDshTranscript, type DshTranscript } from "../agents/dsh/dsh.ts";
import { authorizedTranscript } from "../agents/common/transcript-store.ts";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../packages/protocol/opencode-session.ts";
import { agentGet, herdrSocketPath, paneProcessInfo, paneRead, sessionSnapshot, type ProcessInfo } from "../herdr/client.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { followServedThread } from "../approvals/codex.ts";
import { codexTranscriptPath, paneCodexHomePlaced, paneCodexProcess, rolloutThread } from "../agents/codex/codex.ts";
import { type Held, heldOpenPlatform, openHeldDirectory } from "../platform/held-open.ts";
import { processEnviron } from "../platform/process-env.ts";
import { qwenCommandEnvironment } from "../skills/qwen.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { recentProcessTable } from "../agents/common/agent-processes.ts";
import { storeRelative } from "../agents/common/held-transcript.ts";
import { isOmoProcess, omoProcessIdentity, omoSessionForPane, processInfo as omoPaneProcessInfo, withOmoDescendants, type ProcessInfo as OmoProcessInfo } from "../agents/omo/omo.ts";
import { processAlive } from "../platform/process-start.ts";
import { ompHeldOpen, ompPaneRoute, ompRouteOwns, ompRouteStore, ompRouteTranscript } from "../agents/omp/omp.ts";
import { forgetWindowsHeldFile } from "../platform/windows-held-file.ts";
import { opencodeDatabasePath, opencodeSessionId } from "../agents/opencode/opencode.ts";
import { PI_NPM_ENTRY, piTranscriptPath, unwrittenSession } from "../agents/pi/pi.ts";
import type { PiBranchSelection } from "../../../packages/protocol/pi-ask-bridge.ts";
import { resolveGrokSession } from "../agents/grok/grok-store.ts";
import { AgyUnavailable, agyCatalogOffThread } from "../agents/agy/agy.ts";
import { sameAgyStore, type AgyStore } from "../agents/agy/agy-store.ts";
import { agyShownStore, type AgyReading } from "../agents/agy/agy-windows-reading.ts";
import { discoverQwen, type QwenBinding } from "../agents/qwen/qwen.ts";
import { programName } from "../../../packages/hc/agent-identity.ts";
import { ConversationNotStarted, ConversationReadPending, ConversationUnavailable, openBound, readBound, type StreamSource } from "../agents/common/conversation-shared.ts";
import { hermesTranscriptForPane } from "../agents/hermes/hermes.ts";
import { isHermesForeground } from "../agents/hermes/hermes-process.ts";
import { isContextClear } from "../agents/common/transcript-records.ts";
import { opencodeStartScreenUnused } from "../agents/common/start-screen.ts";
import { commandTranscriptRecords, PI_EVIDENCE_TYPES, type CommandTranscriptRecord } from "./outcome.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { writtenSessions, rememberPaneRead, noteBinding, forgets, forgottenSince, type CommandTranscript, commandTranscripts } from "./transcript-state.ts";
import { windowStart, chunkDigests, sameOverlap } from "./transcript-stream.ts";
import { claudeTranscriptPath } from "../agents/claude/transcript-claude.ts";

export type KnownProcesses = ProcessInfo | null | undefined;

export async function paneRunsOmo(paneId: string, known?: KnownProcesses): Promise<boolean> {
  // pane.process_info wants `pane_id`; given `target` herdr answers for the
  // FOCUSED pane instead of erroring (live-verified 2026-09-21).
  // on Windows herdr names only the pane's shell, in a supplied list too: the OmO below it is added (withOmoDescendants)
  const supplied = known === undefined ? undefined : { process_info: known ?? undefined } as OmoProcessInfo;
  const info: { process_info?: { foreground_processes?: { pid?: unknown; argv?: unknown; cwd?: unknown }[] } | undefined } | null = supplied === undefined ? await omoPaneProcessInfo(paneId)
    : process.platform === "win32" && typeof known?.shell_pid === "number" ? withOmoDescendants(supplied, await recentProcessTable(), processAlive) : supplied;
  const home = userHome();
  return (info?.process_info?.foreground_processes ?? []).some((process) =>
    omoProcessIdentity({
      pid: typeof process.pid === "number" ? process.pid : -1,
      argv: Array.isArray(process.argv) ? process.argv.map(String) : undefined,
      cwd: typeof process.cwd === "string" && process.cwd ? process.cwd : undefined,
    }, "", home) !== null,
  );
}

/**
 * The script an agent's npm package runs as its `bin`, which bunx and npx start under bun or node: omp's is
 * dist/cli.js in @oh-my-pi/pi-coding-agent (18.13.2 package.json `bin`), whose name is not omp (#2280).
 */
const NPM_ENTRIES: Partial<Record<string, RegExp>> = {
  omp: /(^|[\\/])node_modules[\\/]@oh-my-pi[\\/]pi-coding-agent[\\/]dist[\\/]cli\.js$/i,
  // pi as its npm package runs it, and as gentle-shell runs its bundled pi (#4198)
  pi: PI_NPM_ENTRY,
};

/**
 * The agents whose own check reads the whole command, where a script's name alone does not tell. A Map: a program may
 * give its pane any agent name, `toString` too, and that must find no check here.
 */
const OWN_CHECKS = new Map<string, (entry: { argv?: readonly string[] | null; argv0?: string | null; name?: string | null }) => boolean>([
  ["omo", ({ argv }) => isOmoProcess(argv ?? [])],
  ["hermes", isHermesForeground],
]);

export function agentProcesses<T extends { argv?: readonly string[] | null; argv0?: string | null; name?: string | null }>(processes: readonly T[], agent: string): T[] {
  const native = processes.filter((entry) => programName(entry.argv?.[0] ?? entry.argv0 ?? entry.name ?? "") === agent);
  const ownCheck = OWN_CHECKS.get(agent);
  const interpreted = processes.filter((entry) => {
    if (ownCheck) return ownCheck(entry);
    const argv = entry.argv ?? [];
    const runtime = programName(argv[0] ?? "");
    return ["node", "bun", "python", "python3"].includes(runtime) && programName(argv[1] ?? "") === agent
      || ["node", "bun"].includes(runtime) && NPM_ENTRIES[agent]?.test(argv[1] ?? "") === true;
  });
  return [...native, ...interpreted.filter((entry) => !native.includes(entry))];
}

const JOB_DEPTH = 6;
const JOB_PROCESSES = 256;

/**
 * Whether the shell `shellPid` holds `agent` as a stopped job (Ctrl+Z): a process below the shell in state T. herdr
 * names only the foreground process group, the shell's own while a job is stopped, as after the agent's exit
 * (live-checked, herdr 0.9.5), so this reads Linux's /proc: the children of each thread of the shell and of each
 * process below it (JOB_DEPTH levels, JOB_PROCESSES processes, each once), and each one's state and command line.
 * Ctrl+Z stops the job's whole process group, so the agent itself is stopped even when a launcher (`npx opencode`,
 * `sh -c 'opencode; …'`) is the shell's child. `pid`, when known, is the agent process the pane was verified with:
 * only it counts, not another stopped copy of the agent, and it is followed up its parents to the shell instead, so
 * a shell with more processes than the walk reads still finds it. Without /proc (macOS), or a process gone
 * meanwhile, nothing is found.
 */
export async function stoppedAgentJob(shellPid: number, agent: string, { pid = null, proc = "/proc" }: { pid?: number | null; proc?: string } = {}): Promise<boolean> {
  /** `pid (comm) state ppid …`: the command name may itself hold ") ", the fields follow its last one */
  const stat = async (process: string): Promise<{ name: string; state: string; parent: string } | null> => {
    const text = await readFile(`${proc}/${process}/stat`, "utf8").catch(() => "");
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    if (open < 0 || close < open) return null;
    const [state = "", parent = ""] = text.slice(close + 2).split(" ");
    return { name: text.slice(open + 1, close), state, parent };
  };
  const isAgent = async (process: string, name: string): Promise<boolean> => {
    const argv = (await readFile(`${proc}/${process}/cmdline`, "utf8").catch(() => "")).split("\0").filter(Boolean);
    return programName(name) === agent || agentProcesses([{ argv, name }], agent).length > 0;
  };
  if (pid !== null) {
    const own = await stat(String(pid));
    if (own?.state !== "T" || !await isAgent(String(pid), own.name)) return false;
    let parent = own.parent;
    for (let depth = 0; depth < JOB_DEPTH; depth++) {
      if (parent === String(shellPid)) return true;
      const next = await stat(parent);
      if (next === null || next.parent === parent) return false;
      parent = next.parent;
    }
    return false;
  }
  const seen = new Set([String(shellPid)]);
  let level = [String(shellPid)];
  for (let depth = 0; depth < JOB_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const parent of level) {
      const threads = await readdir(`${proc}/${parent}/task`).catch(() => []);
      const lists = await Promise.all(threads.map((thread) => readFile(`${proc}/${parent}/task/${thread}/children`, "utf8").catch(() => "")));
      for (const child of lists.join(" ").split(/\s+/u).filter(Boolean)) {
        if (seen.has(child) || seen.size > JOB_PROCESSES) continue;
        seen.add(child);
        next.push(child);
        const found = await stat(child);
        if (found?.state === "T" && await isAgent(child, found.name)) return true;
      }
    }
    level = next;
  }
  return false;
}

export async function paneProcessRoots(paneId: string, agent: string | null | undefined): Promise<{
  omo: { agentDir: string | null; pluginDir: string | null; held: boolean } | null;
  environ: string[] | null;
  pid: number | null;
  cwd: string | null;
  processes?: ProcessInfo | undefined;
}> {
  const processes = await paneProcessInfo(paneId).catch(() => undefined);
  const home = userHome();
  const directory = (path: string | null): string | null => {
    try { return path && statSync(path).isDirectory() ? path : null; } catch { return null; }
  };
  const foreground = (processes?.foreground_processes ?? []).map((candidate) => ({
    pid: typeof candidate.pid === "number" ? candidate.pid : -1,
    argv: Array.isArray(candidate.argv) ? candidate.argv.map(String) : [],
    ...(typeof candidate.argv0 === "string" ? { argv0: candidate.argv0 } : {}),
    ...(typeof candidate.name === "string" ? { name: candidate.name } : {}),
    cwd: typeof candidate.cwd === "string" ? candidate.cwd : "",
  }));
  const matched = agent && ["claude", "codex", "omp", "pi", "opencode", "grok", "hermes", "agy"].includes(agent)
    ? agentProcesses(foreground, agent)[0] ?? null : null;
  let chosen: { process: (typeof foreground)[number]; identity: NonNullable<ReturnType<typeof omoProcessIdentity>> } | null = null;
  for (const process of foreground) {
    const identity = omoProcessIdentity(process, "", home);
    if (!identity || (chosen !== null && !identity.held)) continue;
    chosen = { process, identity };
    if (identity.held) break;
  }
  if (chosen !== null) {
    const { process, identity } = chosen;
    const agentDir = directory(identity.agentDir);
    const argv = process.argv.map((word) => word.replace(/\\/g, "/"));
    const extension = argv.find((word, index) => argv[index - 1] === "--extension" && /\/omo-ai\/plugin\/?$/.test(word));
    let pluginDir = directory(extension ? nodePath.resolve(process.cwd, extension) : null);
    if (!pluginDir) {
      const word = argv.find((word) => word.includes("/omo-ai/"));
      if (word) {
        try {
          const canonical = realpathSync(nodePath.resolve(process.cwd, word));
          const paths = nodePath.win32.isAbsolute(canonical) && !nodePath.posix.isAbsolute(canonical) ? nodePath.win32 : nodePath.posix;
          for (let parent = paths.dirname(canonical); parent !== paths.dirname(parent); parent = paths.dirname(parent)) {
            if (paths.basename(parent) === "omo-ai") {
              pluginDir = directory(paths.join(parent, "plugin"));
              break;
            }
          }
        } catch {}
      }
    }
    if (!pluginDir) {
      const executable = Bun.which("omo");
      if (executable) {
        try { pluginDir = directory(nodePath.join(nodePath.dirname(nodePath.dirname(realpathSync(executable))), "plugin")); }
        catch {}
      }
    }
    return { omo: { agentDir, pluginDir, held: identity.held }, environ: processEnviron(process.pid), pid: process.pid, cwd: process.cwd || null, ...(processes ? { processes } : {}) };
  }
  if (agent === "qwen" && !processes?.other_machine) {
    const owner = qwenForeground(foreground);
    if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
      const argv = foreground.find((entry) => entry.pid === owner.pid)?.argv ?? [];
      const environ = qwenCommandEnvironment(processEnviron(owner.pid), argv);
      return { omo: null, environ, pid: owner.pid, cwd: owner.cwd || null, ...(processes ? { processes } : {}) };
    }
  }
  return { omo: null, environ: matched ? processEnviron(matched.pid) : null, pid: matched?.pid ?? null, cwd: matched?.cwd || null,
    ...(processes ? { processes } : {}) };
}

/**
 * herdr labels an omo pane `pi` while it waits and `claude` while omo's claude-sdk child
 * runs, so the sidebar showed another agent's mark, and one that changed as omo worked.
 */
export async function labelOmoPanes(snapshot: SessionSnapshot): Promise<SessionSnapshot> {
  const candidates = snapshot.panes;
  const omo = new Set<string>();
  await Promise.all(candidates.map(async (pane) => { if (await paneRunsOmo(pane.pane_id)) omo.add(pane.pane_id); }));
  if (omo.size === 0) return snapshot;
  return {
    ...snapshot,
    panes: snapshot.panes.map((pane) => omo.has(pane.pane_id) ? { ...pane, agent: "omo" } : pane),
    agents: snapshot.agents.map((agent) => omo.has(agent.pane_id) ? { ...agent, agent: "omo" } : agent),
  };
}

/**
 * The store holding the omp session herdr reports, or null unless the path is a transcript
 * inside one of the user's own stores: ~/.omp/agent/sessions, or the one `omp --profile <name>`
 * keeps at ~/.omp/profiles/<name>/agent/sessions. A Windows PC reports it in its own form
 * (drive letter, backslashes).
 */
export function ompSessionStore(value: unknown, home: string, paths: PlatformPath = nodePath): string | null {
  if (typeof value !== "string" || !value.endsWith(".jsonl") || !paths.isAbsolute(value) || !paths.isAbsolute(home)) return null;
  const store = paths.join(home, ".omp", "agent", "sessions");
  if (storeRelative(store, value, paths)) return store;
  const profiles = paths.join(home, ".omp", "profiles");
  const parts = storeRelative(profiles, value, paths);
  if (!parts || parts.length < 4 || parts[1] !== "agent" || parts[2] !== "sessions") return null;
  return paths.join(profiles, parts[0]!, "agent", "sessions");
}

let betweenAuthorization: ((stage: "before" | "after") => void) | null = null;

export function betweenAuthorizationForTests(between: ((stage: "before" | "after") => void) | null): void {
  betweenAuthorization = between;
}

/**
 * An omp transcript as it was authorized (authorizedTranscript: the store's real root and the identity
 * of the very file opened there), with the identity of its blob store taken from those same objects,
 * never from its path walked again: the store root is opened as a directory without following a link
 * and held to be the root named; the path down to the transcript is opened component by component
 * through descriptors, no link followed, and must reach the file authorized; the blob store is then
 * opened beside the held root, by the root's own parent. So nothing swapped above the store, before or
 * after this, can lend another store's identity. Only where a directory can be held and opened through
 * (held-open.ts: Linux, macOS, Windows); elsewhere, and for a layout with no blob store, `blobs` is null
 * and no blob is read.
 */
export function ompAuthorizedTranscript(authorized: { path: string; root: string; identity: string }): { path: string; blobs: string | null } {
  return { path: authorized.path, blobs: heldOpenPlatform(process.platform) ? ompBlobIdentity(authorized) : null };
}

function ompBlobIdentity({ path, root, identity }: { path: string; root: string; identity: string }): string | null {
  const parts = relative(root, path).split(sep);
  // omp's managed store: <data>/sessions/<cwd>/<id>.jsonl, or a subagent's file a level below it
  if (basename(root) !== "sessions" || parts.length < 2 || parts.length > 3) return null;
  const held: Held[] = [];
  const keep = (entry: Held) => { held.push(entry); return entry; };
  try {
    // one descriptor of the agent data directory, opened once and held: the transcript and the blob store
    // are both reached from it, so a directory renamed or moved after this open moves neither
    // the trust boundary: the directory at the data directory's path when it is opened here is the one
    // trusted, as the user's own arrangement then (a process that can rename inside it runs as the user);
    // from this open on, nothing is reached by path again
    betweenAuthorization?.("before");
    const data = keep(openHeldDirectory(dirname(root)));
    if (!data.isAt(dirname(root))) return null;
    betweenAuthorization?.("after");
    let at = keep(data.open("sessions", "directory"));
    for (const [index, name] of parts.entries()) at = keep(at.open(name, index === parts.length - 1 ? "file" : "directory"));
    // the very file authorized, under this data directory's own sessions
    if (at.stat().identity !== identity) return null;
    return keep(data.open("blobs", "directory")).stat().identity;
  } catch { return null; } finally { for (const entry of held) entry.close(); }
}

/**
 * omp's transcript: herdr hands over the absolute path, accepted only inside the store the pane's
 * omp processes write to (omp.ts ompPaneRoute, from their own argv and environment), as a session
 * of the pane's directory; else the pane's omp process names it. Only where herdr shows no omp
 * process, and on Windows, where the candidate layout cannot authorize a reported path, is herdr's path held to the
 * user's own default and profile stores instead.
 * `identity`: the authorized file's exact dev:ino (authorizedTranscript), so later reads can be held to it.
 */
export async function ompTranscriptPath(paneId: string, cwd: string, known?: KnownProcesses): Promise<{ path: string; blobs: string | null; identity?: string }> {
  const began = forgets;
  const agent = await agentGet(paneId);
  const session = agent.agent_session;
  const path = session?.kind === "path" && typeof session.value === "string" ? session.value : null;
  const home = userHome();
  const windows = process.platform === "win32";
  const reportedStore = windows ? ompSessionStore(path, home) : null;
  let route = reportedStore !== null ? null : await ompPaneRoute(paneId, known);
  if (route === null && known != null && reportedStore === null) route = await ompPaneRoute(paneId);
  if (windows) {
    if (forgottenSince(paneId, began)) throw new ConversationUnavailable("no_session_path");
    if (route === null || route === "unproved") forgetWindowsHeldFile(paneId);
  }
  if (route === "unproved") throw new ConversationUnavailable("no_session_path");
  const store = windows ? reportedStore : route === null ? ompSessionStore(path, home) : path === null ? null : ompRouteStore(route, path);
  if (path !== null && store !== null) {
    // omp names its session file at start and writes it with the first answer
    const unwritten = unwrittenSession(path, store);
    if (unwritten !== null) throw new ConversationNotStarted(unwritten.id, "omp-transcript", unwritten.path);
    // the check above is lexical: a link out of the store is no transcript of this pane
    const inStore = authorizedTranscript(path, store);
    if (inStore !== null && (route === null || ompRouteOwns(route, inStore.path, cwd))) return { ...ompAuthorizedTranscript(inStore), identity: inStore.identity };
    if (route === null) throw new ConversationUnavailable("no_session_path");
  }
  if (route === null) throw new ConversationUnavailable("no_session_path");
  route = await ompHeldOpen(route, capabilities().agents === "reported");
  const held = ompRouteTranscript(route, cwd);
  if (held === null) throw new ConversationUnavailable("no_session_path");
  const authorized = authorizedTranscript(held, route.layout.sessions);
  if (windows && (!authorized || authorized.identity !== route.heldIdentityOf?.(held))) throw new ConversationUnavailable("no_session_path");
  return authorized === null ? { path: held, blobs: null } : { ...ompAuthorizedTranscript(authorized), identity: authorized.identity };
}

// Qwen can relaunch itself under Node with --expose-gc. The CLI child owns
// the session. Only accept the package entry in script position, never an argument.
export function qwenForeground(processes: ReadonlyArray<Pick<NonNullable<ProcessInfo["foreground_processes"]>[number], "pid" | "argv" | "cwd">>) {
  const launchers = agentProcesses(processes, "qwen");
  const entries = processes.filter(({ argv }) => {
    if (!argv || programName(argv[0] ?? "") !== "node") return false;
    const script = argv[argv[1] === "--expose-gc" ? 2 : 1];
    return script !== undefined && script.startsWith("/") && /\/node_modules\/@qwen-code\/qwen-code\/cli(?:-entry)?\.js$/u.test(script);
  });
  if (launchers.length > 1 || entries.length > 1) return null;
  const owner = entries[0] ?? launchers[0];
  if (typeof owner?.pid !== "number") return null;
  const parent = entries.length ? launchers[0] : undefined;
  if (parent && (typeof parent.pid !== "number" || parent.pid <= 0)) return null;
  return { pid: owner.pid, cwd: owner.cwd, parentPid: parent?.pid };
}

export type NativeTranscript =
  | ({ path: string; codexHome?: string; agy?: AgyStore | AgyReading; piAgentDir?: string | null; ompBlobs?: string | null;
    ompFile?: string | undefined;
    piFile?: string;
    piSelection?: PiBranchSelection | undefined;
    omoFile?: string;
    claudeFile?: string;
    /** the config dir its process proved to run in; absent where the server's stands in for it */
    claudeStore?: string;
    codexFile?: string; qwen?: QwenBinding } & (
    | { source: Exclude<StreamSource, "grok-transcript"> }
    | { source: "grok-transcript"; grokDatabase?: string }
  ))
  | { source: "opencode-transcript"; path: string; session: string }
  | { source: "hermes-transcript"; path: string; sessionId: string }
  | ({ source: "dsh-transcript" } & DshTranscript);

/**
 * The pane's foreground processes the dsh reader looks at: herdr names every process of the job, herdr-core
 * only its first, so there the dsh processes below it in the job join it (#3939), as for Claude (#3009).
 */
async function dshForeground(known: KnownProcesses): Promise<{ foreground_processes?: { pid?: number; argv?: unknown }[] } | null | undefined> {
  const front = known?.foreground_processes ?? [];
  const leader = front[0];
  if (capabilities().foreground !== "leader" || leader === undefined || typeof leader.pid !== "number") return known;
  if (front.some((entry) => Array.isArray(entry.argv) && isDshProcess(entry.argv))) return known;
  return { foreground_processes: [...front, ...await jobDsh(leader.pid)] };
}

/**
 * herdr's agent label follows the pane's foreground processes, so an omo pane reads as `pi` while it waits and
 * as `claude` while its claude-sdk child runs (live-verified 2026-09-21) — the
 * label alone cannot route omo. Its process tree takes precedence over the child
 * label: omo's own store is read only when omo is really running
 * in that pane, never on a matching cwd alone.
 */
export async function resolveTranscript(pane: HerdrPane, cwd: string, codexHome?: string, panes?: HerdrPane[], opencodeDb?: string, hermesHome?: string, grokHome?: string, known?: KnownProcesses, agyHistoryId?: string): Promise<NativeTranscript> {
  const paneId = pane.pane_id;
  const terminal = pane.terminal_id;
  if (pane.agent && pane.agent !== "dsh" && pane.agent !== "dsh-tui") forgetDshRun(terminal);
  let agent = resolveAgent(pane).agent ?? "";
  // herdr names no agent for this pane: a session report an earlier agent left behind says
  // nothing about what runs now, so the pane's processes are asked before it is followed.
  // A pane herdr does label is not asked: the lookup would cost every transcript lookup an RPC (and
  // a process-table read on Windows).
  if (!pane.agent) {
    const processInfo = known !== undefined ? known ?? undefined : await paneProcessInfo(paneId).catch(() => undefined);
    const foreground = processInfo?.foreground_processes ?? [];
    if (!foreground.some(p => Array.isArray(p.argv) && isDshProcess(p.argv))) {
      const finished = await finishedDsh(terminal, cwd, processInfo);
      if (finished) return { source: "dsh-transcript", ...finished };
    }
    if (foreground.some((process) => Array.isArray(process.argv) && isDshProcess(process.argv))) {
      agent = "dsh";
      if (known === undefined) known = processInfo ?? null;
    }
    else if (!processInfo?.other_machine && qwenForeground(foreground)) {
      agent = "qwen";
      if (known === undefined) known = processInfo ?? null;
    }
    else if (await paneCodexProcess(paneId, processInfo ?? null) !== null) agent = "codex";
  }
  if ((agent === "dsh" || agent === "dsh-tui") && known === undefined) known = (await paneProcessInfo(paneId).catch(() => undefined)) ?? null;
  // Classic herdr names the whole foreground job. Let Claude use this resolution's OmO probe
  // too. Keep `known` intact for the fallback below and fetch afresh on the post-read check.
  const probe = agent === "claude" && known === undefined && process.platform !== "win32" && capabilities().foreground === "job"
    ? (await paneProcessInfo(paneId).catch(() => undefined)) ?? null
    : known;
  if (await paneRunsOmo(paneId, probe)) {
    const found = await omoTranscriptPath(paneId, cwd, panes);
    return { source: "omo-transcript", path: found.path, ...(found.identity === undefined ? {} : { omoFile: found.identity }) };
  }
  // omp can change its own cwd without changing the pane's shell directory; its
  // session header names the one it runs in
  const sessionCwd = typeof pane.foreground_cwd === "string" && pane.foreground_cwd.length > 0 ? pane.foreground_cwd : cwd;
  try {
    if (agent === "dsh" || agent === "dsh-tui") {
      const front = await dshForeground(known);
      if (known?.shell_pid && front?.foreground_processes?.length === 1 && front.foreground_processes[0]?.pid === known.shell_pid) {
        const finished = await finishedDsh(terminal, cwd, known);
        if (finished) return { source: "dsh-transcript", ...finished };
      }
      const owner = front?.foreground_processes?.find(p => Array.isArray(p.argv) && isDshProcess(p.argv, true))?.pid;
      if (front?.foreground_processes?.length) forgetDshRun(terminal, owner);
      const binding = await resolveDshTranscript(front);
      if (owner) retainDsh(terminal, cwd, known?.shell_pid, binding, owner);
      return { source: "dsh-transcript", ...binding };
    }
    if (agent === "qwen") {
      const info = known === undefined ? await paneProcessInfo(paneId).catch(() => undefined) : known;
      if (info?.other_machine) throw new ConversationUnavailable("no_session_path");
      const owner = qwenForeground(info?.foreground_processes ?? []);
      const found = owner ? await discoverQwen({ pid: owner.pid, cwd: owner.cwd || sessionCwd, ...(owner.parentPid === undefined ? {} : { parentPid: owner.parentPid }) }) : null;
      if (found === null) throw new ConversationUnavailable("no_session_path");
      if (found.file === null) throw new ConversationNotStarted(`qwen:${found.owner}`, "qwen-transcript", found.path);
      return { source: "qwen-transcript", path: found.path, qwen: found };
    }
    if (agent === "grok") {
      const found = await resolveGrokSession(pane, grokHome);
      if (!found) throw new ConversationUnavailable("no_session_path");
      return { source: "grok-transcript", path: found.path, ...(found.grokDatabase ? { grokDatabase: found.grokDatabase } : {}) };
    }
    if (agent === "agy") {
      const found = await agyShownStore(pane);
      if (!found) throw new ConversationUnavailable("no_session_path");
      let transcriptExists: boolean;
      try { transcriptExists = !!statSync(found.path, { throwIfNoEntry: false }); }
      catch { throw new ConversationUnavailable("transcript_missing"); }
      if (!transcriptExists) {
        if (writtenSessions.has(`agy-transcript\0${found.path}`)) throw new ConversationUnavailable("transcript_missing");
        const catalog = await agyCatalogOffThread(found.path);
        // Step zero alone can also be an existing conversation whose ledger is gone. Keep a
        // greeting already shown for this session or its unused process, but never infer one.
        const firstTurn = pane.agent_status === "working" && catalog.indices.size === 1 && catalog.indices.has(0)
          && (agyHistoryId === `unwritten:${found.session}` || agyHistoryId === `unwritten:agy:${pane.pane_id}:${found.pid}:${found.started}`);
        if ((catalog.indices.size !== 0 && !firstTurn) || !sameAgyStore(found, await agyShownStore(pane))) throw new ConversationUnavailable("transcript_missing");
        throw new ConversationNotStarted(found.session, "agy-transcript", found.path);
      }
      return { source: "agy-transcript", path: found.path, agy: found };
    }
    if (agent === "codex") {
      const { home, placed } = await paneCodexHomePlaced(paneId, codexHome, known);
      const proofs = new Map<string, string>();
      const found = await codexTranscriptPath(paneId, cwd, home, panes, !placed, placed && !codexHome, proofs);
      if (!found) throw new ConversationUnavailable("no_session_path");
      const codexFile = proofs.get(found.path);
      return { source: "codex-transcript", path: found.path, codexHome: home, ...(codexFile === undefined ? {} : { codexFile }) };
    }
    if (agent === "claude") {
      const proofs = new Map<string, string>();
      let store: string | undefined;
      // On a missing, incomplete or misdirected reply, Claude still makes its own lookup.
      const processes = probe?.pane_id === paneId && probe.foreground_processes?.length ? probe : known;
      const path = await claudeTranscriptPath(paneId, [cwd, pane.foreground_cwd], undefined, processes, proofs, undefined, (dir) => { store = dir; });
      const claudeFile = proofs.get(path);
      return { source: "claude-transcript", path, ...(claudeFile === undefined ? {} : { claudeFile }), ...(store === undefined ? {} : { claudeStore: store }) };
    }
    if (agent === "omp") {
      const authorized = await ompTranscriptPath(paneId, sessionCwd, known);
      return { source: "omp-transcript", path: authorized.path, ompBlobs: authorized.blobs, ompFile: authorized.identity };
    }
    if (agent === "pi") {
      const found = await piTranscriptPath(paneId, undefined, {
        requireBranch: true, ...(known === undefined ? {} : { processInfo: known }),
      });
      if (found === null) throw new ConversationUnavailable("no_session_path");
      if ("unwritten" in found) throw new ConversationNotStarted(found.unwritten.id, "pi-transcript", found.unwritten.path);
      return { source: "pi-transcript", path: found.path, piAgentDir: found.agentDir, piFile: found.identity, piSelection: found.selection };
    }
    if (agent === "opencode") {
      const session = opencodeSessionId(pane);
      if (session === null) throw new ConversationUnavailable("no_session_id");
      // the session only last seen there, while the pane shows OpenCode's home screen (`/new` at rest): none (#5423). The
      // visible screen is read as it is: herdr-core reports no scroll geometry, and history scrolled into view never ends
      // in the home screen's empty composer
      if (pane.agent_session?.source === OPENCODE_LAST_SEEN_SOURCE) {
        const screen = await paneRead({ paneId: pane.pane_id, source: "visible", format: "text", timeoutMs: 2_000 }).then((read) => read.text, () => "");
        if (opencodeStartScreenUnused(screen)) throw new ConversationUnavailable("no_session_id");
      }
      const path = opencodeDb ?? opencodeDatabasePath();
      if (path === null) throw new ConversationUnavailable("no_session_path");
      return { source: "opencode-transcript", path, session };
    }
    if (agent === "hermes") {
      const resolved = await hermesTranscriptForPane(pane, cwd, hermesHome);
      return { source: "hermes-transcript", path: resolved.dbPath, sessionId: resolved.sessionId };
    }
    throw new ConversationUnavailable("no_recognized_transcript");
  } catch (error) {
    if (error instanceof AgyUnavailable) throw new ConversationUnavailable("transcript_missing");
    if (!(error instanceof ConversationUnavailable) || !(await paneRunsOmo(paneId, known))) throw error;
    const found = await omoTranscriptPath(paneId, cwd, panes);
    return { source: "omo-transcript", path: found.path, ...(found.identity === undefined ? {} : { omoFile: found.identity }) };
  }
}

async function omoTranscriptPath(paneId: string, cwd: string, panes?: HerdrPane[]): Promise<{ path: string; identity?: string }> {
  const session = await omoSessionForPane(paneId, cwd, panes ?? (await sessionSnapshot()).panes);
  if (session.pending !== null) throw new ConversationNotStarted(session.pending);
  if (!session.path) throw new ConversationUnavailable("no_session_path");
  return { path: session.path, ...(session.identity === undefined ? {} : { identity: session.identity }) };
}

export async function paneTranscript(paneId: string, codexHome?: string, snapshot?: SessionSnapshot, opencodeDb?: string, hermesHome?: string, grokHome?: string, known?: KnownProcesses, agyHistoryId?: string): Promise<NativeTranscript> {
  const socket = herdrSocketPath();
  const panes = (snapshot ?? await sessionSnapshot()).panes;
  const pane = panes.find((candidate) => candidate.pane_id === paneId);
  if (pane === undefined) throw new ConversationUnavailable("pane_not_found");
  if (typeof pane.cwd !== "string" || pane.cwd.length === 0) throw new ConversationUnavailable("no_recognized_transcript", undefined, pane.agent ? "agent_cwd_missing" : undefined);

  const resolved = noteBinding(paneId, await resolveTranscript(pane, pane.cwd, codexHome, panes, opencodeDb, hermesHome, grokHome, known, agyHistoryId));
  if (resolved.source === "codex-transcript") {
    const threadId = rolloutThread(resolved.path);
    if (threadId !== null && herdrSocketPath() === socket) followServedThread(paneId, threadId);
  }
  return resolved;
}
const REMEMBERED_BRANCHES = 8;

export async function readCommandTranscript(paneId: string, codexHome?: string, look: { snapshot?: SessionSnapshot | undefined; processes?: KnownProcesses | undefined } = {}): Promise<CommandTranscript | null> {
  const resolved = await paneTranscript(paneId, codexHome, look.snapshot, undefined, undefined, undefined, look.processes);
  const { source, path } = resolved;
  if (source !== "claude-transcript" && source !== "codex-transcript" && source !== "pi-transcript"
    && source !== "omp-transcript" && source !== "omo-transcript") return null;
  // one exact stat: a file the resolver itself authorized (omp, pi, omo) is the only one read, compared whole as
  // Windows' file indexes need; omp's answer for a file it could not authorize names none, and is not read.
  // The read below is held to this stat's exact file (#3398)
  const exact = statSync(path, { bigint: true });
  const authorized = resolved.source === "omp-transcript" ? resolved.ompFile : resolved.source === "pi-transcript" ? resolved.piFile
    : resolved.source === "omo-transcript" ? resolved.omoFile
    : resolved.source === "claude-transcript" ? resolved.claudeFile
    : resolved.source === "codex-transcript" ? resolved.codexFile : undefined;
  if ((authorized !== undefined || source === "omp-transcript") && authorized !== `${exact.dev}:${exact.ino}`) return null;
  const stat = { dev: exact.dev, ino: exact.ino, size: Number(exact.size), mtimeMs: Number(exact.mtimeNs) / 1e6 };
  const file = `${source}:${stat.dev}:${stat.ino}`;
  const selection = source === "pi-transcript" ? resolved.piSelection : undefined;
  const signature = `${source}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}\0${selection?.generation ?? ""}\0${selection?.leaf ?? ""}`;
  const cached = commandTranscripts.get(path);
  rememberPaneRead(paneId, path);
  if (cached?.signature === signature) return cached.answer;
  // Do not call transcriptStream here: building a cold pi index can read the entire file.
  // The same read supplies validation bytes AND new bytes, so their total stays in budget.
  // Every byte is read over (a short read gives up), so it need not be zeroed first.
  const start = windowStart(stat.size);
  const bytes = Buffer.allocUnsafe(stat.size - start);
  // read through the file the stat above named: another one swapped in for this open is no outcome (#3398)
  try {
    const read = readBound([[path, stat]], () => {
      const fd = openBound(path);
      try { return readSync(fd, bytes, 0, bytes.length, start); } finally { closeSync(fd); }
    });
    if (read !== bytes.length) return null;
  } catch (error) { if (error instanceof ConversationReadPending) return null; throw error; }
  let from = start;
  if (start > 0) {
    const newline = bytes.indexOf(0x0a);
    from += newline < 0 ? bytes.length : newline + 1;
  }
  const digests = chunkDigests(bytes);
  const append = cached?.file === file && stat.size > cached.end && start < cached.end
    && cached.partialStart >= from && sameOverlap(cached, start, bytes, digests);
  const readFrom = append ? cached.partialStart : from;
  const partialStart = Math.max(from, start + bytes.lastIndexOf(0x0a) + 1);
  const records = [
    ...(append ? cached.records.filter(record => record.offset >= from) : []),
    ...commandTranscriptRecords(bytes.subarray(readFrom - start, partialStart - start).toString("utf8"), readFrom),
  ];
  let current = [...records, ...commandTranscriptRecords(bytes.subarray(partialStart - start).toString("utf8"), partialStart)];
  const identity = append ? cached.identity : `${source}\0${path}\0${file}:${stat.size}:${stat.mtimeMs}`;
  let branch = "";
  let leaf: string | null = null;
  let branches = new Map<string, { id: string; offset: number }>();
  if (source === "pi-transcript") {
    const nodes = current.filter(record => typeof record.entry.id === "string");
    const byId = new Map(nodes.map((record, index) => [String(record.entry.id), { record, index }]));
    const active: CommandTranscriptRecord[] = [];
    const forks: CommandTranscriptRecord[] = [];
    let node = nodes.length ? byId.get(selection?.leaf ?? String(nodes[nodes.length - 1]!.entry.id)) : undefined;
    let rooted = false;
    while (node && byId.size === nodes.length) {
      const { record, index } = node;
      active.push(record);
      const parentId = record.entry.parentId;
      if (parentId === null) {
        forks.push(record); rooted = true; break;
      }
      if (nodes[index - 1]?.entry.id !== parentId) forks.push(record);
      const parent = typeof parentId === "string" ? byId.get(parentId) : undefined;
      if (!parent && typeof parentId === "string" && start > 0) { rooted = true; break; }
      if (!parent || parent.record.offset >= record.offset) break;
      node = parent;
    }
    current = rooted ? active.reverse() : [];
    leaf = rooted && current.length > 0 ? String(current.at(-1)!.entry.id) : null;
    if (append) branches = new Map(cached.branches);
    const resumed = rooted ? resumedBranch(branches, nodes, current) : null;
    const continued = resumed === null && append && cached.leaf !== null && cached.branch !== "unresolved" && rooted
      && runsOnFromCut(cached.leaf, current, forks, nodes[0]);
    branch = !rooted ? "unresolved" : resumed ?? (continued ? cached.branch
      : createHash("sha256").update(forks.map(({ entry }) => String(entry.id)).join("\0")).digest("hex"));
    if (branch !== "unresolved" && leaf !== null) {
      remember(branches, branch, { id: leaf, offset: current.at(-1)!.offset }, REMEMBERED_BRANCHES);
    }
  }
  const cleared = current.reduce((last, { entry }, index) => isContextClear(entry, source) ? index : last, 0);
  const answer = branch === "unresolved" ? null
    : { identity: `${identity}\0${branch}${selection ? `\0${selection.generation}` : ""}`, records: cleared > 0 ? current.slice(cleared) : current };
  remember(commandTranscripts, path, { signature, file, start, end: stat.size, digests, partialStart, records, identity, branch, leaf, answer, branches }, 4);
  return answer;
}

function resumedBranch(branches: ReadonlyMap<string, { id: string; offset: number }>, nodes: readonly CommandTranscriptRecord[], path: readonly CommandTranscriptRecord[]): string | null {
  const onPath = new Map(path.map((record) => [String(record.entry.id), record]));
  for (const [name, leaf] of branches) {
    const at = onPath.get(leaf.id);
    if (!at || at.offset !== leaf.offset) continue;
    const under = new Set([leaf.id]);
    const alone = nodes.every(({ entry, offset }) => {
      if (offset <= at.offset) return true;
      const id = String(entry.id);
      if (typeof entry.parentId === "string" && under.has(entry.parentId)) {
        under.add(id);
        return onPath.has(id);
      }
      return onPath.has(id) || !PI_EVIDENCE_TYPES.has(String(entry.type));
    });
    if (alone) return name;
  }
  return null;
}

function runsOnFromCut(leaf: string, path: readonly CommandTranscriptRecord[], forks: readonly CommandTranscriptRecord[], first: CommandTranscriptRecord | undefined): boolean {
  const head = path[0];
  return head !== undefined && head === first && head.entry.parentId === leaf && forks.every((fork) => fork === head);
}
