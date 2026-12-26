/**
 * The page an agent's control drives (browser-control.ts): a tab of the agent's browser, a headless Chrome this server
 * runs on this PC (AgentBrowser). The server speaks the Chrome DevTools Protocol to it over the pipe Chrome opens on its
 * file descriptors 3 and 4 (`--remote-debugging-pipe`), so no port is opened that another program on this PC could
 * reach. The page may be any web page, and goes wherever its links, redirects and windows take it.
 *
 * The browser keeps one profile, the agent profile, in a folder of Ovis's state (AGENT_BROWSER_DIR), never the PC
 * user's own browser profile: what an agent signs in to there stays signed in for the next control. A control may ask
 * for a fresh profile instead: its page then opens in a browser context of its own (`Target.createBrowserContext`),
 * empty, kept in memory and gone with the control. The browser runs while a control has a page in it, and is asked to
 * close over that pipe (`Browser.close`, so it writes its profile out and takes its lock off it) once the last one
 * ends. The agent drives its one page; a window that page opens stays inside this browser, the page is brought back in
 * front of it, and it is closed with the page. An agent's own DevTools Protocol connection (agent-cdp.ts) gets sessions
 * of its own on its page (PageWire), beside the one the server draws the panel's frames on.
 *
 * A page is CONTROL_VIEWPORT large, or as large and as sharp as it is shown to a person (`view`). For that each has a
 * window of its own in Chrome, on a headless screen of its own, which is made as sharp as theirs.
 *
 * Chrome's sandbox stays on. Where it cannot start (a container, a distribution that restricts user namespaces), the
 * control is refused unless the person running Ovis set OVIS_BROWSER_NO_SANDBOX=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readlinkSync, rmdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CONTROL_VIEWPORT, type ControlFrame } from "../../../../packages/protocol/browser-control.ts";

/** A message of the DevTools Protocol that answers nothing: an event of the browser, or with `sessionId` of a session. */
export interface CdpEvent { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId?: string }
/** A window's size in CSS pixels, and how many dots of its screen are one of them across. */
export interface PageView { readonly width: number; readonly height: number; readonly sharpness: number }
/** Input as the DevTools Protocol takes it, its points in the page's CSS pixels. */
export type InputCall = readonly [method: `Input.${string}`, params: Record<string, unknown>];
/** Chrome's answer to a call, as it gave it. */
export type CdpReply = { readonly result: Record<string, unknown> } | { readonly error: { readonly code: number; readonly message: string; readonly data?: unknown } };

/**
 * The page's DevTools Protocol for an agent's own connection to it (agent-cdp.ts, which decides what goes through):
 * sessions of the agent's own on the page, apart from the one this server draws the panel's frames on.
 */
export interface PageWire {
  readonly targetId: string;
  /** a new flat session on the page; its events come with its ID */
  attach(): Promise<string>;
  detach(sessionId: string): void;
  /**
   * A call on a session; `answer` hears Chrome's reply in its place among the events, before the next one is heard. The
   * function returned cancels it: no answer is heard for it after that.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void): () => void;
  /** stops the page that is on its way, whichever session asked for it */
  stopLoading(): void;
  /** hears every event of the browser, those of this server's own session included: the listener keeps its own */
  listen(listener: (event: CdpEvent) => void): () => void;
  /** the browser's `Browser.getVersion` */
  version(): Promise<Record<string, unknown>>;
  /** the page's `Target.getTargetInfo` */
  info(): Promise<Record<string, unknown>>;
}

export interface ControlledPage {
  readonly targetId: string;
  readonly wire: PageWire;
  url(): string;
  title(): string;
  /** whether it is on its way, and whether the page has others before it and after it to go to */
  way(): { readonly loading: boolean; readonly back: boolean; readonly forward: boolean };
  /** its size now, in CSS pixels */
  size(): { readonly width: number; readonly height: number };
  /** gives it the size of a window that shows it, or with null its own again; over as `input` is */
  view(view: PageView | null): Promise<void>;
  /**
   * Input to it, all sent at once and in this order: nothing comes between, and it waits for nothing, not for a page on its
   * way either. Over once Chrome has handed it to the page, or once another page has come or this one is closed: Chrome says
   * nothing of some that was under way then. It fails after `waitMs`, though the page may still take it; without, it is
   * waited for however long that takes.
   */
  input(calls: readonly InputCall[], waitMs?: number): Promise<void>;
  /** has it go where a person wants it; over as `input` is, and not only once that page is there in whole */
  go(to: { readonly url: string } | "back" | "forward" | "reload"): Promise<void>;
  /** waits for the page's load, unless `signal` ends the wait first (the person took the page) */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  /** asks the page itself for its address and title, which waits for one on its way: what was just done there may have changed them */
  look(): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  /** the viewport as a PNG of one pixel to each of its CSS pixels, base64, and its size in it */
  screenshot(): Promise<{ readonly data: string; readonly width: number; readonly height: number }>;
  close(): void;
}

export interface PageEvents {
  /** each frame the browser draws of the page */
  readonly onFrame: (frame: ControlFrame) => void;
  /** its address, its title or its way changed */
  readonly onChange?: (() => void) | undefined;
  /** the page or its browser ended without being closed */
  readonly onExit: () => void;
}

export interface PageOptions {
  /** an empty profile of the page's own, gone with it, instead of the agent profile */
  readonly fresh?: boolean | undefined;
}

export type OpenPage = (events: PageEvents, options?: PageOptions) => Promise<ControlledPage>;

/** The agent profile's folder, in Ovis's state folder. */
export const AGENT_BROWSER_DIR = "agent-browser";
const LOAD_WAIT_MS = 30_000;
/**
 * How long the acknowledgement of a frame is held back. Chrome sends FRAMES_AHEAD frames that wait for theirs and drops
 * what it draws meanwhile, so a page that scrolls or animates is shown at about 22 frames a second: at its own rate (up
 * to 60) the frames' decoding, here and in the window that shows them, took turns with the terminal and doubled its
 * slowest key echoes.
 */
const FRAME_GAP_MS = 100;
const FRAMES_AHEAD = 3;
const FRAME = { format: "jpeg", quality: 60 };
/**
 * How long a page rests before it is taken as it is (catchUp), and how long at most where that showed nothing new again and
 * again: a page that draws the same picture anew every quarter of a second was taken 3.5 times a second, for a sixth of
 * a processor.
 */
const REST_MS = 2 * FRAME_GAP_MS;
const MOST_REST_MS = 8 * REST_MS;
/** So many dots a frame has at most, for which a very large window is less sharp: a device's connection takes no message over 3 MiB. */
const MOST_DOTS = 4_000_000;
/** How long after a page has shown something new the browser is asked for its title and its way: they may be others with it. */
const ASK_MS = 200;
/** How long after another page has come a picture of the one before may still come (measured: 124 ms); every second one never does. */
const LATE_MS = 500;
/** How long the page has to say where it is scrolled to (a very busy one: 120 ms), before its last frame is taken at its word. */
const SAYS_MS = 200;
const CALL_WAIT_MS = 30_000;
/** How long an agent's own call waits (agent-cdp.ts): its tool sets its own waits, which may be longer than this server's. */
const AGENT_CALL_WAIT_MS = 10 * 60_000;
/** How long a browser asked to close has to write its profile out before it is killed. */
const CLOSE_WAIT_MS = 5_000;
/** How long the last words of a browser that ended as it started are waited for: they say why it did. */
const LAST_WORDS_MS = 500;
/** What Chrome keeps in a profile while it runs on it: who has it, and the socket and cookie another start reaches it by. */
const PROFILE_LOCK = "SingletonLock";
const PROFILE_SOCKET = "SingletonSocket";
const PROFILE_COOKIE = "SingletonCookie";
/**
 * The code Chrome ends with when it leaves the profile to the browser that has it (its RESULT_CODE_PROFILE_IN_USE):
 * measured for a browser that runs on this PC, and for a lock that names another PC.
 */
const PROFILE_IN_USE = 21;

/** Where Chrome, Chromium, Edge or Brave is on this PC: OVIS_CHROME_PATH when set, else the usual places. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env["OVIS_CHROME_PATH"];
  if (named) return existsSync(named) ? named : null;
  for (const name of ["google-chrome-stable", "google-chrome", "chromium-browser", "chromium", "brave-browser", "microsoft-edge", "chrome"]) {
    const found = Bun.which(name);
    if (found) return found;
  }
  const programs = [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"]].filter((dir): dir is string => dir !== undefined);
  const places = process.platform === "darwin"
    ? ["Google Chrome.app/Contents/MacOS/Google Chrome", "Chromium.app/Contents/MacOS/Chromium", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Brave Browser.app/Contents/MacOS/Brave Browser"]
      .flatMap((app) => [join("/Applications", app), join(env["HOME"] ?? "", "Applications", app)])
    : process.platform === "win32"
      ? programs.flatMap((dir) => [join(dir, "Google", "Chrome", "Application", "chrome.exe"), join(dir, "Microsoft", "Edge", "Application", "msedge.exe")])
      : [];
  return places.find((place) => existsSync(place)) ?? null;
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Space: { code: "Space", keyCode: 32, text: " " },
  Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, Escape: { code: "Escape", keyCode: 27 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
};

const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}): InputCall => ["Input.dispatchMouseEvent", { type, x, y, ...more }];
/** The mouse goes to a point, and is pressed and let go there. */
export const clicked = (x: number, y: number): InputCall[] =>
  [mouse("mouseMoved", x, y), ...["mousePressed", "mouseReleased"].map((type) => mouse(type, x, y, { button: "left", clickCount: 1 }))];
export const wheeled = (x: number, y: number, deltaX: number, deltaY: number): InputCall => mouse("mouseWheel", x, y, { deltaX, deltaY });
export const typed = (text: string): InputCall => ["Input.insertText", { text }];
/** A key by its name in KEYS, or one character, pressed and let go. */
export function pressed(name: string): InputCall[] {
  const { text, keyCode, ...named } = KEYS[name] ?? { text: name, keyCode: undefined };
  const key = { key: name === "Space" ? " " : name, ...named, ...(keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode }) };
  return [["Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", ...key, ...(text === undefined ? {} : { text, unmodifiedText: text }) }], ["Input.dispatchKeyEvent", { type: "keyUp", ...key }]];
}
/** A call's points where Chrome shows a page `dots` times its size, and takes them so; those of a drag alone it takes in the page's own. */
function inDots(method: string, params: Record<string, unknown>, dots: number): Record<string, unknown> {
  if (dots === 1 || !method.startsWith("Input.") || method === "Input.dispatchDragEvent") return params;
  const point = <Part extends Record<string, unknown>>({ x, y, ...rest }: Part): Record<string, unknown> => ({ ...rest, ...(typeof x === "number" ? { x: x * dots } : {}), ...(typeof y === "number" ? { y: y * dots } : {}) });
  const { touchPoints } = params;
  return { ...point(params), ...(Array.isArray(touchPoints) ? { touchPoints: touchPoints.map(point) } : {}) };
}
/** The width and height of a JPEG by its header. */
function sizeOf(data: string): [number, number] | null {
  const header = Buffer.from(data.slice(0, 2_048), "base64");
  for (let at = 2; at + 9 <= header.length && header[at] === 0xff; at += 2 + header.readUInt16BE(at + 2)) {
    if (header[at + 1]! >= 0xc0 && header[at + 1]! <= 0xc2) return [header.readUInt16BE(at + 7), header.readUInt16BE(at + 5)];
  }
  return null;
}
/** The page's own size and sharpness, while no window gives it another. */
const OWN_VIEW: PageView = { ...CONTROL_VIEWPORT, sharpness: 1 };

interface Message { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code?: number; message: string; data?: unknown }; sessionId?: string }
type Listener = (params: Record<string, unknown>) => void;

/** The DevTools Protocol over Chrome's pipe: messages are JSON, each ended by a NUL byte; an event is heard by its session. */
class Pipe {
  private next = 0;
  private buffer = "";
  private readonly waiting = new Map<number, { answer(message: Message): void; timer: ReturnType<typeof setTimeout> | undefined }>();
  private readonly listeners = new Map<string, Set<Listener>>();
  /** what hears every event, whatever its session (PageWire.listen) */
  private readonly taps = new Set<(event: CdpEvent) => void>();
  private ended: Error | null = null;

  constructor(private readonly output: Writable, input: Readable) {
    // a write to a browser that is already gone fails. Its end, heard next, is what refuses the calls: the failed write
    // is no error of the host's own
    output.on("error", () => undefined);
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let at = this.buffer.indexOf("\0"); at >= 0; at = this.buffer.indexOf("\0")) {
        const text = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        let message: Message;
        // Chrome is trusted, but one bad message must not take the host down: it is left out
        try { message = JSON.parse(text) as Message; } catch { continue; }
        this.receive(message);
      }
    });
  }

  private receive(message: Message): void {
    if (message.id !== undefined) {
      const call = this.waiting.get(message.id);
      if (call === undefined) return;
      this.waiting.delete(message.id);
      clearTimeout(call.timer);
      call.answer(message);
      return;
    }
    if (message.method === undefined) return;
    const params = message.params ?? {};
    if (this.taps.size > 0) {
      const event: CdpEvent = message.sessionId === undefined ? { method: message.method, params } : { method: message.method, params, sessionId: message.sessionId };
      for (const tap of [...this.taps]) tap(event);
    }
    for (const listener of [...this.listeners.get(`${message.sessionId ?? ""}\n${message.method}`) ?? []]) listener(params);
  }

  /** Sends a call; `answer` hears its answer, or the error that stands for one, as soon as it comes, or after `waitMs`, which may be Infinity. Its number, or null. */
  private send(method: string, params: Record<string, unknown>, sessionId: string | undefined, waitMs: number, answer: (message: Message) => void): number | null {
    if (this.ended) {
      answer({ error: { message: this.ended.message } });
      return null;
    }
    const id = ++this.next;
    const timer = waitMs === Infinity ? undefined : setTimeout(() => {
      this.waiting.delete(id);
      answer({ error: { message: `${method} got no answer` } });
    }, waitMs);
    this.waiting.set(id, { answer, timer });
    this.output.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return id;
  }

  /** A call to the browser, or with `sessionId` to that page. */
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => this.send(method, params, sessionId, CALL_WAIT_MS, (message) => {
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result ?? {});
    }));
  }

  /**
   * An agent's own call (PageWire.forward), or one that is to last until it is answered: Chrome's answer as it gave it,
   * heard before the events that follow it, as a client of Chrome's own would hear them. The function returned drops the
   * call, its wait with it.
   */
  forward(method: string, params: Record<string, unknown>, sessionId: string, answer: (reply: CdpReply) => void, waitMs = AGENT_CALL_WAIT_MS): () => void {
    const id = this.send(method, params, sessionId, waitMs, ({ error, result }) => answer(error
      ? { error: { code: error.code ?? -32000, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } }
      : { result: result ?? {} }));
    return () => {
      const call = id === null ? undefined : this.waiting.get(id);
      if (id === null || call === undefined) return;
      clearTimeout(call.timer);
      this.waiting.delete(id);
    };
  }

  /** Every event, whatever its session. */
  tap(listener: (event: CdpEvent) => void): () => void {
    this.taps.add(listener);
    return () => this.taps.delete(listener);
  }

  /** The browser's events, or with `sessionId` that page's. */
  on(method: string, listener: Listener, sessionId?: string): () => void {
    const key = `${sessionId ?? ""}\n${method}`;
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }

  end(error: Error): void {
    this.ended ??= error;
    for (const [id, call] of this.waiting) {
      clearTimeout(call.timer);
      this.waiting.delete(id);
      call.answer({ error: { message: error.message } });
    }
  }
}

/** The page's own events for one load: resolves at its `load`, rejects when it did not load. */
function loaded(pipe: Pipe, sessionId: string, signal?: AbortSignal): { promise: Promise<void>; stop(): void } {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => reject(new Error("the page did not finish loading")), LOAD_WAIT_MS);
  const off = pipe.on("Page.loadEventFired", () => resolve(), sessionId);
  const abort = (): void => reject(new Error("the wait for the page was stopped"));
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const stop = (): void => { clearTimeout(timer); off(); signal?.removeEventListener("abort", abort); };
  void promise.then(stop, stop);
  return { promise, stop };
}

/** The agent's browser while it runs: its pipe, and the end of each page in it, heard when the browser ends on its own. */
interface Running {
  readonly pipe: Pipe;
  readonly gone: Promise<void>;
  readonly exits: Set<() => void>;
  /** the spots beside its own screen where a page's is, or null where it has none for them */
  readonly spots: Set<number> | null;
  /** asks it to close, and kills it if it has not within CLOSE_WAIT_MS */
  close(): void;
}

/** Where a link in the profile points, or null where there is none by that name. */
function linkIn(profile: string, name: string): string | null {
  try { return readlinkSync(join(profile, name)); } catch { return null; }
}

/** The lock Chrome writes on the profile it runs on: the PC's name, as `gethostname` gives it, and its own process number. */
const lockOf = (pid: number): string => `${hostname()}-${pid}`;

/**
 * Takes away what the browser `pid` left in the profile when it ended without closing (it was killed, or it crashed):
 * its lock, and the socket it kept for the profile, with that socket's folder in the temp folder. A browser that
 * closed took them away itself. Left there, they are the next start's to judge, by the PC's name and that process
 * number: under another name Chrome refuses the profile until someone deletes the lock, and a process of Chrome's own
 * name that has the number by then is waited on for 20 s and killed.
 *
 * Nothing is taken unless the lock reads as that browser's own, in full. Any other lock is another browser's, and so
 * are the socket and the cookie beside it: a browser on a PC that shares this folder may well have the same number.
 */
function clearLock(profile: string, pid: number): void {
  if (linkIn(profile, PROFILE_LOCK) !== lockOf(pid)) return;
  const socket = linkIn(profile, PROFILE_SOCKET);
  const folder = socket !== null && basename(socket) === PROFILE_SOCKET ? dirname(socket) : null;
  try {
    for (const name of [PROFILE_SOCKET, PROFILE_COOKIE, PROFILE_LOCK]) rmSync(join(profile, name), { force: true });
    if (folder !== null) for (const name of [PROFILE_SOCKET, PROFILE_COOKIE]) rmSync(join(folder, name), { force: true });
  } catch (error) {
    console.warn(`Could not clear what the agent's browser left in ${profile}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (folder === null) return;
  // the folder Chrome made for its socket held those two alone: with anything else in it, it is not this browser's to remove
  try { rmdirSync(folder); } catch { /* it stays */ }
}

async function startBrowser(profile: string): Promise<Running> {
  const chrome = findChrome();
  if (chrome === null) throw new Error("no Chrome, Chromium, Edge or Brave found (set OVIS_CHROME_PATH)");
  // the profile holds the agent's sign-ins: this user's alone, a folder made by an earlier release or by hand included
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(profile, 0o700);
  const args = [
    "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-sync", "--disable-component-update", "--mute-audio",
    // every agent's page stays a page in front, whatever windows it opens: none of its input or drawing is held back
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling",
    // each page has a window (openTab), and nobody sees the buttons and the menu for which Chrome runs a page of its own in each
    "--disable-features=WebUIReloadButton,WebUIOmniboxPopup",
    `--window-size=${CONTROL_VIEWPORT.width},${CONTROL_VIEWPORT.height}`,
    // On Linux Chrome asks the desktop keyring for the key it locks cookies with, and starts no request until it has an
    // answer: a keyring that is locked, or that no one can unlock on a PC with no screen, held every page at about:blank
    // with each read and load timing out. The key is then Chrome's own, and the profile folder (0700) is what guards it.
    ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    ...(process.env["OVIS_BROWSER_NO_SANDBOX"] === "1" ? ["--no-sandbox"] : []),
    "about:blank",
  ];
  const child: ChildProcess = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  // a process that could not be started reports `error` and may never report `exit`
  let failed: (Error & { code?: string }) | undefined;
  let code: number | null | undefined;
  const gone = new Promise<void>((resolve) => { child.once("exit", (exitCode) => { code = exitCode; resolve(); }); child.once("error", (error) => { failed = error; resolve(); }); });
  const [output, input] = [child.stdio[3], child.stdio[4]];
  if (output === null || output === undefined || input === null || input === undefined) {
    await gone;
    throw new Error(`the browser could not be started (${failed?.code ?? "no pipe"})`, { cause: failed });
  }
  let said = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => { said = (said + chunk).slice(-4_000); });
  const saidAll = new Promise<void>((resolve) => { if (child.stderr) child.stderr.once("end", () => resolve()); else resolve(); });
  const pipe = new Pipe(output as Writable, input as Readable);
  const exits = new Set<() => void>();
  let spots: Set<number> | null = new Set();
  let closing = false;
  let ended = false;
  void gone.then(() => {
    ended = true;
    pipe.end(new Error("the browser ended"));
    if (child.pid !== undefined) clearLock(profile, child.pid);
    if (!closing) for (const exit of [...exits]) exit();
  });
  const close = (): void => {
    if (closing) return;
    closing = true;
    // Asked over its pipe, the browser closes as it does by hand: its profile is written out, and its lock and socket
    // go with it. A SIGTERM is a session's end to Chrome on Linux, which then leaves at once with both left behind,
    // and on Windows it ends the browser with nothing written.
    void pipe.call("Browser.close").catch(() => undefined);
    const killer = setTimeout(() => child.kill("SIGKILL"), CLOSE_WAIT_MS);
    killer.unref();
    void gone.then(() => clearTimeout(killer));
  };
  try {
    // its answer, or null from a browser that ended before it gave one: its end is what refuses the call
    const started = await pipe.call("Target.getTargets").catch((error: unknown) => { if (ended) return null; throw error; });
    if (started === null) {
      // what it said last may still be on its way when its end is heard
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LAST_WORDS_MS);
        void saidAll.then(() => { clearTimeout(timer); resolve(); });
      });
      if (/No usable sandbox/.test(said)) throw new Error("Chrome has no usable sandbox here; set OVIS_BROWSER_NO_SANDBOX=1 to run the agent's browser without one");
      // By that code Chrome left the profile to the browser that has it. Its own lock, had it written one, went as it
      // ended (clearLock): the lock on the profile is that browser's. Without the code a lock there says nothing: one
      // a browser of this PC left behind gives way to the next start, and is still there if that start failed first
      const theirs = code === PROFILE_IN_USE ? linkIn(profile, PROFILE_LOCK) : null;
      throw new Error(theirs === null ? "the browser ended as it started" : `another browser has the agent profile (its lock ${join(profile, PROFILE_LOCK)} reads ${theirs})`);
    }
    await pipe.call("Target.setDiscoverTargets", { discover: true });
    // a headless shell leaves an agent's picture of a page unanswered that is on another screen than its first
    if (String((await pipe.call("Browser.getVersion"))["product"]).startsWith("Headless")) spots = null;
  } catch (error) {
    close();
    await gone;
    throw error;
  }
  return { pipe, gone, exits, spots, close };
}

/** A page of the running browser for one control; `released` is told once it is closed. */
async function openTab(running: Running, { onFrame, onChange, onExit }: PageEvents, fresh: boolean, mac: boolean, released: () => void): Promise<ControlledPage> {
  const { pipe } = running;
  const offs: (() => void)[] = [];
  /** the windows the page opened, and theirs: closed with it */
  const opened = new Set<string>();
  let context: string | undefined;
  let screenId: string | undefined;
  let spot = 1;
  while (running.spots?.has(spot)) spot += 1;
  running.spots?.add(spot);
  let targetId = "";
  let sessionId = "";
  let closed = false;
  const exit = (): void => { if (!closed) onExit(); };
  const teardown = (): void => {
    if (closed) return;
    closed = true;
    running.exits.delete(exit);
    for (const off of offs) off();
    const ends = (method: string, params: Record<string, unknown>) => pipe.call(method, params).catch(() => undefined);
    const windows = [...opened, ...(targetId === "" ? [] : [targetId])].map((id) => ends("Target.closeTarget", { targetId: id }));
    if (context !== undefined) windows.push(ends("Target.disposeBrowserContext", { browserContextId: context }));
    void Promise.all(windows).then(() => screenId === undefined ? undefined : ends("Emulation.removeScreen", { screenId })).then(() => running.spots?.delete(spot));
  };
  try {
    if (fresh) context = (await pipe.call("Target.createBrowserContext"))["browserContextId"] as string;
    // one without a screen of its own, as before Chrome 141, is a tab
    const at = { left: spot * CONTROL_VIEWPORT.width, top: 0, ...CONTROL_VIEWPORT };
    screenId = running.spots === null ? undefined : await pipe.call("Emulation.addScreen", at).then(({ screenInfo }) => (screenInfo as { id: string }).id, () => undefined);
    targetId = (await pipe.call("Target.createTarget", { url: "about:blank", ...(screenId === undefined ? {} : { newWindow: true, ...at }), ...(context === undefined ? {} : { browserContextId: context }) }))["targetId"] as string;
    // a window the page opens comes in front of it; the agent's page is brought back, as the one it drives
    offs.push(pipe.on("Target.targetCreated", (params) => {
      const info = params["targetInfo"] as { targetId: string; type: string; openerId?: string };
      if (info.type !== "page" || info.openerId === undefined || (info.openerId !== targetId && !opened.has(info.openerId))) return;
      opened.add(info.targetId);
      void pipe.call("Page.bringToFront", {}, sessionId).catch(() => undefined);
    }));
    // the page closed itself or crashed: there is no page left to drive
    const ended = (params: Record<string, unknown>): void => {
      opened.delete(params["targetId"] as string);
      if (params["targetId"] === targetId) exit();
    };
    offs.push(pipe.on("Target.targetDestroyed", ended), pipe.on("Target.targetCrashed", ended));
    sessionId = (await pipe.call("Target.attachToTarget", { targetId, flatten: true }))["sessionId"] as string;
    const call = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => pipe.call(method, params, sessionId);
    /** a call whose answer nobody waits for */
    const ask = (method: string, params?: Record<string, unknown>): void => { void call(method, params).catch(() => undefined); };
    await call("Page.enable");
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    /** what the page was asked and has not answered yet: Chrome says nothing of some that is under way as another page comes, or as this one is closed */
    const under = new Set<() => void>();
    offs.push(() => { for (const over of under) over(); });
    /** what a person asks for, or a window: over once Chrome has taken it, however long that takes, unless it is to fail after `waitMs` */
    const does = (method: string, params: Record<string, unknown> = {}, waitMs = Infinity): Promise<void> => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const drop = pipe.forward(method, params, sessionId, (reply) => { if ("error" in reply) reject(new Error(reply.error.message)); else resolve(); }, waitMs);
      under.add(resolve);
      return promise.finally(() => { under.delete(resolve); drop(); });
    };
    /** a picture, or undefined where there is none LATE_MS after another page has come */
    const answered = <T>(given: Promise<T>): Promise<T | undefined> => {
      const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
      const over = (): void => { setTimeout(() => resolve(undefined), LATE_MS); };
      under.add(over);
      void given.then(resolve, reject).finally(() => under.delete(over));
      return promise;
    };
    /**
     * What takes a picture of the page, and what sizes it, one after another: Chrome draws the page another way for a picture,
     * and at its end sets it back to what it was at the beginning, whatever size it was given meanwhile.
     */
    let turns: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(run: () => T | Promise<T>): Promise<T> => {
      const done = turns.then(() => run());
      turns = done.catch(() => undefined);
      return done;
    };
    /** how the page is drawn by now, and how it is to be once all before that have had their turn */
    let view = OWN_VIEW, wanted = OWN_VIEW;
    /** how sharp its screen is, and whether it can be sharper: from Chrome 147 on */
    let ratio = 1, sharp = screenId !== undefined;
    const plain = (): void => {
      sharp = false;
      void inTurn(setView);
    };
    /** Takes effect at once: no turn waits until it is `done`, which Chrome says with the next page where one is on its way. */
    const setView = (next = view): { done: Promise<unknown> } => {
      view = sharp || next.sharpness <= 1 ? next : { ...next, sharpness: 1 };
      const { width, height, sharpness } = view, before = ratio;
      // The screen is as sharp, or on a Mac, where that is a whole number, sharper, and the page shown smaller on it. Shown
      // larger than it is, on a screen less sharp, it is as sharp too, but Chrome takes the mouse to be further down then
      // while words are marked, and scrolls there by itself
      ratio = mac ? Math.ceil(sharpness) : Math.max(1, sharpness);
      const scale = sharpness / ratio, metrics = { width, height, deviceScaleFactor: sharpness, mobile: false };
      if (ratio !== before) void pipe.call("Emulation.updateScreen", { screenId, width: Math.round(CONTROL_VIEWPORT.width * ratio), height: Math.round(CONTROL_VIEWPORT.height * ratio), devicePixelRatio: ratio }).catch(() => { ratio = 1; if (sharp) plain(); });
      return { done: Promise.all([
        does("Emulation.setDeviceMetricsOverride", scale === 1 ? metrics : { ...metrics, scale, dontSetVisibleSize: true }),
        ...(scale === 1 ? [] : [does("Emulation.setVisibleSize", { width: Math.round(width * scale), height: Math.round(height * scale) })]),
      ]).catch(() => undefined) };
    };
    /** a picture as `asked` would have it by its turn, and how large the page is in it */
    const taken = (asked: () => Record<string, unknown> | Promise<Record<string, unknown>>) => inTurn(async () => {
      const { width, height } = view, picture = await answered(call("Page.captureScreenshot", await asked()));
      if (picture) return { data: picture["data"] as string, width, height };
      // Chrome does not set the page back then either
      setView();
      throw new Error("another page came");
    });
    setView();
    let url = "about:blank";
    let title = "";
    let loading = false;
    let past: { currentIndex: number; entries: readonly { id: number; url: string }[] } = { currentIndex: 0, entries: [] };
    const beside = (step: -1 | 1): number | undefined => {
      const entry = past.entries[past.currentIndex + step];
      // the empty page that the tab began on is none to go back to
      return entry === undefined || (step < 0 && past.currentIndex === 1 && entry.url === "about:blank") ? undefined : entry.id;
    };
    const way = () => ({ loading, back: beside(-1) !== undefined, forward: beside(1) !== undefined });
    const look = async (): Promise<void> => {
      const answer = await call("Runtime.evaluate", { expression: "[location.href, document.title]", returnByValue: true });
      [url, title] = (answer["result"] as { value: [string, string] }).value;
    };
    const is = ({ targetInfo }: Record<string, unknown>): void => {
      const info = targetInfo as { targetId: string; url: string; title: string };
      if (info.targetId !== targetId || (info.url === url && info.title === title)) return;
      if (info.url !== url) soon();
      ({ url, title } = info);
      onChange?.();
    };
    // the browser tells of each change of the page's address (setDiscoverTargets), whoever made it: an agent's own
    // DevTools Protocol connection, or the page itself
    offs.push(pipe.on("Target.targetInfoChanged", is));
    /** What it does not tell by itself: another title than the page came with, and what there is before the page and after it. */
    const asks = (): void => {
      void pipe.call("Target.getTargetInfo", { targetId }).then(is, () => undefined);
      void call("Page.getNavigationHistory").then((history) => {
        const before = way();
        past = history as typeof past;
        const now = way();
        if (now.back !== before.back || now.forward !== before.forward) onChange?.();
      }, () => undefined);
    };
    let later: ReturnType<typeof setTimeout> | undefined;
    const soon = (): void => {
      later ??= setTimeout(() => { later = undefined; asks(); }, ASK_MS);
    };
    offs.push(() => clearTimeout(later));
    const loads = (now: boolean) => ({ frameId }: Record<string, unknown>): void => {
      if (frameId !== targetId) return;
      loading = now;
      onChange?.();
      if (!now) asks();
    };
    offs.push(
      pipe.on("Page.frameNavigated", ({ frame }) => {
        if ((frame as { id: string }).id === targetId) for (const over of under) over();
      }, sessionId),
      pipe.on("Page.frameStartedLoading", loads(true), sessionId), pipe.on("Page.frameStoppedLoading", loads(false), sessionId),
      pipe.on("Page.navigatedWithinDocument", ({ frameId }) => { if (frameId === targetId) soon(); }, sessionId),
    );
    let last = "";
    /** how long the page is to rest before it is taken as it is: longer each time that has shown nothing new */
    let patience = REST_MS;
    const show = (data: string, { width, height }: { width: number; height: number } = view): void => {
      if (data === last) return;
      last = data;
      patience = REST_MS;
      onFrame({ data: `data:image/jpeg;base64,${data}`, width, height });
      soon();
    };
    /** Whether a picture is of the size a window gave the page, up to a dot: as that changes, and as a tool takes a picture of its own, others come between. */
    const fits = (data: string): boolean => {
      const [width, height] = sizeOf(data) ?? [0, 0], is = (dots: number, pixels: number): boolean => Math.abs(dots - pixels * view.sharpness) < 2;
      return view === OWN_VIEW || (is(width, view.width) && is(height, view.height));
    };
    /** how many in a row were not, though the page has long had that size */
    let astray = 0;
    /** the frames that wait for their acknowledgement, and whether Chrome may have dropped what it drew after them */
    let waiting = 0;
    let crowded = false;
    let rest: ReturnType<typeof setTimeout> | undefined;
    /** where the page was scrolled to in its last frame */
    let scrolled = { x: 0, y: 0 };
    /**
     * What Chrome dropped of a page that rests by now never comes by itself: shows the page as it is, unless a frame comes
     * first. The screencast runs on: stopped as another page comes, it does not start again.
     */
    const catchUp = (): void => {
      crowded = false;
      const before = last;
      let had = view;
      patience = Math.min(2 * patience, MOST_REST_MS);
      void taken(() => { had = view; return FRAME; }).then(({ data }) => {
        if (had !== view) return;
        astray = fits(data) ? 0 : astray + 1;
        if (!astray) { if (last === before) show(data); return; }
        // a Chrome that took it and yet draws the page no sharper
        if (astray > 1 && view.sharpness > 1) plain();
        crowded = true;
        rests();
      }, () => undefined);
    };
    const rests = (): void => {
      clearTimeout(rest);
      if (crowded) rest = setTimeout(catchUp, patience);
    };
    offs.push(() => clearTimeout(rest));
    offs.push(pipe.on("Page.screencastFrame", (params) => {
      const data = params["data"] as string;
      const metadata = params["metadata"] as { deviceWidth: number; deviceHeight: number; scrollOffsetX: number; scrollOffsetY: number };
      scrolled = { x: metadata.scrollOffsetX, y: metadata.scrollOffsetY };
      waiting += 1;
      // frames that show nothing new take their places too; a busy server may never see three wait at once
      crowded ||= waiting === FRAMES_AHEAD || (waiting > 1 && data !== last);
      if (view === OWN_VIEW) show(data, { width: metadata.deviceWidth, height: metadata.deviceHeight });
      else if (fits(data)) show(data);
      setTimeout(() => {
        waiting -= 1;
        ask("Page.screencastFrameAck", { sessionId: params["sessionId"] });
      }, FRAME_GAP_MS);
      rests();
    }, sessionId));
    await call("Page.startScreencast", FRAME);
    running.exits.add(exit);
    /** the agent's own sessions on the page itself, and not on a frame or a worker of it */
    const tools = new Set<string>();
    /** Where the page is scrolled to by now. It does not say while another one is on its way. */
    const place = (): Promise<typeof scrolled> => Promise.race([
      call("Page.getLayoutMetrics").then(({ cssVisualViewport }) => { const { pageX: x, pageY: y } = cssVisualViewport as { pageX: number; pageY: number }; return { x, y }; }),
      new Promise<typeof scrolled>((resolve) => { setTimeout(() => resolve(scrolled), SAYS_MS); }),
    ]);
    /** A picture as an agent asks for it, of one pixel to each of the page's where a window has it sharper: what it sees there is where it clicks. */
    const seen = (params: Record<string, unknown>) => taken(async () => {
      const { width, height, sharpness } = view;
      if (sharpness === 1) return params;
      const clip = params["clip"] as Record<string, unknown> | undefined ?? { ...await place(), width, height };
      return { ...params, clip: { ...clip, scale: (typeof clip["scale"] === "number" ? clip["scale"] : 1) / sharpness } };
    });
    const wire: PageWire = {
      targetId,
      attach: async () => {
        const session = (await pipe.call("Target.attachToTarget", { targetId, flatten: true }))["sessionId"] as string;
        tools.add(session);
        return session;
      },
      detach: (session) => {
        tools.delete(session);
        void pipe.call("Target.detachFromTarget", { sessionId: session }).catch(() => undefined);
        // a session that had set the view's size takes this server's with it as it ends
        void inTurn(setView);
      },
      forward: (method, params, session, answer) => {
        // while a window shows the page it has that one's size, whatever a tool sets
        if (wanted !== OWN_VIEW && (method === "Emulation.setDeviceMetricsOverride" || method === "Emulation.clearDeviceMetricsOverride")) {
          answer({ result: {} });
          return () => undefined;
        }
        if (method !== "Page.captureScreenshot" || !tools.has(session)) return pipe.forward(method, inDots(method, params, view.sharpness / ratio), session, answer);
        // heard to its end though nobody waits for it any more
        let waits = true;
        const hear = (reply: CdpReply): void => { if (waits) answer(reply); };
        // one on the tool's own session leaves the page no size but Chrome's own, one on this server's leaves it the window's
        if (wanted === OWN_VIEW) pipe.forward(method, params, session, (reply) => {
          hear(reply);
          if (view !== OWN_VIEW) void inTurn(setView);
        });
        else void seen(params).then(({ data }) => hear({ result: { data } }), ({ message }: Error) => hear({ error: { code: -32000, message } }));
        return () => { waits = false; };
      },
      stopLoading: () => ask("Page.stopLoading"),
      listen: (listener) => pipe.tap(listener),
      version: () => pipe.call("Browser.getVersion"),
      info: async () => (await pipe.call("Target.getTargetInfo", { targetId }))["targetInfo"] as Record<string, unknown>,
    };
    return {
      targetId,
      wire,
      url: () => url,
      title: () => title,
      way,
      size: () => ({ width: view.width, height: view.height }),
      async view(given) {
        const next = given === null ? OWN_VIEW : { ...given, sharpness: Math.min(given.sharpness, Math.sqrt(MOST_DOTS / (given.width * given.height))) };
        if ((next === OWN_VIEW) === (wanted === OWN_VIEW) && next.width === wanted.width && next.height === wanted.height && next.sharpness === wanted.sharpness) return;
        wanted = next;
        // Chrome may draw nothing for it, or stop at a size on the way to it
        crowded = true;
        patience = REST_MS;
        rests();
        const { done } = await inTurn(() => setView(next));
        await done;
      },
      async input(calls, waitMs) {
        await Promise.all(calls.map(([method, params]) => does(method, inDots(method, params, view.sharpness / ratio), waitMs)));
      },
      async go(to) {
        if (typeof to === "object") return does("Page.navigate", { url: to.url });
        if (to === "reload") return does("Page.reload");
        const entryId = beside(to === "back" ? -1 : 1);
        if (entryId !== undefined) await does("Page.navigateToHistoryEntry", { entryId });
      },
      look,
      async navigate(to, signal) {
        const load = loaded(pipe, sessionId, signal);
        // the person took the page: the load is stopped, and its answer (a slow server's headers) is not waited for
        const stopped = new Promise<never>((_, reject) => {
          const stop = (): void => { ask("Page.stopLoading"); reject(new Error("the wait for the page was stopped")); };
          if (signal?.aborted) stop();
          else signal?.addEventListener("abort", stop, { once: true });
        });
        stopped.catch(() => undefined);
        const asked = call("Page.navigate", { url: to });
        asked.catch(() => undefined);
        const answer = await Promise.race([asked, stopped]).catch((error: unknown) => { load.stop(); throw error; });
        if (typeof answer["errorText"] === "string" && answer["errorText"] !== "") {
          load.stop();
          await look().catch(() => undefined);
          throw new Error(answer["errorText"]);
        }
        // a change of the address within the same document fires no load
        if (answer["loaderId"] === undefined) load.stop();
        else await load.promise;
        await look();
      },
      async evaluate(script) {
        const answer = await call("Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true });
        if (answer["exceptionDetails"] !== undefined) throw new Error("the page's script failed");
        return (answer["result"] as { value?: unknown }).value;
      },
      screenshot: () => seen({ format: "png" }),
      close() {
        if (closed) return;
        teardown();
        released();
      },
    };
  } catch (error) {
    teardown();
    throw error;
  }
}

/**
 * The agent's browser on this PC, on the agent profile in `profile`: started for the first page asked of it and closed
 * once no page is left in it. A browser being closed is waited for before the next one starts, as both would take
 * the same profile.
 */
export class AgentBrowser {
  private current: Promise<Running> | null = null;
  private previous: Promise<void> = Promise.resolve();
  /** the pages open or being opened, in whichever browser */
  private pages = 0;

  constructor(private readonly profile: string, /** whose Chrome has screens of a whole number of dots to a pixel alone */ private readonly mac = process.platform === "darwin") {}

  private running(): Promise<Running> {
    if (this.current === null) {
      const starting = this.previous.then(() => startBrowser(this.profile));
      this.current = starting;
      // a browser that ended on its own, or never started, is not asked again
      void starting.then((running) => running.gone, () => undefined).then(() => { if (this.current === starting) this.current = null; });
    }
    return this.current;
  }

  private release(): void {
    this.pages -= 1;
    if (this.pages > 0 || this.current === null) return;
    const closing = this.current;
    this.current = null;
    this.previous = closing.then((running) => { running.close(); return running.gone; }, () => undefined);
  }

  readonly openPage: OpenPage = async (events, options) => {
    this.pages += 1;
    try {
      return await openTab(await this.running(), events, options?.fresh === true, this.mac, () => this.release());
    } catch (error) {
      this.release();
      throw error;
    }
  };
}
