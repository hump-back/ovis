import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { claudeProjectDir } from "../agents/claude/claude-store.ts";
import * as herdr from "../herdr/client.ts";
import { paneConversation } from "./conversation.ts";
import { transcriptPage } from "./transcript-pages.ts";
import { clearScans, forgetPaneTranscriptState, forgetTranscriptState, transcriptRevisions } from "./transcript-state.ts";
import { longTranscriptForTests, readSettled, scanAheadForTests } from "./transcript-stream.ts";
import { ompTranscriptImage, transcriptImageAsync } from "./transcript-images.ts";

const MB = 1024 * 1024;
const roots: string[] = [];
let threshold = () => {};
afterEach(() => {
  threshold();
  threshold = () => {};
  forgetTranscriptState();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function sessionPath(): string {
  const root = mkdtempSync(join(tmpdir(), "ovis-scan-ahead-"));
  roots.push(root);
  return join(root, "session.jsonl");
}

type Source = "claude-transcript" | "omp-transcript" | "omo-transcript";
const look = async (path: string, more: { source?: Source; live?: () => boolean; signal?: AbortSignal } = {}) => {
  const source = more.source ?? "claude-transcript";
  return (await readSettled({ path, ...more, source }, () => transcriptPage(source, path, { prompts: 10 })))?.value;
};
/** What a reader that starts afresh finds in the file as it is, in one go: the rules a scan ahead must keep to. */
const afresh = (path: string, source: Source = "claude-transcript") => {
  forgetTranscriptState();
  return transcriptPage(source, path, { prompts: 10 });
};
/** the file's generation is made up per process, so only what the page shows is compared */
const shown = (page: ReturnType<typeof transcriptPage> | undefined) => page && { turns: page.turns, metadata: page.metadata, cut: page.cursor === null };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const record = (n: number, parent: number | null, entry: object) => `${JSON.stringify({ uuid: id(n), parentUuid: parent === null ? null : id(parent), ...entry })}\n`;
const user = (n: number, parent: number | null, content: unknown) => record(n, parent, { type: "user", message: { role: "user", content } });
const answer = (n: number, parent: number | null, text: string) => record(n, parent, { type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text }] } });
const clear = (n: number, parent: number | null) => user(n, parent, "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>");
/** `count` records: prompts and their answers of `size` characters, one after another, from uuid `first` on. */
function talk(count: number, size: number, first = 1, parent: number | null = null): string {
  let text = "";
  for (let n = first; n < first + count; n += 1) {
    const before = n === first ? parent : n - 1;
    text += (n - first) % 2 === 0 ? user(n, before, `prompt ${n}`) : answer(n, before, `answer ${n} ${"x".repeat(size)}`);
  }
  return text;
}

/**
 * The most text of records `work` judged without letting anything else of the process run, and all it judged. `begun` runs
 * once, when it has judged a MiB: in the first window of a long transcript.
 */
async function judged(work: () => Promise<unknown>, begun?: () => void): Promise<{ atOnce: number; all: number }> {
  const parse = JSON.parse;
  let now = 0, atOnce = 0, all = 0, on = true;
  const spy = spyOn(JSON, "parse").mockImplementation((text: string, ...rest) => {
    now += text.length;
    all += text.length;
    if (all > MB) { begun?.(); begun = undefined; }
    return parse(text, ...rest);
  });
  const other = (): void => { atOnce = Math.max(atOnce, now); now = 0; if (on) setImmediate(other); };
  setImmediate(other);
  try { await work(); } finally { on = false; spy.mockRestore(); }
  return { atOnce: Math.max(atOnce, now), all };
}

describe("the first look at a long transcript", () => {
  it("lets everything else run while it reads", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(200, 100_000) + talk(20, 10, 201, 200));
    const size = statSync(path).size;
    expect(size).toBeGreaterThan(9 * MB);
    const first = await judged(() => look(path));
    expect(first.all).toBeGreaterThan(size * 0.9);
    expect(first.atOnce).toBeLessThan(MB);
    // each record is parsed once for the scan
    expect(first.all).toBeLessThan(size * 1.5);
    const page = await look(path);
    expect(shown(page)).toEqual(shown(afresh(path)));
  });

  it("reads one transcript once for all who ask, and several by turns", async () => {
    const paths = [sessionPath(), sessionPath(), sessionPath()];
    for (const path of paths) writeFileSync(path, talk(400, 20_000) + talk(20, 10, 401, 400));
    const size = statSync(paths[0]!).size;
    const same = await judged(() => Promise.all([look(paths[0]!), look(paths[0]!), look(paths[0]!)]));
    expect(same.all).toBeLessThan(size * 1.5);
    forgetTranscriptState();
    const all = await judged(() => Promise.all(paths.map((path) => look(path))));
    expect(all.atOnce).toBeLessThan(MB);
    for (const path of paths) expect(shown(await look(path))).toEqual(shown(afresh(path)));
  });

  it("keeps no window in memory for the ones that wait their turn", async () => {
    const paths = [sessionPath(), sessionPath(), sessionPath(), sessionPath()];
    for (const path of paths) writeFileSync(path, talk(1700, 20_000));
    expect(statSync(paths[0]!).size).toBeGreaterThan(16 * MB);
    Bun.gc(true);
    const before = process.memoryUsage().arrayBuffers;
    const buffers: { concat: (pieces: readonly Uint8Array[], length?: number) => Buffer<ArrayBuffer> } = Buffer, concat = buffers.concat;
    let windows = 0, most = 0;
    // not a spy: one keeps all it returned
    buffers.concat = (...pieces) => {
      const made = concat(...pieces);
      if (made.length < 15 * MB) return made;
      Bun.gc(true);
      windows += 1;
      most = Math.max(most, process.memoryUsage().arrayBuffers - before);
      return made;
    };
    try { await Promise.all(paths.map((path) => look(path))); } finally { buffers.concat = concat; }
    expect(windows).toBeGreaterThanOrEqual(paths.length);
    // the window as it is read and as it is judged; each of the three that wait would add one more
    expect(most).toBeLessThan(3 * 16 * MB);
  });

  it("goes on from what it read when the page that asked is gone", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(4000, 20_000) + talk(20, 10, 4001, 4000));
    const size = statSync(path).size;
    const gone = new AbortController();
    const left = await judged(async () => expect(await look(path, { signal: gone.signal })).toBeUndefined(), () => gone.abort());
    expect(left.all).toBeLessThan(size * 0.6);
    const kept = clearScans.get(path)?.scanned ?? 0;
    const rest = await judged(() => look(path));
    expect(kept).toBeGreaterThan(10 * MB);
    expect(rest.all).toBeLessThan((size - kept) * 1.1 + MB);
    expect(shown(await look(path))).toEqual(shown(afresh(path)));
  }, 30_000);

  it("reads nothing for a page that is gone before it began", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(400, 20_000));
    expect((await judged(async () => expect(await look(path, { signal: AbortSignal.abort() })).toBeUndefined())).all).toBe(0);
  });

  it("goes on from each place it can be left at", async () => {
    const path = sessionPath();
    // a rewind, a /clear and a record too long to judge, each across the end of a window of 16 MiB
    writeFileSync(path, talk(1500, 20_000) + user(5000, 1000, "back to 1000") + answer(5001, 5000, "y".repeat(3 * MB)) + clear(5002, 5001)
      + answer(5003, 5002, "z".repeat(13 * MB)) + talk(1500, 20_000, 6000, 5003) + user(9000, 6500, "back to 6500") + talk(20, 10, 9001, 9000));
    const whole = shown(afresh(path));
    const scan = structuredClone(clearScans.get(path)!);
    for (let windows = 1; windows <= 3; windows += 1) {
      forgetTranscriptState();
      for (let looks = 0; looks < 6; looks += 1) {
        const gone = new AbortController();
        let turns = 0;
        // the signal is looked at once before each window
        const signal = new Proxy(gone.signal, { get: (target, key) => key === "aborted" ? ++turns > windows + 2 : Reflect.get(target, key) as unknown });
        await look(path, { signal });
      }
      const page = await look(path);
      expect(shown(page)).toEqual(whole);
      const { branch, floor, scanned, claude } = clearScans.get(path)!;
      expect({ branch, floor, scanned, claude }).toEqual({ branch: scan.branch!, floor: scan.floor, scanned: scan.scanned, claude: scan.claude! });
    }
  }, 60_000);

  it("does not read a last record that is still being written again at each look", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(20, 10) + answer(21, 20, "x".repeat(3 * MB)).slice(0, -1));
    await look(path);
    const kept = clearScans.get(path);
    expect(kept).toBeDefined();
    await look(path);
    expect(clearScans.get(path)).toBe(kept!);
  });

  it("keeps nothing of a pane forgotten meanwhile", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(4000, 20_000));
    let live = true;
    const read = await judged(async () => expect(await look(path, { live: () => live })).toBeUndefined(), () => { live = false; forgetTranscriptState(); });
    expect(read.all).toBeLessThan(statSync(path).size * 0.6);
    expect(clearScans.has(path)).toBe(false);
  }, 30_000);

  it("keeps nothing of a pane closed after the page that asked for it was gone", async () => {
    const home = sessionPath(), cwd = join(home, "project"), session = "1a2b3c4d-5e6f-4789-abcd-0123456789ab";
    const project = join(home, "projects", claudeProjectDir(cwd)), path = join(project, `${session}.jsonl`);
    mkdirSync(project, { recursive: true });
    writeFileSync(path, talk(2000, 20_000));
    const pane = { pane_id: "scan-ahead-1", terminal_id: "scan-ahead-1", workspace_id: "w1", tab_id: "t1", cwd, foreground_cwd: cwd, agent: "claude", agent_status: "idle",
      agent_session: { agent: "claude", source: "herdr:claude", kind: "id", value: session }, focused: true } as HerdrPane;
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ panes: [pane], agents: [] } as unknown as SessionSnapshot);
    const rpc = spyOn(herdr, "herdrRpc").mockResolvedValue({ process_info: { foreground_processes: [] } } as never);
    const config = process.env["CLAUDE_CONFIG_DIR"];
    process.env["CLAUDE_CONFIG_DIR"] = home;
    try {
      const gone = new AbortController();
      const asked = await judged(async () => expect(await paneConversation(pane.pane_id, undefined, {}, undefined, undefined, undefined, gone.signal).catch((error: Error) => error.message)).toBe("the page that asked is gone"), () => gone.abort());
      expect(asked.all).toBeGreaterThan(MB);
      expect(clearScans.has(path)).toBe(true);
      forgetPaneTranscriptState(pane.pane_id);
      expect({ scan: clearScans.has(path), revision: transcriptRevisions.has(path) }).toEqual({ scan: false, revision: false });
    } finally {
      snapshot.mockRestore();
      rpc.mockRestore();
      if (config === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = config;
    }
  }, 30_000);

  it("lets everything else run when it reads one that was rewritten in place", async () => {
    const path = sessionPath();
    writeFileSync(path, talk(120, 100_000));
    await look(path);
    writeFileSync(path, talk(100, 100_000, 500) + talk(20, 10, 601, 600));
    const again = await judged(() => look(path));
    expect(again.all).toBeGreaterThan(statSync(path).size * 0.9);
    expect(again.atOnce).toBeLessThan(MB);
    expect(shown(await look(path))).toEqual(shown(afresh(path)));
  });
});

describe("a transcript that changes while it is scanned", () => {
  const start = talk(200, 200);
  const rewound = user(301, 100, "back to 100") + answer(302, 301, "from there");
  const changes: Record<string, (path: string) => void> = {
    "a /clear is added": (path) => appendFileSync(path, clear(301, 200) + talk(4, 10, 302, 301)),
    "a rewind is added": (path) => appendFileSync(path, rewound),
    "it grows by more than a page reads itself": (path) => appendFileSync(path, talk(100, 200, 301, 200) + clear(500, 400) + talk(60, 200, 501, 500)),
    "half a record is added": (path) => appendFileSync(path, rewound.slice(0, -40)),
    "it is cut short": (path) => truncateSync(path, talk(40, 200).length),
    "another is put in its place": (path) => { writeFileSync(`${path}.new`, talk(30, 90, 700)); renameSync(`${path}.new`, path); },
    "it is rewritten at the same size": (path) => { writeFileSync(path, start.replaceAll("prompt 1", "PROMPT 1")); utimesSync(path, new Date(), new Date(Date.now() + 5000)); },
    "only its times move": (path) => utimesSync(path, new Date(), new Date(Date.now() + 5000)),
  };
  for (const [name, change] of Object.entries(changes)) {
    it(`shows what a new reader finds, whenever ${name}`, async () => {
      threshold = scanAheadForTests(4096);
      let places = 0;
      for (let place = 0; ; place += 1) {
        const path = sessionPath();
        writeFileSync(path, start);
        let turn = 0, changed = false, on = true;
        const other = (): void => {
          if (!on) return;
          if (turn++ === place) { change(path); changed = true; }
          else setImmediate(other);
        };
        setImmediate(other);
        const first = look(path).catch((error: Error) => error.name);
        const second = look(path).catch((error: Error) => error.name);
        const read = await first;
        await second;
        on = false;
        if (!changed) break;
        places += 1;
        // a replaced transcript is authorized afresh by the next look
        if (typeof read === "string") expect({ name, place, read }).toEqual({ name, place, read: "ConversationReadPending" });
        const page = shown(await look(path));
        expect({ place, page }).toEqual({ place, page: shown(afresh(path)) });
      }
      expect(places).toBeGreaterThan(5);
    });
  }

  /** two windows of 16 MiB and what is written over them: the scan has read the first when the second is another file's */
  const early = talk(9, 2 * MB), late = talk(6, 10, 40, 19);
  const long = early + talk(10, 2 * MB, 10, 9) + late;
  const rewritten: Record<string, string> = {
    "a /clear is put into its first window": early + clear(30, 9) + talk(10, 2 * MB, 10, 30) + late + user(70, 45, "one more"),
    "its first record is another one": user(1, null, "another start") + long.slice(long.indexOf("\n") + 1) + user(70, 45, "one more"),
  };
  for (const [name, text] of Object.entries(rewritten)) {
    it(`shows what a new reader finds of a long one, whenever ${name}`, async () => {
      const path = sessionPath();
      writeFileSync(path, text);
      const whole = shown(afresh(path));
      forgetTranscriptState();
      writeFileSync(path, long);
      let turns = 0, counting = true;
      const count = (): void => { turns += 1; if (counting) setImmediate(count); };
      setImmediate(count);
      await look(path);
      counting = false;
      // the first change comes once the first window is read and the second is not; the others spread over all of it
      for (let part = -1; part < 10; part += 1) {
        const place = part === -1 ? -1 : Math.floor(part * turns / 10);
        forgetTranscriptState();
        writeFileSync(path, long);
        let turn = 0, changed = false, on = true;
        const other = (): void => {
          if (!on) return;
          if (turn++ === place) { writeFileSync(path, text); changed = true; }
          else setImmediate(other);
        };
        setImmediate(other);
        let read: Awaited<ReturnType<typeof look>> | string;
        await judged(async () => { read = await look(path).catch((error: Error) => error.name); }, () => { if (place === -1) { writeFileSync(path, text); changed = true; } });
        on = false;
        if (part === -1) expect(changed).toBe(true);
        if (!changed) continue;
        if (typeof read! === "string") expect({ place, read }).toEqual({ place, read: "ConversationReadPending" });
        else expect({ place, page: shown(read) }).toEqual({ place, page: whole });
        expect({ place, page: shown(await look(path)) }).toEqual({ place, page: whole });
      }
    }, 60_000);
  }

  it("keeps the scan of a long one that only grows meanwhile", async () => {
    const path = sessionPath();
    writeFileSync(path, long);
    const still = await judged(() => look(path));
    forgetTranscriptState();
    const read = await judged(() => look(path), () => appendFileSync(path, user(70, 45, "one more")));
    expect(read.all).toBeLessThan(still.all + 2 * MB);
    expect(shown(await look(path))).toEqual(shown(afresh(path)));
  }, 30_000);

  it("serves the picture the file holds by now to a lookup that waits for the scan", async () => {
    const ordinary = longTranscriptForTests(1);
    try {
      const picture = (data: string) => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
      const png = (text: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(text)]).toString("base64");
      const end = user(70, 45, picture(png("old"))) + answer(71, 70, "seen");
      const path = sessionPath();
      writeFileSync(path, long + end);
      let lookup: ReturnType<typeof transcriptImageAsync> | undefined;
      await judged(() => look(path), () => {
        writeFileSync(path, user(70, null, picture(png("new"))) + long + end + user(72, 71, "one more"));
        lookup = transcriptImageAsync(path, `${id(70)}:0`);
      });
      expect(Buffer.from((await lookup)!.bytes).toString("base64")).toBe(png("new"));
    } finally { ordinary(); }
  }, 30_000);

  describe("read part way before", () => {
    const picture = (data: string) => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
    const png = (text: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(text)]).toString("base64");
    const first = user(1, null, "x".repeat(400)), head = answer(2, 1, "y".repeat(100_000));
    const base = first + head + talk(11, 2 * MB, 3, 2) + talk(1, 0, 14, 13), rest = talk(9, 2 * MB, 15, 14);
    const old = user(70, 23, picture(png("old"))) + answer(71, 70, "seen"), more = user(72, 71, "one more");
    /** the picture's record where the first one was, as long as that one */
    const early = user(70, null, picture(png("new")));
    const swapped = `${early.slice(0, -2)}${" ".repeat(first.length - early.length)}}\n`;
    const rewrites: Record<string, string> = {
      "with a /clear in what was read": first + head + talk(11, 2 * MB, 3, 2) + clear(30, 13) + talk(1, 0, 14, 30) + rest + old + more,
      "in its first record alone": swapped + (base + rest + old + more).slice(first.length),
    };
    const befores: Record<string, (path: string) => Promise<void>> = {
      "a look at it when it was shorter": async (path) => {
        writeFileSync(path, base);
        await look(path);
        appendFileSync(path, rest + old);
      },
      "a look that was given up": async (path) => {
        writeFileSync(path, base + rest + old);
        const gone = new AbortController();
        await judged(() => look(path, { signal: gone.signal }), () => gone.abort());
      },
    };
    for (const [before, prepare] of Object.entries(befores)) for (const [how, text] of Object.entries(rewrites)) {
      it(`shows what a new reader finds when it is rewritten ${how} while its scan waits, after ${before}`, async () => {
        const ordinary = longTranscriptForTests(1);
        try {
          const path = sessionPath();
          await prepare(path);
          const kept = clearScans.get(path)!.scanned;
          expect(kept).toBeGreaterThan(10 * MB);
          expect(kept).toBeLessThan(statSync(path).size - MB);
          const handle = await open(path);
          const reads = Object.getPrototypeOf(handle) as { read: (into: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }> };
          await handle.close();
          const readFile = reads.read;
          let lookup: ReturnType<typeof transcriptImageAsync> | undefined;
          const spy = spyOn(reads, "read").mockImplementation(async function (this: typeof reads, ...at) {
            const done = await readFile.apply(this, at);
            // the bytes that say whether the kept part fits are read, and the scan has yet to take its turn
            if (lookup === undefined && at[2] === 64 && at[3] === kept - 64) {
              writeFileSync(path, text);
              lookup = transcriptImageAsync(path, `${id(70)}:0`);
            }
            return done;
          });
          const page = await look(path).finally(() => spy.mockRestore());
          expect(lookup).toBeDefined();
          const served = await lookup, later = await look(path);
          forgetTranscriptState();
          const whole = shown(afresh(path));
          expect(shown(page)).toEqual(whole);
          expect(shown(later)).toEqual(whole);
          forgetTranscriptState();
          expect(served && Buffer.from(served.bytes).toString()).toEqual(Buffer.from((await transcriptImageAsync(path, `${id(70)}:0`))!.bytes).toString());
        } finally { ordinary(); }
      }, 30_000);
    }
  });

  it("serves the picture a lookup beside it asks for", async () => {
    threshold = scanAheadForTests(4096);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const path = sessionPath();
    writeFileSync(path, start + user(301, 200, [{ type: "image", source: { type: "base64", media_type: "image/png", data: png } }]) + answer(302, 301, "seen"));
    const [page, picture, again] = await Promise.all([look(path), transcriptImageAsync(path, `${id(301)}:0`), look(path)]);
    expect(Buffer.from(picture!.bytes).toString("base64")).toBe(png);
    expect(shown(page)).toEqual(shown(again));
    expect(shown(page)).toEqual(shown(afresh(path)));
  });
});

describe("other agents' transcripts", () => {
  const said = (n: number, role: string, text: string) => `${JSON.stringify({ type: "message", id: String(n), message: { role, content: [{ type: "text", text }] } })}\n`;
  const lines = (clearType: string) => Array.from({ length: 300 }, (_, n) => n === 150 ? `${JSON.stringify({ type: clearType, customType: clearType })}\n` : said(n, n % 2 === 0 ? "user" : "assistant", `text ${n} ${"x".repeat(300)}`)).join("")
    + `${JSON.stringify({ type: "model_change", provider: "p", modelId: "m2" })}\n${said(301, "user", "last")}`;
  for (const source of ["omp-transcript", "omo-transcript"] as const) {
    it(`${source}: a scan ahead finds what one go finds`, async () => {
      threshold = scanAheadForTests(4096);
      const path = sessionPath();
      writeFileSync(path, lines("context_clear"));
      const whole = shown(afresh(path, source));
      const { id: _, read: __, ...kept } = clearScans.get(path)!;
      forgetTranscriptState();
      expect(shown(await look(path, { source }))).toEqual(whole);
      expect(clearScans.get(path)!).toMatchObject(kept);
    });
  }
  for (const source of ["omp-transcript", "omo-transcript"] as const) {
    it(`${source}: serves the picture the page shows to a lookup asked for while it is scanned`, async () => {
      const png = (text: string) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(text)]).toString("base64");
      const prompt = (text: string, data: string) => `${JSON.stringify({ type: "message", id: "u1", message: { role: "user", content: [{ type: "text", text }, { type: "image", mimeType: "image/png", data }] } })}\n`;
      const path = sessionPath();
      writeFileSync(path, prompt("before", png("old")) + Array.from({ length: 300 }, (_, n) => said(n, n % 2 === 0 ? "user" : "assistant", "x".repeat(20_000))).join(""));
      const handle = await open(path);
      const reads = Object.getPrototypeOf(handle) as { read: (into: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }> };
      await handle.close();
      const readFile = reads.read;
      let lookup: ReturnType<typeof ompTranscriptImage> | undefined;
      const spy = spyOn(reads, "read").mockImplementation(async function (this: typeof reads, ...at) {
        const done = await readFile.apply(this, at);
        // the first read of the scan: what settles the revision reads less at a time
        if (lookup === undefined && at[2] === MB) {
          lookup = ompTranscriptImage(path, "pi-prompt:u1:0", null, source);
          appendFileSync(path, `${JSON.stringify({ type: "custom", customType: "context_clear" })}\n${prompt("after", png("new"))}`);
        }
        return done;
      });
      const page = await look(path, { source }).finally(() => spy.mockRestore());
      expect(lookup).toBeDefined();
      expect(page!.turns.map((turn) => turn.parts.flatMap((part) => part.kind === "text" ? [part.text.slice(0, 20)] : []))).toEqual([["after"]]);
      expect(Buffer.from((await lookup)!.bytes).toString("base64")).toBe(png("new"));
    });
  }
});
