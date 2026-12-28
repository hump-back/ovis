/** Which conversation a Codex pane on Windows shows when Codex's shared daemon, not the pane's own process, holds every thread. */
import { afterEach, beforeEach, describe, expect, it, type Mock, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as herdr from "../../herdr/client.ts";
import * as lockedFiles from "../../platform/windows-locked-files.ts";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import * as windows from "../../platform/windows-processes.ts";
import { codexTranscriptPath } from "./codex.ts";
import { codexDisplayRollout } from "./codex-display.ts";
import * as heldThreads from "./codex-held-threads.ts";

const first = "01a29d88-1555-70c2-afc5-970e569b830e";
const second = "01a29d90-2666-7a11-8c04-1b2c3d4e5f60";
const third = "01a29d99-3777-7b22-9d15-2c3d4e5f6071";
// numbers no process on the machine that runs the test has
const TUI = 2147483640, DAEMON = 2147483641, OTHER = 2147483642, EXEC = 2147483643, OTHER_TUI = 2147483644;
const platform = process.platform;
const answer = (what: string) => `The nightly report failed because the ${what} job started before the import had finished, so I moved it one hour later.`;

let home: string, cwd: string, screen: string;
let rows: windows.ProcessRow[];
/** who has each file open, by its name, a lock file locked; undefined when Windows does not answer */
let open: Map<string, number[]> | undefined;
let asked: string[][];
let users: Mock<typeof restartManager.windowsFileUsersAsync>;
let spies: { mockRestore(): void }[];

const filetime = (pid: number) => BigInt((rows.find((row) => row.pid === pid)?.started ?? 1) + 11_644_473_600_000) * 10_000n;
const answers = (paths: readonly string[]) => open === undefined ? null
  : [...new Set(paths.flatMap((path) => open!.get(path.split(/[\\/]/).at(-1)!) ?? []))].map((pid) => ({ pid, started: filetime(pid) }));
const lock = (id: string) => join(home, "thread-writer-locks", `${id}.lock`);
const rollout = (id: string) => join(home, "sessions", "2026", "12", "22", `rollout-2026-12-22T20-34-31-${id}.jsonl`);

interface Exchange { prompt: string; reply?: string; running?: true }
function thread(id: string, exchanges: Exchange[], { folder = cwd, loaded = true } = {}): void {
  const event = (payload: object) => ({ timestamp: "2026-12-22T12:00:00.000Z", type: "event_msg", payload });
  writeFileSync(rollout(id), [
    { timestamp: "2026-12-22T12:00:00.000Z", type: "session_meta", payload: { id, cwd: folder, source: "cli" } },
    ...exchanges.flatMap(({ prompt, reply, running }, at) => [
      event({ type: "task_started", turn_id: `${at}` }),
      event({ type: "item_completed", turn_id: `${at}`, item: { type: "UserMessage", content: [{ type: "text", text: prompt }] } }),
      { timestamp: "2026-12-22T12:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } },
      ...reply === undefined ? [] : [{ timestamp: "2026-12-22T12:00:01.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] } }],
      ...running ? [] : [event({ type: "task_complete", turn_id: `${at}`, last_agent_message: reply ?? null })],
    ]),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  using db = new Database(join(home, "state_5.sqlite"));
  db.query("DELETE FROM threads WHERE id = ?").run(id);
  db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli', ?)").run(id, rollout(id), folder, exchanges[0]?.prompt ?? "");
  if (!loaded) return;
  writeFileSync(lock(id), "");
  open!.set(`${id}.lock`, [DAEMON]);
}

/** The screen of Codex 0.179.0 on Windows (fixtures/codex-boxes-windows-80.txt), 100 columns wide. */
function drawn(exchanges: Exchange[], { bullet = "• ", footer = "  Worked for 4s • 3:35 PM" } = {}): string {
  const wrapped = (mark: string, text: string) => text.split("\n").flatMap((line) => line.match(/.{1,96}(?:\s|$)/gu) ?? [""])
    .map((line, at) => (at === 0 ? mark : line.trim() === "" ? "" : "  ") + line.trimEnd());
  return ["  >_ OpenAI Codex (v0.179.0)", "     C:\\work", "", "",
    ...exchanges.flatMap(({ prompt, reply }) => [...wrapped("› ", prompt), "", "", ...reply === undefined ? [] : [...wrapped(bullet, reply), "", ...footer === "" ? [] : [footer], "", ""]]),
    "› Ask Codex to do anything", "", "  stub default · C:\\work", "  ← for agents · ? for shortcuts"].join("\n");
}

/** What is left in view of a turn once its question has scrolled away, before Codex draws the row below it. */
const scrolled = (exchange: Exchange): string => { const text = drawn([exchange], { footer: "" }); return text.slice(text.indexOf("• ")); };

const pane = { pane_id: "t1", terminal_id: "t1", workspace_id: "w1", tab_id: "w1:1", agent: "codex", agent_status: "idle", focused: false, revision: 0 } as HerdrPane;
async function shown(): Promise<string | null> {
  const found = await codexTranscriptPath("t1", cwd, home, [{ ...pane, cwd }]);
  return found?.path ?? null;
}

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-win-loaded-")));
  home = join(root, "codex");
  cwd = join(root, "work");
  for (const folder of [cwd, join(home, "thread-writer-locks"), join(home, "sessions", "2026", "12", "22")]) mkdirSync(folder, { recursive: true });
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, first_user_message TEXT)");
  db.close();
  rows = [
    { pid: TUI, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe", started: 1000 },
    { pid: DAEMON, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe app-server --listen unix:// --managed-daemon", started: 2000 },
    { pid: OTHER, parent: 1, path: "C:\\tools\\backup.exe", commandLine: "backup.exe", started: 3000 },
    { pid: EXEC, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe exec resume", started: 4000 },
    { pid: OTHER_TUI, parent: 1, path: "C:\\codex\\codex.exe", commandLine: "codex.exe -c model=o3", started: 5000 },
  ];
  open = new Map([["state_5.sqlite", [TUI, DAEMON]]]);
  asked = [];
  const codex = { pid: TUI, name: "codex.exe", argv: ["C:\\codex\\codex.exe"] };
  spies = [
    spyOn(herdr, "agentGet").mockImplementation(async () => ({ ...pane, cwd })),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "t1", foreground_processes: [codex] })),
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ ...pane, text: screen, format: "text", source: "recent", truncated: false }) as Awaited<ReturnType<typeof herdr.paneRead>>),
    spyOn(windows, "tryWindowsProcessTable").mockImplementation(async () => rows.map((row) => ({ ...row }))),
    spyOn(windows, "windowsProcessStarted").mockImplementation((pid) => rows.find((row) => row.pid === pid)?.started),
    users = spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(async (paths) => { asked.push([...paths]); return answers(paths); }),
    // the machine that runs the test refuses no read of a locked file: one somebody has open here is locked
    spyOn(lockedFiles, "windowsLockedFilesAsync").mockImplementation(async (folder) => open === undefined ? null
      : lockedFiles.windowsLockedFiles(folder, (path) => (open!.get(path.split(/[\\/]/).at(-1)!) ?? []).length > 0)),
  ];
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  windows.forgetWindowsProcessTable();
  for (const spy of spies) spy.mockRestore();
  rmSync(join(home, ".."), { recursive: true, force: true });
});

describe("a pane on the shared daemon, two threads of one folder loaded", () => {
  const mine: Exchange = { prompt: "Why did the nightly report fail?", reply: answer("export") };
  const theirs: Exchange = { prompt: "Why did the weekly report fail?", reply: answer("backup") };
  beforeEach(() => {
    thread(first, [mine]);
    thread(second, [theirs]);
  });

  it("shows the one its screen shows, though their last replies differ in one word", async () => {
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    screen = drawn([theirs]);
    expect(await shown()).toBe(rollout(second));
  });

  it("says it cannot tell when both gave the same reply", async () => {
    thread(second, [mine]);
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("follows a thread switched inside Codex, and shows none for a new one", async () => {
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    // the picker draws the other conversation again below its own header
    screen = `${drawn([mine])}\n${drawn([theirs])}`;
    expect(await shown()).toBe(rollout(second));
    // /new: the daemon still has both, and this one said nothing yet
    screen = `${drawn([mine])}\n${drawn([])}`;
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell for a short reply", async () => {
    thread(first, [{ prompt: "Fix the typo", reply: "Done." }]);
    thread(second, [{ prompt: "Fix the other typo", reply: "Done." }]);
    screen = drawn([{ prompt: "Fix the typo", reply: "Done." }]);
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell when a thread of another folder gave the same reply", async () => {
    thread(third, [mine], { folder: "/elsewhere" });
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("says it cannot tell when Windows does not answer", async () => {
    screen = drawn([mine]);
    open = undefined;
    expect(await shown()).toBeNull();
  });

  it("does not wait for a turn a killed Codex left unfinished", async () => {
    thread(third, [{ prompt: "Rename the folder", running: true }]);
    screen = scrolled(mine);
    expect(await shown(), "the one at work may show an answer it has not written yet").toBeNull();
    open!.set(`${third}.lock`, []);
    expect(await shown()).toBe(rollout(first));
  });

  it("still waits for a turn another Codex runs", async () => {
    thread(second, [theirs, { prompt: "And now?", running: true }]);
    open!.set(`${second}.lock`, []);
    screen = drawn([mine]);
    expect(await shown(), "left by a crash").toBe(rollout(first));
    // the same file, locked again: Codex takes a lock file that is there without changing its time
    open!.set(`${second}.lock`, [OTHER_TUI]);
    screen = drawn([{ ...mine, reply: `${mine.reply} It runs at five now.` }]);
    expect(await shown()).toBeNull();
  });

  it("shows it beside a tab of another folder, and beside one at work there only by its question", async () => {
    const reply = "Three mails are left: the invoice of the printer, the holiday plan, and the reminder of the library.";
    thread(third, [{ prompt: "Which mails are left?", reply }], { folder: "/elsewhere" });
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
    thread(third, [{ prompt: "Which mails are left?", reply }, { prompt: "And now?", running: true }], { folder: "/elsewhere" });
    expect(await shown()).toBe(rollout(first));
    screen = scrolled(mine);
    expect(await shown(), "its question is not in view").toBeNull();
    screen = drawn([mine]);
    thread(third, [{ prompt: "Which mails are left?", reply }, { prompt: mine.prompt, running: true }], { folder: "/elsewhere" });
    expect(await shown(), "asked the same").toBeNull();
  });

  it("says it cannot tell when a tab at work that was asked the same long ago outgrows the 1 MiB read of it meanwhile", async () => {
    const write = (between: number) => {
      thread(third, [{ prompt: mine.prompt, reply: "It did not fail." }, { prompt: "Read it all", reply: "x".repeat(between) }, { prompt: "And now?", running: true }], { folder: "/elsewhere" });
      return statSync(rollout(third)).size;
    };
    // the reply is written twice, so this leaves the file 200 bytes or so short of it
    write(Math.floor((1024 * 1024 - write(0)) / 2) - 100);
    const scan = heldThreads.scanSaid;
    using _busy = spyOn(heldThreads, "scanSaid").mockImplementation((path, upTo) => { if (path === rollout(third)) appendFileSync(path, `${JSON.stringify({ type: "response_item", payload: { type: "reasoning", text: "x".repeat(4000) } })}\n`); return scan(path, upTo); });
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("shows a tab's conversation while a codex exec runs beside it, however many do", async () => {
    screen = drawn([mine]);
    thread(third, [{ prompt: "Count the files", running: true }], { folder: "/elsewhere" });
    open!.set(`${third}.lock`, [EXEC]);
    expect(await shown(), "one in another folder").toBe(rollout(first));
    thread(third, [{ prompt: "Count the files", running: true }]);
    open!.set(`${third}.lock`, [EXEC]);
    expect(await shown(), "one in this folder").toBe(rollout(first));
    for (let at = 0; at < 40; at++) {
      const run = third.replace(/..$/, `${at + 10}`);
      thread(run, [{ prompt: `Count to ${at}`, running: true }], { folder: "/elsewhere" });
      open!.set(`${run}.lock`, [EXEC]);
    }
    expect(await shown(), "forty more").toBe(rollout(first));
  });

  it("takes a thread another Codex of this home has, as on Linux and macOS: only the screen says whose it is", async () => {
    open!.set(`${first}.lock`, [OTHER_TUI]);
    screen = drawn([mine]);
    expect(await shown()).toBe(rollout(first));
  });

  describe("told apart from a codex exec run", () => {
    const exec = async (id = first) => (await heldThreads.heldThreadIds(home))?.get(id)?.exec;
    const row = (pid: number) => rows.find((entry) => entry.pid === pid)!;
    const table = (change: () => void) => { change(); windows.forgetWindowsProcessTable(); asked = []; };

    it("is a run's only when nobody else may have it", async () => {
      open!.set(`${first}.lock`, [EXEC]);
      expect(await exec()).toBe(true);
      open!.set(`${second}.lock`, [EXEC, OTHER]);
      expect(await exec(second)).toBe(false);
    });

    it("is asked about in one question while no run has any, and in none without a run", async () => {
      expect(await exec()).toBe(false);
      expect(asked.map((paths) => paths.sort())).toEqual([[lock(first), lock(second)]]);
      table(() => { row(EXEC).commandLine = "codex.exe"; });
      expect(await exec()).toBe(false);
      expect(asked).toEqual([]);
    });

    it("is asked about once while its lock and all who have it stay", async () => {
      open!.set(`${first}.lock`, [EXEC]);
      expect([await exec(), await exec(second)]).toEqual([true, false]);
      expect(asked).toHaveLength(3);
      asked = [];
      expect([await exec(), await exec(second)]).toEqual([true, false]);
      expect(asked).toEqual([]);
      thread(third, [{ prompt: "And this?", running: true }]);
      expect(await exec(third)).toBe(false);
      expect(asked, "the new one only").toEqual([[lock(third)]]);
      // a killed run leaves its file, and Codex locks that same file again without a change to it
      table(() => { rows = rows.filter(({ pid }) => pid !== EXEC); rows.push({ ...row(OTHER_TUI), pid: EXEC + 9, commandLine: "codex.exe exec another", started: 9000 }); });
      open!.set(`${first}.lock`, [OTHER_TUI]);
      expect(await exec()).toBe(false);
      expect(asked).toEqual([[lock(first)]]);
    });

    it("is not told for the time a run that began after the process table was read is not in it", async () => {
      open!.set(`${first}.lock`, [EXEC + 1]);
      expect(await exec()).toBe(false);
      table(() => { rows.push({ ...row(EXEC), pid: EXEC + 1, started: 5000 }); });
      expect(await exec()).toBe(true);
    });

    it("tells nothing when Windows does not say who has a lock, or what runs", async () => {
      open!.set(`${first}.lock`, [EXEC]);
      screen = drawn([mine]);
      users.mockImplementation(async (paths) => paths.length > 1 ? [{ pid: EXEC, started: filetime(EXEC) }] : null);
      expect(await heldThreads.heldThreadIds(home), "one lock").toBeNull();
      expect(await shown()).toBeNull();
      users.mockImplementation(async () => null);
      expect(await heldThreads.heldThreadIds(home), "all of them").toBeNull();
      table(() => { rows = []; });
      expect(await heldThreads.heldThreadIds(home), "no process table").toBeNull();
    });

    it.each([[1000, 1], [2500, 2]])("answers within 4 s or not at all, and goes on from there the next time: %i ms a question, %i runs", async (ms, runs) => {
      for (let at = 0; at < 38; at++) thread(third.replace(/..$/, `${at + 10}`), [{ prompt: `Count to ${at}`, running: true }]);
      for (const id of [first, third.replace(/..$/, "47")].slice(0, runs)) open!.set(`${id}.lock`, [EXEC]);
      let clock = 1_000_000;
      using _now = spyOn(Date, "now").mockImplementation(() => clock);
      users.mockImplementation(async (paths) => { asked.push([...paths]); clock += ms; return answers(paths); });
      let looks = 0, held: Awaited<ReturnType<typeof heldThreads.heldThreadIds>> = null;
      for (; held === null && looks < 20; looks++) {
        const began = clock;
        held = await heldThreads.heldThreadIds(home);
        expect(clock - began, "of two questions at a time, none is begun after 4 s").toBeLessThan(4000 + 2 * ms);
      }
      expect([...held!].filter(([, { exec }]) => exec)).toHaveLength(runs);
      expect(looks).toBeGreaterThan(1);
      expect(new Set(asked.map(String)).size, "nothing is asked twice").toBe(asked.length);
      expect(asked.length, "in sixes, then one by one where a run has any").toBeLessThanOrEqual(7 + 6 * runs);
    });

    it("does not wait for a question Windows never answers", async () => {
      open!.set(`${first}.lock`, [EXEC]);
      users.mockImplementation(() => new Promise(() => {}));
      const later = globalThis.setTimeout;
      using _timer = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: []) => later(run, ms === 4000 ? 20 : ms, ...rest)) as typeof setTimeout);
      expect(await heldThreads.heldThreadIds(home)).toBeNull();
    });
  });

  it("gives up above the 32 threads that are weighed", async () => {
    for (let at = 0; at < 31; at++) thread(third.replace(/..$/, `${at + 10}`), [{ prompt: `Count to ${at}`, reply: answer(`copy number ${at}`) }]);
    screen = drawn([mine]);
    expect(await shown()).toBeNull();
  });

  it("follows the same rule where Chat reads the screen itself", async () => {
    const found = async () => (await codexDisplayRollout({ ...pane, cwd }, null, home))?.path ?? null;
    screen = drawn([mine]);
    expect(await found()).toBe(rollout(first));
    open!.set(`${first}.lock`, []);
    expect(await found()).toBeNull();
  });
});
