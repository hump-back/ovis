import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createOffThreadQueue, serveOffThread, type WorkerLike } from "./offThread.ts";

const BUDGET_MS = 2_000;

/** The worker's own side, run by the test: its script has loaded once it is `up`, and it answers when told to. */
class HandWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  ended = false;
  private readonly asked: unknown[] = [];
  private handler: ((event: MessageEvent) => void) | null = null;
  postMessage(message: unknown): void { this.asked.push(message); }
  terminate(): void { this.ended = true; }
  up(): void { this.inWorker(() => { serveOffThread<string, string>((text) => ({ result: text.toUpperCase() })); }); }
  answer(): void { this.inWorker(() => { for (const data of this.asked.splice(0)) this.handler!({ data } as MessageEvent); }); }
  /** Runs `code` with this worker's own `onmessage` and `postMessage` as the globals, as a worker's script has them. */
  private inWorker(code: () => void): void {
    const names = ["onmessage", "postMessage"] as const;
    const page = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, "onmessage", { configurable: true, set: (handler: typeof this.handler) => { this.handler = handler; } });
    Object.defineProperty(globalThis, "postMessage", { configurable: true, value: (data: unknown) => { this.onmessage?.({ data } as MessageEvent); } });
    try { code(); }
    finally {
      names.forEach((name, at) => {
        if (page[at] === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, page[at]);
      });
    }
  }
}

let workers: HandWorker[] = [];
const queue = () => createOffThreadQueue<string, string>(() => {
  const worker = new HandWorker();
  workers.push(worker);
  return worker;
}, BUDGET_MS);

beforeEach(() => { workers = []; jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test("the time a worker takes to load is not the text's: one that loads slowly still answers", async () => {
  const job = queue()("a");
  jest.advanceTimersByTime(BUDGET_MS * 3);
  expect(workers.map((worker) => worker.ended)).toEqual([false]);
  workers[0]!.up();
  jest.advanceTimersByTime(BUDGET_MS - 1);
  workers[0]!.answer();
  expect(await job.promise).toBe("A");
});

test("a text past its time ends the worker, and the next text has a new one with all of its own time", async () => {
  const ask = queue();
  const stuck = ask("a");
  const next = ask("b");
  workers[0]!.up();
  jest.advanceTimersByTime(BUDGET_MS);
  expect(await stuck.promise).toBeNull();
  expect(workers.map((worker) => worker.ended)).toEqual([true, false]);
  // a word of the ended worker is not the new one's
  workers[0]!.up();
  jest.advanceTimersByTime(BUDGET_MS * 3);
  expect(workers[1]!.ended).toBe(false);
  workers[1]!.up();
  workers[1]!.answer();
  expect(await next.promise).toBe("B");
});

test("a text for a worker that is up has its time from when it is asked", async () => {
  const ask = queue();
  const first = ask("a");
  workers[0]!.up();
  workers[0]!.answer();
  expect(await first.promise).toBe("A");
  const stuck = ask("b");
  jest.advanceTimersByTime(BUDGET_MS);
  expect(await stuck.promise).toBeNull();
  expect(workers[0]!.ended).toBe(true);
});

test("a worker that never loads and never fails is given up, and the next text asks for another", async () => {
  const ask = queue();
  const lost = ask("a");
  jest.advanceTimersByTime(60_000);
  expect(await lost.promise).toBeNull();
  const next = ask("b");
  expect(workers.map((worker) => worker.ended)).toEqual([true, false]);
  workers[1]!.up();
  workers[1]!.answer();
  expect(await next.promise).toBe("B");
});
