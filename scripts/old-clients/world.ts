import { mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeProjectDir } from "../../apps/host/agents/claude/claude-store.ts";
import { herdrRpc, sessionSnapshot, workspaceClose, workspaceCreate } from "../../apps/host/herdr/client.ts";

/** The one conversation of the made-up PC. */
export const SESSION = "11111111-2222-4333-8444-555555555555";

/** A PC nobody has: a git repository with a change in it, a Claude Code that works there, and a plain terminal. */
export interface World {
  /** The home folder of the person who does not exist: what the host must run with, or it reads this account's own files. */
  home: string;
  /** The names a recording has instead of what differs from run to run. */
  names: { first: string; first_space: string; first_folder: string; shop: string; claude: string; claude_tab: string; api: string; shell: string; shell_tab: string; repo: string };
  /** Every piece of what was typed into Claude's terminal, in order. */
  typed(): string[];
  /** Has Claude ask before a command. */
  ask(): Promise<void>;
}

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 15_000; !(await check().catch(() => false));) {
    if (Date.now() > end) throw new Error(`Never: ${what}`);
    await Bun.sleep(50);
  }
}

function repository(folder: string): void {
  const git = (...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(["git", "-c", "user.name=Sam", "-c", "user.email=sam@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: folder, stderr: "pipe" });
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr.toString()}`);
  };
  mkdirSync(join(folder, "src"), { recursive: true });
  writeFileSync(join(folder, "README.md"), "# Shop\n\nSells sheep.\n");
  writeFileSync(join(folder, "src", "pay.ts"), "export const pay = (): boolean => true;\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "Start");
  git("branch", "payments");
  writeFileSync(join(folder, "src", "pay.ts"), "export const pay = (once: string): boolean => once !== \"\";\n");
}

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** What Claude keeps of a conversation, in the forms its own files have. */
function conversation(folder: string): string {
  let n = 0;
  const read = `${"// Nobody pays twice.\n".repeat(2_000)}export const pay = (): boolean => true;`;
  const at = (role: "user" | "assistant", content: unknown, more: object = {}) => JSON.stringify({
    type: role, uuid: `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, "0")}`, parentUuid: n === 1 ? null : `aaaaaaaa-0000-4000-8000-${String(n - 1).padStart(12, "0")}`,
    sessionId: SESSION, cwd: folder, gitBranch: "main", version: "2.1.356", timestamp: new Date(Date.UTC(2026, 0, 5, 9, 0, n)).toISOString(),
    message: { role, content, ...(role === "assistant" ? { id: `msg_${n}`, type: "message", model: "claude-opus-5-6", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 } } : {}) }, ...more,
  });
  return `${[
    at("user", "Stop double payments"),
    at("assistant", [{ type: "thinking", thinking: "Look at the code first.", signature: "" }]),
    at("assistant", [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "cat src/pay.ts", description: "Read the payment code" } }]),
    at("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: read, is_error: false }], { toolUseResult: { stdout: read, stderr: "", interrupted: false, isImage: false } }),
    at("assistant", [{ type: "tool_use", id: "toolu_2", name: "Edit", input: { file_path: join(folder, "src", "pay.ts"), old_string: "()", new_string: "(once: string)" } }]),
    at("user", [{ type: "tool_result", tool_use_id: "toolu_2", content: "The file has been updated." }]),
    at("assistant", [{ type: "text", text: "Payments now carry a key, so a second tap pays nothing. See `src/pay.ts`." }]),
    at("user", [{ type: "text", text: "Like in this picture?" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PIXEL } }]),
    at("assistant", [{ type: "text", text: "Yes." }]),
  ].join("\n")}\n`;
}

/** Builds it under `root` in the test herdr this run has for itself (scripts/test-herdr.ts); `undo` closes what it opened there. */
export async function buildWorld(root: string, undo: (() => unknown)[]): Promise<World> {
  mkdirSync(root, { recursive: true });
  const home = realpathSync(root);
  const [repo, plain, bin, typedFile] = [join(home, "shop"), join(home, "api"), join(home, "bin"), join(home, "typed.jsonl")];
  for (const folder of [repo, plain, bin]) mkdirSync(folder, { recursive: true });
  repository(repo);
  const project = join(home, ".claude", "projects", claudeProjectDir(repo));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${SESSION}.jsonl`), conversation(repo));
  writeFileSync(typedFile, "");
  // herdr knows an agent by the name of its program
  symlinkSync(process.execPath, join(bin, "claude"));

  // the terminal herdr had before: the client opens it first
  const { panes: [first], workspaces: before } = await sessionSnapshot();
  if (!first) throw new Error("The test herdr has no terminal of its own");
  undo.push(async () => {
    // a worktree's before the one it belongs to
    for (const { workspace_id } of (await sessionSnapshot()).workspaces.reverse()) if (!before.some((kept) => kept.workspace_id === workspace_id)) await workspaceClose(workspace_id);
  });
  const shop = await workspaceCreate({ cwd: repo, label: "ovis-test-shop" });
  const api = await workspaceCreate({ cwd: plain, label: "ovis-test-api" });
  const claude = shop.root_pane.pane_id;
  const program = [join(bin, "claude"), join(import.meta.dir, "fake-claude.ts"), home, SESSION, typedFile].map((part) => `'${part}'`).join(" ");
  await herdrRpc("pane.send_text", { pane_id: claude, text: `exec ${program}\r` });
  const sessions = join(home, ".claude", "sessions");
  await until("Claude's session file", async () => readdirSync(sessions).length === 1);
  const pid = Number(readdirSync(sessions)[0]!.replace(".json", ""));
  await until("Claude at rest in herdr's list", async () => (await sessionSnapshot()).panes.some((pane) => pane.pane_id === claude && pane.agent_status === "idle" && pane.agent_session));
  return {
    home,
    names: {
      first: first.pane_id, first_space: first.workspace_id, first_folder: first.cwd!, shop: shop.workspace.workspace_id, claude, claude_tab: shop.root_pane.tab_id, repo,
      api: api.workspace.workspace_id, shell: api.root_pane.pane_id, shell_tab: api.root_pane.tab_id,
    },
    typed: () => readFileSync(typedFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string),
    async ask() { process.kill(pid, "SIGUSR2"); },
  };
}
