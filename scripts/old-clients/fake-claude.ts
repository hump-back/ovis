/**
 * A stand-in for Claude Code in a terminal of the made-up PC (world.ts), started as `claude`: it keeps the files Claude
 * keeps, draws its box, and on SIGUSR2 its question before a command, and tells herdr its state as Claude's hooks do. It
 * writes down every byte that is typed.
 *
 *   claude fake-claude.ts <home> <session id> <file for what is typed>
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { herdrRpc } from "../../apps/host/herdr/client.ts";
import { claudeProjectDir } from "../../apps/host/agents/claude/claude-store.ts";

const [home, session, typed] = process.argv.slice(2) as [string, string, string];
process.title = "claude";
const store = join(home, ".claude");
const transcript = join(store, "projects", claudeProjectDir(process.cwd()), `${session}.jsonl`);
mkdirSync(join(store, "sessions"), { recursive: true });
writeFileSync(join(store, "sessions", `${process.pid}.json`), JSON.stringify({
  pid: process.pid, sessionId: session, cwd: process.cwd(), kind: "interactive",
  procStart: process.platform === "linux" ? readFileSync("/proc/self/stat", "utf8").split(") ").pop()!.split(" ")[19] : undefined,
}));

process.env["HERDR_SOCKET"] = process.env["HERDR_SOCKET_PATH"];
const about = { pane_id: process.env["HERDR_PANE_ID"]!, source: "herdr:claude", agent: "claude" };
let seq = Date.now() * 1000;
const report = (state: "idle" | "blocked") => herdrRpc("pane.report_agent", { ...about, state, seq: ++seq });

const COMMAND = "git push origin main";
const OPTIONS = ["Yes", "Yes, and don't ask again for git push commands in this folder", "No"];
let draft = "";
let asked = false;
let chosen = 0;
const said: string[] = [];

function draw(): void {
  const line = "─".repeat(process.stdout.columns || 80);
  const dialog = [line, " Bash command", "", `   ${COMMAND}`, "   Send the commits to the server", "", " This command requires approval", "", " Do you want to proceed?",
    ...OPTIONS.map((option, i) => ` ${i === chosen ? "❯" : " "} ${i + 1}. ${option}`), "", " Esc to cancel · Tab to amend"];
  const box = [line, `❯ ${draft.replaceAll("\n", "\r\n  ")}`, line, "\x1b[2m  ? for shortcuts\x1b[0m"];
  process.stdout.write(`\x1b[2J\x1b[H${[...said, "", ...(asked ? dialog : box)].join("\r\n")}`);
}

let written = 0;
function record(role: "user" | "assistant", text: string): void {
  const uuid = `00000000-0000-4000-8000-${String(++written).padStart(12, "0")}`;
  appendFileSync(transcript, `${JSON.stringify({ type: role, uuid, sessionId: session, timestamp: new Date().toISOString(), cwd: process.cwd(), message: { role, content: role === "user" ? text : [{ type: "text", text }] } })}\n`);
  said.push(`${role === "user" ? "❯" : "●"} ${text}`);
}

function press(key: string): void {
  if (asked) {
    if (key === "\x1b[A") chosen = Math.max(0, chosen - 1);
    else if (key === "\x1b[B") chosen = Math.min(OPTIONS.length - 1, chosen + 1);
    else if (/^[1-3]$/.test(key)) { chosen = Number(key) - 1; asked = false; }
    else if (key === "\r" || key === "\x1b") asked = false;
    if (!asked) void report("idle");
    if (!asked) said.push(key === "\x1b" ? "● Cancelled" : `● Answered ${chosen + 1}. ${OPTIONS[chosen]}`);
  } else if (key === "\r") {
    if (draft !== "") { record("user", draft); record("assistant", "Done."); }
    draft = "";
  } else if (key === "\x7f") draft = draft.replace(/.$/su, "");
  else if (key === "\x15" || key === "\x03") draft = "";
  else if (!key.startsWith("\x1b") && key >= " ") draft += key;
}

const ESC = "\x1b";
/** An arrow, a function key, or one character. */
const KEY = new RegExp(`^${ESC}\\[[0-9;?]*[A-Za-z~]|^${ESC}O[A-Z]|^.`, "su");
let pasting = "";
process.stdin.setRawMode(true).on("data", (bytes: Buffer) => {
  appendFileSync(typed, `${JSON.stringify(bytes.toString())}\n`);
  let rest = pasting + bytes.toString();
  pasting = "";
  while (rest !== "") {
    if (rest.startsWith("\x1b[200~")) {
      const end = rest.indexOf("\x1b[201~");
      if (end < 0) { pasting = rest; break; }
      draft += rest.slice(6, end).replace(/\r\n?/g, "\n");
      rest = rest.slice(end + 6);
      continue;
    }
    const key = KEY.exec(rest)![0];
    press(key);
    rest = rest.slice(key.length);
  }
  draw();
});
process.on("SIGUSR2", () => { asked = true; chosen = 0; draw(); void report("blocked"); });
process.stdout.on("resize", draw);
process.stdout.write("\x1b[?2004h");
draw();
await report("idle");
await herdrRpc("pane.report_agent_session", { ...about, seq: ++seq, agent_session_id: session, session_start_source: "startup" });
