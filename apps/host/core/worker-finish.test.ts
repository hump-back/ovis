import { describe, expect, it } from "bun:test";

import { isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import type { Delegation, DelegationState } from "../../../packages/protocol/delegation.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import { handClock } from "../services/notify/alert-clock.fake.ts";
import { DEFAULT_ALERT_TIMING } from "../services/notify/push-payload.ts";
import { HEARD_WITHIN_MS, WorkerFinishes } from "./worker-finish.ts";

/** Whose finish it is, told by the tasks, their reports, what is typed and the panes' statuses. */

const LEAD = "w1:p1", WORKER = "w1:p2", OTHER = "w1:p3";

function bench() {
  const statuses = new Map<string, AgentStatus>([[LEAD, "working"]]);
  const listed = new Map<string, Delegation>();
  const said: string[] = [];
  const clock = handClock();
  const workers: WorkerFinishes = new WorkerFinishes({
    atWork: (paneId) => isAgentBusy(statuses.get(paneId) ?? "idle"),
    changed: (paneId) => { said.push(`${paneId} ${workers.alertOf(paneId) ?? "anybody's"}`); },
    after: (ms, run) => clock.after(ms, run),
  });
  const is = (paneId: string, ...next: AgentStatus[]): void => {
    for (const status of next) { statuses.set(paneId, status); workers.observe({ type: "pane-status", pane_id: paneId, agent_status: status }); }
  };
  const task = (id: string, state: DelegationState, about: Partial<Delegation> = {}): void => {
    listed.set(id, { id: `send-${id}`, task_id: id, from: LEAD, from_agent: "claude", to: WORKER, to_agent: "claude", summary: "review", created_at: 0, updated_at: 0, ...listed.get(id), ...about, state });
    workers.tasks([...listed.values()]);
  };
  /** The worker's turn as Claude's goes: the report is in, then it rests, and the task ends in the same frame. */
  const works = (id: string, { reports = true, about = {} }: { reports?: boolean; about?: Partial<Delegation> } = {}): void => {
    task(id, "accepted", about);
    const pane = about.to ?? WORKER;
    is(pane, "working");
    if (reports) workers.reported(id);
    task(id, "unknown");
    is(pane, "done");
  };
  return { workers, clock, said, is, task, works, of: (paneId: string) => workers.alertOf(paneId) };
}

describe("the finish of a worker", () => {
  it("waits for the agent that gave the task, also while that one has not gone back to work", () => {
    const { is, works, of, said } = bench();
    is(LEAD, "done");
    works("t1");
    expect([of(WORKER), of(LEAD)]).toEqual(["held", undefined]);
    is(LEAD, "working");
    expect([of(WORKER), of(LEAD)]).toEqual(["held", "long"]);
    expect(said).toEqual([`${WORKER} held`, `${LEAD} long`]);
  });

  it("is anybody's once that agent has not gone back to work for five minutes", async () => {
    const { is, works, of, clock, said } = bench();
    is(LEAD, "done");
    works("t1");
    await clock.to(HEARD_WITHIN_MS - 1);
    expect(of(WORKER)).toBe("held");
    await clock.to(HEARD_WITHIN_MS);
    expect(of(WORKER)).toBeUndefined();
    expect(said.at(-1)).toBe(`${WORKER} anybody's`);
    // that it goes to work later is about something else
    is(LEAD, "working");
    expect([of(WORKER), of(LEAD), clock.waiting()]).toEqual([undefined, undefined, 0]);
  });

  it.each([
    ["no report came", (b: ReturnType<typeof bench>) => { b.works("t1", { reports: false }); }],
    ["a shell gave the task, and no agent", (b: ReturnType<typeof bench>) => { b.works("t1", { about: { from_agent: null } }); }],
    ["it is a message to another pane and no task", (b: ReturnType<typeof bench>) => { b.workers.tasks([{ id: "d1", from: LEAD, from_agent: "claude", to: WORKER, to_agent: "claude", summary: "hi", state: "accepted", created_at: 0, updated_at: 0 }]); b.is(WORKER, "working", "done"); }],
    ["the agent that gave the task is gone", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.left(LEAD); }],
    ["that agent was gone before the report", (b: ReturnType<typeof bench>) => { b.task("t1", "accepted"); b.is(WORKER, "working"); b.workers.left(LEAD); b.workers.reported("t1"); b.task("t1", "unknown"); b.is(WORKER, "done"); }],
    ["another agent or conversation is in the pane", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.left(WORKER); }],
    ["the runtime was replaced", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.clear(); }],
    ["Ovis started after the task", (b: ReturnType<typeof bench>) => { b.task("t1", "unknown"); b.workers.reported("t1"); b.is(WORKER, "working", "done"); }],
    ["somebody typed into it while it worked", (b: ReturnType<typeof bench>) => { b.task("t1", "accepted"); b.is(WORKER, "working"); b.workers.typed(WORKER); b.workers.reported("t1"); b.task("t1", "unknown"); b.is(WORKER, "done"); }],
    ["it is of a turn after the task's, that nobody asked for", (b: ReturnType<typeof bench>) => { b.works("t1"); b.is(WORKER, "working", "done"); }],
    ["it is of a turn somebody asked for after the task's", (b: ReturnType<typeof bench>) => { b.works("t1"); b.workers.typed(WORKER); b.is(WORKER, "working", "done"); }],
  ])("is anybody's when %s", (_when, happens) => {
    const b = bench();
    happens(b);
    expect(b.of(WORKER)).toBeUndefined();
  });

  it("stays the task's when somebody answered what it asked", () => {
    const { workers, task, is, of } = bench();
    task("t1", "accepted");
    is(WORKER, "working", "blocked");
    workers.typed(WORKER);
    is(WORKER, "working");
    workers.reported("t1");
    task("t1", "unknown");
    is(WORKER, "done");
    expect(of(WORKER)).toBe("held");
  });

  it("stays the task's until the next turn when somebody types after it", () => {
    const { workers, works, of } = bench();
    works("t1");
    workers.typed(WORKER);
    expect(of(WORKER)).toBe("held");
  });

  it("is the task's after all when the report comes in a turn of its own", () => {
    const { workers, works, is, of } = bench();
    works("t1", { reports: false });
    is(WORKER, "working");
    workers.reported("t1");
    is(WORKER, "done");
    expect(of(WORKER)).toBe("held");
  });

  it("is the next task's once one was given, and anybody's when that one brings no report", () => {
    const { works, of } = bench();
    works("t1");
    works("t2", { reports: false });
    expect(of(WORKER)).toBeUndefined();
    works("t3");
    expect(of(WORKER)).toBe("held");
  });

  it("goes along when herdr gives either pane another ID", async () => {
    const { workers, is, works, of, clock } = bench();
    is(LEAD, "done");
    works("t1");
    workers.observe({ type: "pane-moved", from: WORKER, to: "w2:p1" });
    workers.observe({ type: "pane-moved", from: LEAD, to: "w2:p2" });
    expect([of(WORKER), of("w2:p1")]).toEqual([undefined, "held"]);
    is("w2:p2", "working");
    expect([of("w2:p1"), of("w2:p2")]).toEqual(["held", "long"]);
    is("w2:p2", "done");
    await clock.to(HEARD_WITHIN_MS);
    expect(of("w2:p1")).toBe("told");
  });

  it("is held no longer than five minutes at a new ID either", async () => {
    const { workers, is, works, of, clock } = bench();
    is(LEAD, "done");
    works("t1");
    workers.observe({ type: "pane-moved", from: WORKER, to: "w2:p1" });
    await clock.to(HEARD_WITHIN_MS);
    expect(of("w2:p1")).toBeUndefined();
  });
});

describe("the finish of the agent that gave the tasks", () => {
  it("speaks for its workers once every task is in, and its next one for itself", async () => {
    const { is, task, works, of, clock } = bench();
    task("t2", "accepted", { to: OTHER });
    works("t1");
    is(LEAD, "done");
    expect(of(LEAD)).toBeUndefined();
    is(LEAD, "working");
    works("t2", { about: { to: OTHER } });
    is(LEAD, "done");
    expect(of(LEAD)).toBe("long");
    await clock.to(HEARD_WITHIN_MS);
    is(LEAD, "working", "done");
    expect(of(LEAD)).toBeUndefined();
  });

  it("speaks for the one that reported once no other works on, though the book still lists the other's task", () => {
    const { workers, task, is, works, of } = bench();
    task("t2", "accepted", { to: OTHER });
    is(OTHER, "working");
    works("t1");
    expect([of(WORKER), of(LEAD)]).toEqual(["held", undefined]);
    // it rests without a report, and its task ends only later
    is(OTHER, "done");
    is(LEAD, "done");
    expect([of(OTHER), of(LEAD)]).toEqual([undefined, "long"]);
    task("t2", "unknown");
    workers.status(LEAD, "done");
    expect(of(LEAD)).toBe("long");
  });

  it("does not wait for a task that ended without a report", () => {
    const { is, works, of } = bench();
    works("t1");
    works("t2", { reports: false, about: { to: OTHER } });
    is(LEAD, "done");
    expect(of(LEAD)).toBe("long");
  });

  it("is told to the agent above it when it is a worker itself", () => {
    const { is, works, of } = bench();
    is(OTHER, "working");
    works("t1", { about: { from: OTHER } });
    expect([of(WORKER), of(OTHER)]).toEqual(["held", "long"]);
    works("t2", { about: { to: OTHER } });
    expect([of(WORKER), of(OTHER), of(LEAD)]).toEqual(["held", "held", "long"]);
  });
});

it("counts the agent that gave the tasks as done only after its own alert went out", () => {
  expect(HEARD_WITHIN_MS).toBeGreaterThan(DEFAULT_ALERT_TIMING.long);
});

/**
 * The agent that gave the task has the report and works on. Nobody is told of the worker's finish before that agent has
 * told its own, so whatever keeps it from that lets the worker's go out after all.
 */
describe("the finish of a worker whose report is being worked on", () => {
  function handedOver() {
    const all = bench();
    all.works("t1");
    expect(all.of(WORKER)).toBe("held");
    return all;
  }
  type Bench = ReturnType<typeof handedOver>;
  const failed = (b: Bench): void => { b.is(LEAD, "idle"); b.workers.observe({ type: "pane-status", pane_id: LEAD, agent_status: "idle", turn_failed: true }); };

  it("waits as long as that agent works, and as long as the finish of that one can still be called off", async () => {
    const { is, of, clock } = handedOver();
    await clock.to(60 * 60_000);
    is(LEAD, "done");
    expect([of(WORKER), of(LEAD)]).toEqual(["held", "long"]);
    await clock.to(60 * 60_000 + HEARD_WITHIN_MS);
    expect(of(WORKER)).toBe("told");
    is(LEAD, "working");
    expect([of(WORKER), of(LEAD), clock.waiting()]).toEqual(["told", undefined, 0]);
  });

  it.each([
    ["stopped to wait for a second worker, which rested without a report", (b: Bench) => { b.task("t2", "accepted", { to: OTHER }); b.is(LEAD, "done"); b.is(OTHER, "working", "done"); }],
    ["stopped to wait for a second worker, which never began", (b: Bench) => { b.task("t2", "accepted", { to: OTHER }); b.is(LEAD, "done"); b.task("t2", "failed"); }],
    ["stopped on an error", failed],
    ["finished, and that was an error", (b: Bench) => { b.is(LEAD, "done"); failed(b); }],
    ["finished while Ovis had lost its connection, so that nobody was told", (b: Bench) => { b.workers.status(LEAD, "done", true); }],
  ])("is anybody's five minutes after that agent %s", async (_when, happens) => {
    const b = handedOver();
    happens(b);
    await b.clock.to(HEARD_WITHIN_MS - 1);
    expect(b.of(WORKER)).toBe("held");
    await b.clock.to(HEARD_WITHIN_MS);
    expect(b.of(WORKER)).toBeUndefined();
  });

  it("leaves the next finish of that agent to itself once it was given up, unless that one still owes another's", async () => {
    const alone = handedOver();
    failed(alone);
    await alone.clock.to(HEARD_WITHIN_MS);
    alone.is(LEAD, "working", "done");
    expect([alone.of(WORKER), alone.of(LEAD)]).toEqual([undefined, undefined]);
    const two = handedOver();
    two.task("t2", "accepted", { to: OTHER });
    two.is(OTHER, "working");
    two.workers.reported("t2");
    failed(two);
    await two.clock.to(HEARD_WITHIN_MS);
    expect(two.of(WORKER)).toBeUndefined();
    two.is(OTHER, "done");
    two.is(LEAD, "working", "done");
    expect([two.of(OTHER), two.of(LEAD)]).toEqual(["held", "long"]);
  });

  it("is spoken for by the next finish when that agent goes on before its first one was told", async () => {
    const { is, of, clock } = handedOver();
    is(LEAD, "done", "working");
    await clock.to(2 * HEARD_WITHIN_MS);
    expect(of(WORKER)).toBe("held");
    is(LEAD, "done");
    expect(of(LEAD)).toBe("long");
  });

  it.each([
    ["somebody types into the pane of that agent", ({ workers }: Bench) => workers.typed(LEAD)],
    ["somebody sees that finish", ({ workers }: Bench) => workers.seen(LEAD)],
  ])("is told as soon as %s once that agent finished", (_when, happens) => {
    const b = handedOver();
    b.is(LEAD, "done");
    happens(b);
    expect(b.of(WORKER)).toBe("told");
  });

  it("is anybody's when that agent is gone before its finish counts as told, as its alert goes with it, and stays told after", async () => {
    const early = handedOver();
    early.is(LEAD, "done");
    await early.clock.to(HEARD_WITHIN_MS - 1);
    early.workers.left(LEAD);
    expect(early.of(WORKER)).toBeUndefined();
    const late = handedOver();
    late.is(LEAD, "done");
    await late.clock.to(HEARD_WITHIN_MS);
    late.workers.left(LEAD);
    expect(late.of(WORKER)).toBe("told");
  });

  it("is not told by somebody who sees an earlier finish while that agent works on", () => {
    const { workers, of } = handedOver();
    workers.seen(LEAD);
    expect(of(WORKER)).toBe("held");
  });

  it("is told when its terminal ends, as nothing can wait there, and only if that agent went on with it", () => {
    const b = handedOver();
    b.workers.ends(WORKER);
    expect(b.of(WORKER)).toBe("told");
    const other = bench();
    other.is(LEAD, "done");
    other.works("t1");
    other.workers.ends(WORKER);
    expect(other.of(WORKER)).toBe("held");
  });

  it("waits on when that agent gives it another task, until it works on that one, whose finish is another matter", () => {
    const { task, is, of, said } = handedOver();
    task("t2", "accepted");
    expect([of(WORKER), said.filter((word) => word.startsWith(WORKER))]).toEqual(["held", [`${WORKER} held`]]);
    is(WORKER, "working");
    task("t2", "unknown");
    is(WORKER, "done");
    expect(of(WORKER)).toBeUndefined();
  });

  it("waits for the agent above the one that gave the task, where that one is a worker too", async () => {
    const boss = "w1:p4";
    const run = (): Bench => {
      const b = bench();
      b.is(boss, "working");
      b.task("t0", "accepted", { from: boss, to: LEAD });
      b.works("t1");
      b.workers.reported("t0");
      b.task("t0", "unknown");
      b.is(LEAD, "done");
      return b;
    };
    const well = run();
    await well.clock.to(3 * HEARD_WITHIN_MS);
    expect([well.of(WORKER), well.of(LEAD)]).toEqual(["held", "held"]);
    well.is(boss, "done");
    await well.clock.to(5 * HEARD_WITHIN_MS);
    expect([well.of(WORKER), well.of(LEAD)]).toEqual(["told", "told"]);
    const badly = run();
    badly.is(boss, "idle");
    await badly.clock.to(HEARD_WITHIN_MS);
    expect([badly.of(WORKER), badly.of(LEAD)]).toEqual(["held", "long"]);
    await badly.clock.to(2 * HEARD_WITHIN_MS);
    expect([badly.of(WORKER), badly.of(LEAD)]).toEqual([undefined, undefined]);
  });
});
