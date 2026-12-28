import { describe, expect, it } from "bun:test";
import { type Fixture, withOwner } from "../../core/agy-owner-gate.fake.ts";
import { agySelectionToSend } from "../../core/agy-redraw.ts";
import { REDRAW_WAIT_MS } from "../../core/claude-redraw.ts";
import { agyBinding, agySelection } from "../../panes/agy-selection.ts";
import { inputLedger, typingOf } from "../../terminal/input-ledger.ts";

const rule = "─".repeat(52);
const footer = "? for shortcuts                  Gemini Neon · high";
const start = (draft = "") => `Antigravity CLI 1.6.2\n/project\n${rule}\n>${draft && ` ${draft}`}\n${rule}`;
const unused = `${start()}\n${footer}`;
// What a pane read showed of Agy 1.6.2 on Herdr 0.9.5 while it drew itself again for a new width: the footer under the
// shell's line for 166 ms, then nothing for 7 ms.
const redraws = { footer: `$ agy --dangerously-skip-permissions\n${footer}`, blank: "" };
// The bottoms of Agy 1.6.2's own lists, opened with nothing said yet: none ends with the footer of its input at rest.
const model = "                    Gemini Neon · high";
const menus = {
  "/model": `  Search:\n\n> Gemini Neon       (current)\n  Gemini Carbon\n\nKeyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back\n${model}`,
  "/help": `>\n${rule}\nAntigravity CLI   general    commands    shortcuts   (←/→ or tab to cycle)\n\nKeyboard: ↑/↓ Navigate  ←/→ Switch View  esc Close\n${model}`,
  "/config": `  Queued Messages              Queue\n  Shared Server                off\n  [1-16 of 24 items]\n\nKeyboard: ↑/↓ Navigate  ←/→ Change  enter Select  esc Clear Search/Exit\n${model}`,
  "a menu Ovis does not know": "Something new\n\n  One\n  Two",
};
const text = "Reply with the word early.";
const pasted = `A:pane.send_text:${text}`, enter = "A:pane.send_keys:Enter";

/** An unused Agy whose reads show `during` for `ms` from the moment `begins` first holds, and its start screen otherwise. */
async function redrawing(f: Fixture, during: string, ms: number, begins: () => boolean = () => true): Promise<string> {
  let from: number | undefined, armed = false;
  f.unwritten(() => {
    if (armed && from === undefined && begins()) from = performance.now();
    if (from !== undefined && performance.now() - from < ms) return during;
    return f.writes.length ? start(text) : unused;
  });
  const target = agyBinding(f.pane, await agySelection(f.id), "runtime")!;
  expect(target).toContain("unwritten:agy:");
  armed = true;
  return target;
}

async function send(f: Fixture, target?: string, delivery: "immediate" | "queue" = "immediate"): Promise<void> {
  await f.delivery.pendingFrames.submit(f.connect(), { type: "submit", id: 1, pane_id: f.id, delivery, agent_only: true,
    ...(target === undefined ? {} : { expected_target: target }), text, payload: text });
  await f.settle();
}

describe.if(process.platform === "linux")("a send that meets an unused Agy drawing itself again", () => {
  for (const [name, frame] of Object.entries(redraws)) {
    it(`types a delegated task once the start screen is back (${name})`, () => withOwner(async f => {
      await send(f, await redrawing(f, frame, 170));
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([pasted, enter]);
    }));

    it(`presses Enter once the pasted task is drawn (${name})`, () => withOwner(async f => {
      await send(f, await redrawing(f, frame, 170, () => f.writes.length === 1));
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([pasted, enter]);
    }));

    it(`queues and types a message from Chat (${name})`, () => withOwner(async f => {
      await redrawing(f, frame, 170);
      await send(f, undefined, "queue");
      expect(f.writes).toEqual([pasted, enter]);
    }));
  }

  it("types the first message of a new Agy opened with one", () => withOwner(async f => {
    f.pane.agent_status = "working";
    const page = f.connect();
    await redrawing(f, redraws.footer, 170);
    await f.delivery.queueFirstMessage(f.id, text, "agy", page.data.connectionId);
    await f.status("idle");
    expect(f.writes).toEqual([pasted, enter]);
  }));

  it("types a delegated task on herdr-core too", () => withOwner(async f => {
    await f.withCore(async () => {
      await send(f, await redrawing(f, redraws.footer, 170));
      return 0;
    }, () => {});
    expect(f.replies).toMatchObject([{ ok: true }]);
    expect(f.writes).toEqual([`A:hc.input:\x1b[200~${text}\x1b[201~`, "A:hc.input:\r"]);
  }));

  it("refuses a screen that never comes back, within the bound, with nothing typed", () => withOwner(async f => {
    const target = await redrawing(f, redraws.blank, Number.POSITIVE_INFINITY), at = performance.now();
    await send(f, target);
    expect(performance.now() - at).toBeLessThan(REDRAW_WAIT_MS + 1_000);
    expect(f.replies).toMatchObject([{ ok: false, code: "pending_target_changed" }]);
    expect(f.writes).toEqual([]);
  }));

  it("refuses another conversation that opens behind the blank screen", () => withOwner(async f => {
    const target = await redrawing(f, redraws.blank, 170);
    setTimeout(() => f.move("B"), 60);
    await send(f, target);
    expect(f.replies).toMatchObject([{ ok: false, code: "pending_target_changed" }]);
    expect(f.writes).toEqual([]);
  }));

  it("refuses when somebody types into the pane during the redraw", () => withOwner(async f => {
    const target = await redrawing(f, redraws.blank, 170);
    setTimeout(() => inputLedger.record(f.id, typingOf("other")), 60);
    await send(f, target);
    expect(f.replies).toMatchObject([{ ok: false }]);
    expect(f.writes).toEqual([]);
  }));

  for (const [name, screen] of Object.entries(menus)) {
    it(`refuses ${name} at once`, () => withOwner(async f => {
      const target = await redrawing(f, screen, Number.POSITIVE_INFINITY), at = performance.now();
      await send(f, target);
      expect(performance.now() - at).toBeLessThan(REDRAW_WAIT_MS / 2);
      expect(f.replies).toMatchObject([{ ok: false }]);
      expect(f.writes).toEqual([]);
    }));
  }

  it.each(["right after the first blank read", "during the wait"])("refuses another Agy that starts in the pane %s", when => withOwner(async f => {
    const other = Bun.spawn(["sleep", "20"]);
    const starts = () => { f.hooks.pid = () => other.pid; };
    try {
      await redrawing(f, redraws.blank, 170);
      if (when === "during the wait") setTimeout(starts, 60);
      else f.hooks.read = starts;
      await send(f);
      expect(f.replies).toMatchObject([{ ok: false, code: "pending_target_changed" }]);
      expect(f.writes).toEqual([]);
    } finally { other.kill(); }
  }));

  // The first two questions name the process of a look, and the screen is read after them
  it("refuses another Agy that takes the pane once the process of the look is named, with its start screen drawn", () => withOwner(async f => {
    const other = Bun.spawn(["sleep", "20"]);
    try {
      let asked = 0;
      f.unwritten(() => unused);
      f.hooks.pid = () => ++asked > 2 ? other.pid : process.pid;
      expect(await agySelectionToSend(f.id)).toBeNull();
    } finally { other.kill(); }
  }));

  it("refuses a conversation that opens once the process of the look is named", () => withOwner(async f => {
    let asked = 0;
    f.unwritten(() => unused);
    f.hooks.stalls = method => {
      if (method === "pane.process_info" && ++asked === 3) f.move("B");
      return false;
    };
    expect(await agySelectionToSend(f.id)).toBeNull();
  }));

  it("types once into an Agy that Herdr names only after the screen is read", () => withOwner(async f => {
    const target = await redrawing(f, "", 0);
    let asked = 0;
    f.hooks.pid = () => ++asked === 1 ? 0 : process.pid;
    await send(f, target);
    expect(f.replies).toMatchObject([{ ok: true }]);
    expect(f.writes).toEqual([pasted, enter]);
  }));

  it("asks Herdr for nothing more than any other look while the start screen stands", () => withOwner(async f => {
    f.unwritten(() => unused);
    const asked: string[] = [];
    f.hooks.stalls = method => { asked.push(method); return false; };
    await agySelection(f.id);
    const look = asked.splice(0);
    expect(await agySelectionToSend(f.id)).toContain("unwritten:agy:");
    expect(asked).toEqual(look);
  }));

  for (const method of ["pane.read", "pane.process_info"]) {
    it(`keeps its bound when Herdr stops answering ${method}`, () => withOwner(async f => {
      let reads = 0;
      const target = await redrawing(f, redraws.blank, Number.POSITIVE_INFINITY), at = performance.now();
      f.hooks.read = () => { reads++; };
      f.hooks.stalls = asked => reads > 0 && asked === method;
      await send(f, target);
      expect(performance.now() - at).toBeLessThan(REDRAW_WAIT_MS + 1_000);
      expect(f.replies).toMatchObject([{ ok: false, code: "pending_target_changed" }]);
      expect(f.writes).toEqual([]);
    }));
  }

  it("reads the screen once for anything but a send", () => withOwner(async f => {
    await redrawing(f, redraws.blank, 170);
    expect(await agySelection(f.id)).toBeNull();
  }));
});
