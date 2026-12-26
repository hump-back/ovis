/**
 * Formal TLA-ts model of `createOffThreadQueue` (`apps/web/src/lib/offThread.ts`), the queue in front of the page's
 * highlighting and Preview workers.
 *
 * Imports and drives the production queue directly. The worker is the model's: its script loads or fails, it takes a text
 * only once it is up, and it answers one or stays stuck in it. The page's timers are the model's too.
 *
 * Verifies:
 * - `aTextHasItsOwnTime`: a text is given up for its time only once its worker was up to work on it; the load is no text's time.
 * - `eachTextIsAnsweredOnce`: a text gets one result, its own.
 * - `oneTimerWhileATextRuns`: nothing runs without a timer that ends it, and none is left over.
 * - `everyTextEnds` (liveness): each text asked for gets a result, whatever its worker does. The only fairness is that a
 *   timer of the page runs.
 *
 * Bounds: 2 texts (3 with `--full`), 2 workers that may fail to load. Times are only told apart as a load's and a text's.
 * Left out: a text taken back while it waits (`cancel`), and `transfer`.
 *
 * Traceability: `apps/web/src/lib/offThread.ts`
 */
import { createOffThreadQueue, type WorkerLike } from "../apps/web/src/lib/offThread.ts";
import { FULL } from "./bounds.ts";

const TEXTS = FULL ? 3 : 2;
const BUDGET_MS = 2_000;

interface Script { page: WorkerLike; up: boolean; ended: boolean; asked: { id: number; request: number }[] }
interface Timer { readonly ms: number; readonly run: () => void }

let timers: Timer[] = [];
const workers: Script[] = [];
const results: ("waits" | "answered" | "given-up")[] = [];
let badLoads = 0;
let violation: string | null = null;

const setTimer = (run: () => void, ms: number): Timer => {
  const timer = { ms, run };
  timers.push(timer);
  return timer;
};
const page = globalThis as unknown as { setTimeout: typeof setTimer; clearTimeout: (timer: Timer) => void };
page.setTimeout = setTimer;
page.clearTimeout = (timer) => { timers = timers.filter((other) => other !== timer); };

const queue = createOffThreadQueue<number, number>(() => {
  const script: Script = { page: { postMessage: () => {}, terminate: () => {}, onmessage: null, onerror: null }, up: false, ended: false, asked: [] };
  script.page.postMessage = (message) => { script.asked.push(message as Script["asked"][number]); };
  script.page.terminate = () => { script.ended = true; };
  workers.push(script);
  return script.page;
}, BUDGET_MS);

const running = (): Script | undefined => { const last = workers.at(-1); return last?.ended === false ? last : undefined; };
const tell = (script: Script, data: unknown): void => { script.page.onmessage?.({ data } as MessageEvent); };

export const ask = (): void => {
  if (results.length >= TEXTS) return;
  const text = results.length;
  results.push("waits");
  void queue(text).promise.then((result) => {
    if (results[text] !== "waits") violation ??= `text ${String(text)} was answered twice`;
    if (result !== null && result !== text) violation ??= `text ${String(text)} got the answer of text ${String(result)}`;
    results[text] = result === null ? "given-up" : "answered";
  });
};

/** The script has run. A worker already ended may have said so just before. */
export const load = (worker: 0 | 1 | 2): void => {
  const script = workers[worker];
  if (script === undefined || script.up) return;
  script.up = true;
  tell(script, "up");
};

export const failToLoad = (): void => {
  const script = running();
  if (script === undefined || script.up || badLoads >= 2) return;
  badLoads += 1;
  script.page.onerror?.({} as Event);
};

/** A worker answers its text. One already ended may have answered just before. */
export const answer = (worker: 0 | 1 | 2): void => {
  const script = workers[worker];
  if (!script?.up) return;
  const asked = script.asked.shift();
  if (asked !== undefined) tell(script, { id: asked.id, result: asked.request });
};

/**
 * The page's timers run.
 * @fair
 */
export const fire = (): void => {
  const timer = timers.shift();
  if (timer === undefined) return;
  const loaded = running()?.up === true;
  if (loaded !== (timer.ms === BUDGET_MS)) violation ??= loaded ? "a text was given a load's time" : "a text's time ran out while its worker loaded";
  timer.run();
};

export const nothingWrongWasDone = (): boolean => violation === null;
export const oneTimerWhileATextRuns = (): boolean => timers.length === (results.includes("waits") ? 1 : 0);

const _noneWaits = (): boolean => !results.includes("waits");
void _noneWaits;
/** @leadsTo _noneWaits */
export const everyTextEnds = (): boolean => results.includes("waits");
