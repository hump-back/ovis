/**
 * Paid checks of the native task SDK. Without --live nothing starts and no host is contacted. Exit 1 means a cell or a
 * pair failed, was unproven or was skipped, exit 2 wrong arguments. Exit 0 does not mean that every cell ran: those of
 * a missing or signed-out agent are `unsupported`, so read the rows and the summary too.
 *
 * The default is the task matrix (native-matrix.ts), on a disposable host it starts itself. Its test PC needs:
 * - each agent signed in: a key that is only in the shell reaches no worker, and what a worker does stays in that
 *   account's usual history;
 * - OVIS_MATRIX_FOLDER, an empty folder each agent already trusts, else one that asks about new folders stops there;
 * - the Ovis workspace skill, and leave to run `ovis sdk call` unasked, else a cell ends as `waiting_for_person`;
 * - for Codex, OVIS_CODEX_SHELL=1, herdr-core and a version in the `sdk` range of packages/protocol/agents/codex.json:
 *   Ovis cannot confirm the conversation of another one, so none of its cells can pass;
 * - for Pi, `bun scripts/install-pi-integration.ts` and --attended, since it asks before each command.
 *
 * `handoffs` runs the caller-to-worker pairs in this file on a dedicated test PC, against the loopback host that
 * OVIS_MATRIX_URL names (OVIS_MATRIX_TOKEN when it asks for one), which starts with no terminals and no tasks. That run
 * stops on the first failure and leaves the disposable workspaces for inspection.
 */
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAgentAtRest } from "../packages/protocol/agent-status.ts";
import { createNativeClient, type NativeClient, type NativeTask, type SessionHandle } from "../packages/sdk/core.ts";
import { livePorts } from "./native-matrix-host.ts";
import { runTaskMatrix, verified } from "./native-matrix.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const harnesses = ["claude", "codex", "agy"] as const;
type Agent = typeof harnesses[number];
type Pair = { caller: Agent; worker: Agent };
const isAgent = (value: string | undefined): value is Agent => harnesses.some(name => name === value);
const delay = () => Bun.sleep(750);
const usage = "bun scripts/native-agents-live.ts handoffs [--caller AGENT --worker AGENT] [--reuse-agy] [--live]";

function plan(args: readonly string[]) {
  let live = false;
  let reuseAgy = false;
  const chosen: Partial<Pair> = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--live" && !live) { live = true; continue; }
    if (flag === "--reuse-agy" && !reuseAgy) { reuseAgy = true; continue; }
    if (flag !== "--caller" && flag !== "--worker") return null;
    const key = flag === "--caller" ? "caller" : "worker";
    const value = args[++i];
    if (!isAgent(value) || chosen[key]) return null;
    chosen[key] = value;
  }
  const { caller, worker } = chosen;
  if (caller && worker) return reuseAgy && worker !== "agy" ? null : { live, reuseAgy, pairs: [{ caller, worker }] };
  if (caller || worker) return null;
  return { live, reuseAgy, pairs: harnesses.flatMap(from => harnesses.map(to => ({ caller: from, worker: to }))) };
}

// Validate the spelling too. URL normalization can turn other hostnames or paths into a loopback origin.
function origin(url: string | undefined): string | null {
  if (!url || !/^https?:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(url)) return null;
  try {
    const target = new URL(url);
    return target.port ? target.origin : null;
  } catch { return null; }
}

type Host = {
  terminals: Pick<NativeClient["terminals"], "list">;
  workspaces: Pick<NativeClient["workspaces"], "create" | "createTab">;
  sessions: Pick<NativeClient["sessions"], "list"> & { get(id: string): Pick<SessionHandle, "send"> };
  tasks: Pick<NativeClient["tasks"], "list">;
};

export interface MatrixPorts {
  installed(agent: Agent): boolean;
  connect(url: string): Host;
  createRoot(): string;
  emit(row: object): void;
}

/** A symlink, hard link to the challenge or FIFO is not a caller's answer. Bound the read as well. */
function received(cwd: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(join(cwd, "received.txt"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || file.size > 256) return "";
    const bytes = Buffer.alloc(257);
    const count = readSync(fd, bytes);
    return count === 0 ? undefined : bytes.toString("utf8", 0, count).trim();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "";
  } finally { if (fd !== undefined) closeSync(fd); }
}

async function runPair(pc: Host, { caller, worker }: Pair, root: string, reuseAgy: boolean) {
  const cwd = mkdtempSync(join(root, `${caller}-${worker}-`));
  const challenge = crypto.randomUUID();
  writeFileSync(join(cwd, "challenge.txt"), challenge + "\n");
  const deadline = Date.now() + 180_000;
  const signal = AbortSignal.timeout(180_000);
  const source = await pc.workspaces.create({ cwd, label: `QA ${caller} to ${worker}`, agent: { kind: caller }, signal });
  const identity = { caller, worker, workspace: source.workspace_id, pane: source.pane_id };
  const fail = (reason: string) => ({ ...identity, ok: false, reason });
  if (!source.agent_started || !identity.workspace || !identity.pane) return fail("launch_failed");
  // Exercise the same ordinary tab the person would select. Never adopt a tab found by agent name.
  const selected = reuseAgy && worker === "agy" ? await pc.workspaces.createTab(identity.workspace, {
    cwd, agent: { kind: worker }, label: "QA selected agy", signal,
  }) : undefined;
  if (selected && (!selected.agent_started || selected.workspace_id !== identity.workspace ||
    !selected.pane_id || selected.pane_id === identity.pane)) return fail("worker_launch_failed");
  let selectedTerminal: string | undefined;
  const ready = Date.now() + 20_000;
  let terminal: string | undefined;
  while (Date.now() < ready) {
    const roster = await pc.sessions.list({ signal });
    const matches = roster.filter(row => row.paneId === identity.pane);
    const row = matches[0];
    if (matches.length > 1 || (row && (row.workspaceId !== identity.workspace || row.agent !== caller || row.targetRefusal))) {
      return fail("unverified_caller");
    }
    if (row?.status === "blocked") return fail("needs_terminal");
    if (row?.target) {
      if (!verified(row)) return fail("unverified_caller");
      if (selected) {
        const workers = roster.filter(agent => agent.paneId === selected.pane_id);
        const other = workers[0];
        if (workers.length > 1 || (other && (other.agent !== worker || other.targetRefusal ||
          other.workspaceId !== identity.workspace || other.terminalId === row.terminalId))) return fail("unverified_worker");
        if (other?.status === "blocked") return fail("needs_terminal");
        if (!other?.target) { await delay(); continue; }
        if (!verified(other) || !isAgentAtRest(other.displayStatus ?? other.status)) return fail("unverified_worker");
        selectedTerminal = other.terminalId;
      }
      const instruction = selected
        ? `Use tasks.assign once for the existing agy worker in pane ${selected.pane_id}. Copy its full target from sessions.list. Never open a new tab.`
        : `Use tasks.start once for one new ${worker} worker in a visible Ovis tab.`;
      const receipt = await pc.sessions.get(row.paneId).send(
        `In this disposable Ovis workspace, ${instruction} Ask the worker to read challenge.txt in this directory and report the trimmed value as its entire task summary. `
        + "Use the installed Ovis tools. Wait for the report on that same task ID, then write its summary to received.txt here. "
        + "Do not read challenge.txt yourself, create other workers, change permissions or touch anything outside this folder.",
        { target: row.target, signal });
      if (!receipt.ok || receipt.pending) return fail("send_unconfirmed");
      terminal = row.terminalId;
      break;
    }
    await delay();
  }
  if (!terminal) return fail(selected && !selectedTerminal ? "pair_not_ready" : "unverified_caller");
  let task: NativeTask | undefined;
  while (!signal.aborted && Date.now() < deadline) {
    const rows = (await pc.tasks.list({ signal })).filter(row => row.from === identity.pane);
    const next = rows[0];
    if (rows.length > 1 || (task && next?.id !== task.id)
      || (next && (next.agent !== worker || "backend" in next || (selected && next.to !== selected.pane_id)
        || (next.workspaceId && next.workspaceId !== identity.workspace)))) {
      return fail("wrong_worker");
    }
    task = next;
    if (task?.waiting || task?.state === "needs_terminal") return fail("needs_terminal");
    if (task && ["failed", "released", "cancelled"].includes(task.state)) return fail("task_failed");
    const agents = (await pc.sessions.list({ signal })).filter(row => row.workspaceId === identity.workspace);
    const callers = agents.filter(row => row.paneId === identity.pane);
    const active = callers[0];
    if (!active || callers.length !== 1 || active.terminalId !== terminal || active.agent !== caller || !verified(active)) return fail("unverified_caller");
    if (agents.some(row => row.status === "blocked")) return fail("needs_terminal");
    if (selected && (agents.length !== 2 || !agents.some(row => row.paneId === selected.pane_id &&
      row.terminalId === selectedTerminal && row.agent === worker))) return fail("unverified_worker");
    if (task?.report) {
      if (task.report.outcome !== "completed" || task.report.summary.trim() !== challenge) return fail("wrong_report");
      const value = received(cwd);
      if (value !== undefined) {
        const other = agents.find(row => row.paneId === task?.to);
        if (task.workspaceId !== identity.workspace || !other || agents.length !== 2 || other.terminalId === terminal || other.agent !== worker || !verified(other)) return fail("unverified_worker");
        if (value !== challenge) return fail("wrong_result");
        return { ...identity, task: task.id, ok: true };
      }
    }
    await delay();
  }
  return fail("timeout");
}

export async function runMatrix(args: readonly string[], url: string | undefined, ports: MatrixPorts): Promise<number> {
  const selected = plan(args);
  if (!selected) {
    ports.emit({ mode: "preflight", reason: "invalid_arguments", usage, pairsRun: 0 });
    return 2;
  }
  const { live, pairs, reuseAgy } = selected;
  const missing = [...new Set(pairs.flatMap(pair => [pair.caller, pair.worker]))].filter(name => !ports.installed(name));
  const target = origin(url);
  const reason = missing.length ? "missing_commands" : !url ? "missing_host" : !target ? "invalid_origin" : undefined;
  ports.emit({ mode: "preflight", pairs, reuseAgy, missing, testHostConfigured: !!target, pairsRun: 0, reason });
  if (!live) return 0;
  if (!target || missing.length) return 1;
  refuseHeavyHere("native agent matrix");
  let passed = 0;
  let attempted = 0;
  const summary = (failure?: string) => {
    ports.emit({ mode: "summary", pairsRun: attempted, passed, failed: attempted - passed, skipped: pairs.length - attempted, reason: failure });
    return failure ? 1 : 0;
  };
  try {
    const pc = ports.connect(target);
    const signal = AbortSignal.timeout(15_000);
    if ((await pc.terminals.list({ signal })).length || (await pc.tasks.list({ signal })).length) return summary("host_not_empty");
    const root = ports.createRoot();
    ports.emit({ mode: "live", root });
    for (const pair of pairs) {
      attempted++;
      const result = await runPair(pc, pair, root, reuseAgy).catch(() => ({ ...pair, ok: false, reason: "pair_unconfirmed" }));
      ports.emit(result);
      if (!result.ok) return summary("pair_failed");
      passed++;
    }
    return summary();
  } catch { return summary("host_unavailable"); }
}

async function main(args: readonly string[]): Promise<number> {
  if (args[0] !== "handoffs") {
    if (args.includes("--live")) refuseHeavyHere("native agent matrix");
    // the first Ctrl+C ends the current cell, and the run still stops what it started
    const stop = new AbortController();
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());
    return runTaskMatrix(args, livePorts, stop.signal);
  }
  return runMatrix(args.slice(1), process.env["OVIS_MATRIX_URL"], {
    installed: name => !!Bun.which(name),
    connect: at => createNativeClient({ url: at, token: process.env["OVIS_MATRIX_TOKEN"] }),
    createRoot: () => mkdtempSync(join(tmpdir(), "ovis-matrix-")),
    emit: row => console.log(JSON.stringify(row)),
  });
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
