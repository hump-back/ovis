/** Codex keeps the question on the pane's top row while the bullet of its answer has scrolled away: which conversation that is. */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matchCodexTranscript, renderedCodexAnswer } from "./codex.ts";
import type { Candidate } from "./codex-screen-match.ts";
import { withoutCodexTip } from "./tip/codex-tip.ts";

/** Codex 0.179.0 on Windows 11 in a pane of herdr-core 0.1.23, 100 columns and 33 rows. */
const recorded = readFileSync(join(import.meta.dir, "../../fixtures/codex-kept-question-windows.txt"), "utf8").split(/^## .*\n/m).slice(1);
const told = (what: string) => Array.from({ length: 24 }, (_, at) => `Point ${at + 1}: the ${what} job reads its input before the import has finished, so step ${at + 1} of the ${what} report has to wait for it and is written later.`).join("\n\n");
const LONG = "Tell me the tall backup story once more, and please keep every single step of it in the order in which it happened that night, so that I can follow the whole report from its first line to its last one without looking anything up";

interface Turn { asked: string; answer?: string; running?: true }
const rollout = (path: string, ...turns: Turn[]): Candidate => ({ path, text: turns.flatMap(({ asked, answer, running }, at) => [
  { type: "event_msg", payload: { type: "task_started", turn_id: `${at}` } },
  { type: "event_msg", payload: { type: "item_completed", turn_id: `${at}`, item: { type: "UserMessage", content: [{ type: "text", text: asked }] } } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: asked }] } },
  ...answer === undefined ? [] : [{ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] } }],
  ...running ? [] : [{ type: "event_msg", payload: { type: "task_complete", turn_id: `${at}`, last_agent_message: answer ?? null } }],
]).map((entry) => JSON.stringify({ timestamp: "2026-12-23T01:36:00.000Z", ...entry })).join("\n") });

/** The pane when a question and its answer are drawn that way, its composer idle. */
const pane = (...rows: string[]) => [...rows, "", "  Worked for 4s • 1:37 AM", "", "", "› Ask Codex to do anything", "", "  stub default · C:\\work", "  ← for agents · ? for shortcuts"].join("\n");
const either = (screen: string, candidates: Candidate[]) => matchCodexTranscript(screen, candidates) ?? renderedCodexAnswer(screen, candidates);

describe("the panes Codex drew", () => {
  const other = rollout("other", { asked: "Which mails are left?", answer: "Three mails are left: the invoice of the printer, the question about the holiday plan, and the reminder of the library." });
  const exported = [rollout("export", { asked: "Why did the nightly report fail", answer: "It started too early." }, { asked: "Tell me the tall export story again", answer: told("export") }), other];
  const candidates = [rollout("backup", { asked: LONG, answer: told("backup") }), other];
  const [tipped, long] = [withoutCodexTip(recorded[0]!)!.screen, recorded[1]!];

  it("matches an answer that goes on right under its question", () => {
    expect(tipped.split("\n").slice(0, 2)).toEqual(["› Tell me the tall export story again", "  Point 17: the export job reads its input before the import has finished, so step 17 of the export"]);
    expect(either(tipped, exported)).toBe("export");
  });

  it("matches a question longer than the pane", () => {
    expect(long.split("\n")[0]).toEndWith("in the order in…");
    expect(either(long, candidates)).toBe("backup");
  });

  it("matches whichever row of the answer comes next", () => {
    const rows = long.split("\n");
    for (const gone of [1, 2, 3, 4, 5]) expect(either([rows[0], ...rows.slice(1 + gone)].join("\n"), candidates), `${gone} more rows gone`).toBe("backup");
  });

  it("tells nothing when a row, the question or the turn is another", () => {
    expect(either(long.replace("step 20", "step 21"), candidates)).toBeNull();
    expect(either(long.replace("in the order in…", "in the order of…"), candidates)).toBeNull();
    expect(either(long.replace("Tell me", "Told me"), candidates)).toBeNull();
    expect(either(long, [other, rollout("backup", { asked: LONG, answer: told("backup") }, { asked: "And then?", answer: "Nothing." })])).toBeNull();
    expect(either(long, [other, rollout("backup", { asked: LONG, answer: told("backup"), running: true })])).toBeNull();
  });

  it("tells nothing when another conversation could be shown as well", () => {
    for (const second of [
      { asked: LONG, answer: told("backup") },
      { asked: "Tell me the tall export story", answer: told("export") }, // nearly the same words
      { asked: LONG.replace(/without looking.*/, "please"), answer: told("backup") },
      { asked: LONG.replace(/without looking.*/, "please"), answer: "Not again." },
      { asked: "And the backup?", answer: `As I said: ${told("backup")}` },
      { asked: `They said:\n\n${told("backup")}`, answer: "I see." },
    ]) expect(either(long, [...candidates, rollout("second", second)])).toBeNull();
  });
});

describe("a rival whose whole answer is what the pane shows", () => {
  const asked = "Which pages explain the export?";
  const linked = Array.from({ length: 8 }, (_, at) => `Read [page ${at + 1} of the export guide](https://example.com/export/${at + 1}).`).join("\n\n");
  const plain = told("export").split("\n\n").slice(-4).join("\n\n");
  it.each([["plain words", plain, plain], ["links", linked, linked.replace(/\[(.*?)\]\(.*?\)/g, "$1")]])("makes a longer one that ends with the same rows unclear: %s", (_, answer, visible) => {
    const drawn = pane(`› ${asked}`, "", ...visible.split("\n").map((line) => line && `  ${line}`));
    const longer = rollout("longer", { asked, answer: `The export has its own guide.\n\n${answer}` });
    expect(either(drawn, [longer]), "alone").toBe("longer");
    expect(either(drawn, [longer, rollout("whole", { asked, answer })])).toBeNull();
    expect(either(drawn, [rollout("whole", { asked, answer }), longer])).toBeNull();
    expect(either(drawn, [longer, rollout("later", { asked, answer }, { asked: "Thanks", answer: "You are welcome." })])).toBeNull();
  });
});

describe("an answer without its bullet that is no sure sign", () => {
  const reply = "죄송합니다. 처음부터 오비스에서 모델명만 입력하면 실행되고, 키는 자동 저장되고, 설정 이력까지 문서화하는 흐름으로 처리했어야 했습니다.\n\n앞으로는 요청의 최종 목적과 실제 사용 편의성까지 고려해서 한 번에 처리하겠습니다. 문서에는 사용자가 다시 찾아볼 수 있도록 바꾼 값과 그 이유를 날짜와 함께 남기겠습니다.";
  const end = reply.split("\n\n")[1]!;
  const own = rollout("own", { asked: "질문 A", answer: reply });
  const indented = (text: string) => text.split("\n").map((line) => line.trim() ? `  ${line}` : "").join("\n");

  it("needs its own question right above it", () => {
    expect(either(pane("› 질문 A", "", indented(end)), [own])).toBe("own");
    expect(either(pane("› 다른 질문에서 인용합니다", "", indented(end)), [own])).toBeNull();
    expect(either(pane(indented(end)), [own])).toBeNull();
    expect(either(`\n\n${pane(indented(end))}`, [own])).toBeNull();
  });

  it("is not a quoted exchange in the prompt of another conversation", () => {
    const quoting = ["› 질문 A", "", indented(reply), "", "", "• Ran git status", "  └ nothing to commit", "", "", "• 네."];
    expect(either(pane(...quoting), [own])).toBeNull();
    expect(either(pane(...quoting), [own, rollout("quoting", { asked: `질문 A\n\n${reply}`, answer: "네." })])).not.toBe("own");
  });

  it("is not a message still in the composer", () => {
    expect(either(`› 질문 A\n\n${indented(end)}`, [own])).toBeNull();
    expect(either(`› 질문 A\n\n${indented(end)}\n  ↳ note`, [own])).toBeNull();
    expect(either(`› 질문 A\n\n${indented(end)}\n\n  stub default · C:\\work`, [own])).toBeNull();
  });

  it("is not a short reply, nor a pane nothing was asked in", () => {
    expect(either(pane("› 확인?", "", "  네, 완료했습니다."), [rollout("short", { asked: "확인?", answer: "다 봤습니다.\n\n네, 완료했습니다." })])).toBeNull();
    expect(either(pane("  >_ OpenAI Codex (v0.179.0)", "     C:\\work"), [own])).toBeNull();
  });
});
