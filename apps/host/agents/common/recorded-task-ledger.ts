import type { OmoTask } from "../../../../packages/protocol/protocol.ts";

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const label = (v: unknown): string | undefined => typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined;
const iso = (v: unknown): string | null => typeof v === "number" && Number.isFinite(new Date(v).getTime()) ? new Date(v).toISOString() : null;

export interface RecordedTaskState {
  tasks: Map<string, { at: number; due: number | null; row?: OmoTask }>;
  ended?: Map<string, OmoTask>;
}

function start(state: RecordedTaskState, id: string, at: number, category: string | null, title?: string): void {
  const started_at = iso(at);
  if (started_at === null) return;
  state.ended?.delete(id);
  state.tasks.set(id, { at, due: null, row: { id, title: title ?? id, category, status: "running", started_at,
    ended_at: null, model: null, turns: null, tool_calls: null, tokens: null, detail_kind: null } });
}

function outcome(value: unknown): Exclude<OmoTask["status"], "running"> | null {
  switch (value) {
    case "completed": return "completed";
    case "failed": case "timed_out": return "failed";
    case "cancelled": case "canceled": case "killed": return "cancelled";
    case "lost": return "lost";
    default: return null;
  }
}

function finish(state: RecordedTaskState, id: string, value: unknown, at: unknown): void {
  const task = state.tasks.get(id)?.row;
  state.tasks.delete(id);
  const status = outcome(value);
  if (!task || !status) return;
  const ended = state.ended ??= new Map();
  ended.set(id, { ...task, status, ended_at: iso(at) });
  if (ended.size > 10) ended.delete(ended.keys().next().value!);
}

export function recordedRows(state: RecordedTaskState, since: number, now: number): OmoTask[] {
  const running = [...state.tasks.values()].flatMap(({ at, row }) => at >= since && row ? [row] : []);
  const ended = [...state.ended?.values() ?? []].filter((row) => Date.parse(row.started_at ?? "") >= since
    && Date.parse(row.ended_at ?? row.started_at ?? "") >= now - 86_400_000);
  return [...running, ...ended.reverse()];
}

export function grokSnapshot(state: RecordedTaskState, tasks: unknown[]): void {
  state.tasks.clear();
  state.ended?.clear();
  for (const job of tasks) {
    if (!object(job) || typeof job.task_id !== "string") continue;
    start(state, job.task_id, Date.parse(String(job.started_at)), label(job.kind) ?? null,
      label(job.display_command) ?? label(job.command) ?? label(job.description));
    if (job.status !== "running") finish(state, job.task_id, job.status, Date.parse(String(job.ended_at)));
  }
}
