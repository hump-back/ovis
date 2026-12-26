import { AsyncLocalStorage } from "node:async_hooks";

// Only the host interval, from submit receipt until its handler settles. Timers can overlap
// (especially during discovery), so summed RPC times are not a wall-clock breakdown.
type Metric = "process" | "snapshot" | "get" | "screen" | "write" | "other" | "roster" | "target";
type Timing = {
  event: "submit.timing";
  agent?: "agy" | "claude" | "codex" | "other";
  outcome?: "accepted" | "queued" | "refused" | "uncertain";
  lane_ms?: number;
  counts: Partial<Record<Metric, number>>;
  sum_ms: Partial<Record<Metric, number>>;
};

const enabled = process.env.OVIS_SUBMIT_TIMING === "1";
const timings = new AsyncLocalStorage<{ start: number; record?: Timing }>();

export function timedSubmit<T>(run: () => Promise<T>, sink?: (record: Timing & { elapsed_ms: number }) => void): Promise<T> {
  if (!enabled && !sink) return run();
  const start = performance.now();
  const record: Timing = { event: "submit.timing", counts: {}, sum_ms: {} };
  const scope: { start: number; record?: Timing } = { start, record };
  return timings.run(scope, async () => {
    try { return await run(); }
    finally {
      // Background timers spawned during a submit must not record later traffic.
      const data = { ...record, elapsed_ms: Math.round(performance.now() - start) };
      delete scope.record;
      try {
        if (sink) sink(data);
        else console.info(JSON.stringify({ time: new Date().toISOString(), ...data }));
      } catch { /* Observability must not change a submit. */ }
    }
  });
}

export function submitLaneEntered(): void {
  const scope = timings.getStore();
  if (scope?.record) scope.record.lane_ms ??= Math.round(performance.now() - scope.start);
}

export function submitOutcome(outcome: Timing["outcome"] & string): void {
  const record = timings.getStore()?.record;
  if (record) record.outcome = outcome;
}

function add(record: Timing, key: Metric, since: number): void {
  record.counts[key] = (record.counts[key] ?? 0) + 1;
  record.sum_ms[key] = (record.sum_ms[key] ?? 0) + Math.round(performance.now() - since);
}

export function submitLookup(agent: string | null | undefined, direct: boolean, since: number): void {
  const record = timings.getStore()?.record;
  if (!record) return;
  record.agent ??= agent === "agy" || agent === "claude" || agent === "codex" ? agent : "other";
  add(record, direct ? "target" : "roster", since);
}

export function submitRpc(method: string, since: number): void {
  if (!enabled) return;
  const record = timings.getStore()?.record;
  if (!record) return;
  const key = method === "pane.process_info" ? "process" : method === "session.snapshot" ? "snapshot"
    : method === "pane.get" ? "get" : method === "pane.read" ? "screen"
    : ["agent.prompt", "pane.send_text", "pane.send_keys"].includes(method) ? "write" : "other";
  add(record, key, since);
}
