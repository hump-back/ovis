import { expect, it } from "bun:test";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Chats } from "../../../next/server/chats.ts";
import { createNext } from "../../../next/server/index.ts";
import type { Input, Runtime } from "../../../next/server/runtime.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { proving } from "./next-held.ts";

const line = (step: number, type: string, content: string) => JSON.stringify({ step_index: step, type, status: "DONE", content }) + "\n";

for (const mode of ["display", "resume", "wrong"] as const) it.skipIf(process.platform !== "linux")(`AGY stopped sibling: ${mode}`, () =>
  withTempDir("next-agy-resume-", async (dir) => {
    const root = realpathSync(dir), session = "01234567-89ab-4cde-8f01-23456789abcd";
    const lock = join(root, "presence", session + ".lock"), path = join(root, "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
    const database = join(root, "conversations", session + ".db"), other = join(dirname(database), "different.db");
    for (const entry of [lock, path, database]) mkdirSync(dirname(entry), { recursive: true });
    for (const entry of [lock, database, other]) writeFileSync(entry, "");
    writeFileSync(path, line(0, "USER_INPUT", "What is in the record?") + line(1, "PLANNER_RESPONSE", "The recorded answer."));
    const args = mode === "display" ? [] : ["--resume", mode === "resume" ? session : "11111111-1111-1111-1111-111111111111"];
    const child = Bun.spawn(["python3", new URL("../agents/agy/agy-resume-fixture.py", import.meta.url).pathname, lock, database, other, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const stream = child.stdout.getReader(), decode = new TextDecoder();
    let pending = "";
    const next = async () => {
      while (!pending.includes("\n")) {
        const read = await stream.read();
        if (read.done) throw new Error("The test PTY ended");
        pending += decode.decode(read.value, { stream: true });
      }
      const newline = pending.indexOf("\n"), result = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      return result;
    };
    const command = async (name: string) => {
      await child.stdin.write(name + "\n");
      await child.stdin.flush();
      expect(await next()).toBe("ok");
    };
    const home = process.env["ANTIGRAVITY_APP_DATA_DIR"];
    process.env["ANTIGRAVITY_APP_DATA_DIR"] = root;
    try {
      const { active } = JSON.parse(await next()) as { active: number };
      const inputs: Input[] = [];
      let draft = "";
      const screen = async () => ["History", "─".repeat(52), "> " + draft, "─".repeat(52), "? for shortcuts"].join("\n");
      const runtime = {
        screen,
        type: async (_pane: string, input: Input) => {
          inputs.push(input);
          if ("text" in input) { draft = input.text; await command("switch"); }
        },
        kind: "herdr", state: async () => ({ agent: "agy", mark: "1", status: "idle" }),
        running: async () => ({ folder: root, session: null, processes: [{ pid: active, argv: ["agy", ...args] }] }),
        history: async () => "No recorded text on this terminal screen",
      } as unknown as Runtime;
      const baseline = new Chats(runtime), recovered = new Chats(proving(runtime));
      if (mode !== "display") {
        const readOnly = await recovered.read("p");
        expect(readOnly.from).toBe("record");
        expect(await recovered.hasLeft("p", readOnly.conversation)).toBe(true);
        await command("stream");
        const page = await recovered.read("p");
        if (mode === "wrong") {
          expect(await recovered.hasLeft("p", page.conversation)).toBe(true);
          return;
        }
        expect(recovered.selection("p")).toBeTruthy();
        expect(await recovered.hasLeft("p", page.conversation)).toBe(false);
        expect(await recovered.hasLeft("p", readOnly.conversation)).toBe(true);
        await command("close");
        expect(await new Chats(proving(runtime)).read("p")).toMatchObject({ conversation: page.conversation, entries: page.entries });
        await command("other");
        expect(await recovered.hasLeft("p", page.conversation)).toBe(true);
        await command("initial");
        const nextHost = createNext(proving(runtime));
        const send = async () => (await nextHost.fetch(new Request("http://pc/v1/panes/p/message", { method: "POST",
          body: JSON.stringify({ request: crypto.randomUUID(), text: "Check the destination", files: [], conversation: page.conversation }),
        })))!.json();
        // The CLI switches streams after paste, while the original DB is still open.
        expect(await send()).toMatchObject({ result: "unclear" });
        expect(inputs).toEqual([{ text: "Check the destination" }]);
        draft = "";
        expect(await send()).toMatchObject({ result: "refused", why: "conversation" });
        expect(inputs).toHaveLength(1);
        return;
      }
      expect((await baseline.read("p")).from).toBe("screen");
      const start = performance.now(), result = await recovered.read("p");
      console.log(`Recovered AGY record in ${(performance.now() - start).toFixed(2)}ms`);
      expect(result).toMatchObject({ from: "record", entries: [{ type: "user", text: "What is in the record?" }, { type: "text", text: "The recorded answer." }] });
      expect(recovered.selection("p")).toBe("");
      expect(await recovered.hasLeft("p", result.conversation)).toBe(true);
      await command("close");
      const idleStart = performance.now(), firstIdle = await recovered.read("p");
      expect(firstIdle).toMatchObject({ conversation: result.conversation, entries: result.entries });
      expect(await recovered.marks(["p"])).toEqual(new Map([["p", `held.${result.conversation}`]]));
      await Bun.sleep(3_100);
      expect(await recovered.read("p")).toMatchObject({ conversation: result.conversation, entries: result.entries });
      expect(await recovered.read("p", { conversation: result.conversation!, after: result.after! })).toMatchObject({ fresh: false, entries: [] });
      expect((await new Chats(proving(runtime)).read("p")).from).toBe("screen");
      expect(await recovered.hasLeft("p", result.conversation)).toBe(true);
      console.log(`Kept the same read-only page across ${(performance.now() - idleStart).toFixed(0)}ms with SQLite closed`);
      await command("initial");
      appendFileSync(path, line(2, "USER_INPUT", "What is new?") + line(3, "PLANNER_RESPONSE", "The newer answer."));
      expect((await recovered.read("p", { conversation: result.conversation!, after: result.after! })).entries.at(-1)).toMatchObject({ text: "The newer answer." });
      await command("close");
      const latest = await recovered.read("p");
      expect(latest.entries.map(e => "text" in e && e.text)).toEqual(["What is in the record?", "The recorded answer.", "What is new?", "The newer answer."]);
      expect(await recovered.read("p", { conversation: result.conversation!, before: "160" })).toMatchObject({ fresh: true, entries: latest.entries });
      await command("other");
      expect((await recovered.read("p")).from).toBe("screen");
      await command("close");
      expect((await recovered.read("p")).from).toBe("screen");
      await command("initial");
      expect((await recovered.read("p")).from).toBe("record");
      await command("resume");
      expect((await recovered.read("p")).from).toBe("screen");
    } finally {
      if (home === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"];
      else process.env["ANTIGRAVITY_APP_DATA_DIR"] = home;
      await child.stdin.write("quit\n");
      await child.stdin.end();
      await child.exited;
    }
  }), 15_000);
