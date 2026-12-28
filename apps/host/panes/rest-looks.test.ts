import { expect, it } from "bun:test";
import { FAILED_READS_END, RESUME_MS } from "./card-waits.ts";
import { LOOK_MS, RestLooks } from "./rest-looks.ts";

function looks() {
  const timers: { ms: number; run: () => void; live: boolean }[] = [];
  const told: string[] = [];
  const env = { now: 10_000 };
  const rests = new RestLooks((ms, run) => { const timer = { ms, run, live: true }; timers.push(timer); return () => { timer.live = false; }; }, () => env.now);
  return { rests, told, env, tell: (what: string) => () => { told.push(what); }, timers,
    timesOut: () => { for (const timer of [...timers]) if (timer.live) { timer.live = false; timer.run(); } } };
}

it("tells a rest once a read begun since said something, and only once", () => {
  const { rests, told, tell, timesOut, timers } = looks();
  const before = rests.begin("p");
  rests.told("p", tell("done"));
  before(true);
  rests.settle();
  expect([told, rests.owes("p"), rests.waits("p")]).toEqual([[], true, true]);
  rests.begin("p")(false);
  rests.settle();
  expect(told).toEqual([]);
  rests.begin("p")(true);
  rests.settle();
  rests.settle();
  timesOut();
  expect([told, rests.owes("p"), rests.waits("p"), timers.map(({ ms }) => ms)]).toEqual([["done"], false, false, [LOOK_MS]]);
});

it("tells a rest no read said anything of once its time is over, and goes on owing the look", () => {
  const { rests, told, tell, timesOut } = looks();
  rests.told("p", tell("done"));
  rests.begin("p")(false);
  rests.settle();
  expect(told).toEqual([]);
  timesOut();
  expect([told, rests.owes("p"), rests.waits("p")]).toEqual([["done"], true, false]);
});

it("does not tell a rest as unread while a read of it is under way, however slow", () => {
  for (const said of [true, false]) {
    const { rests, told, tell, timesOut } = looks();
    rests.told("p", tell("done"));
    const slow = rests.begin("p");
    timesOut();
    slow(said);
    expect([told, rests.waits("p")]).toEqual([[], true]);
    rests.settle();
    expect([told, rests.owes("p"), rests.waits("p")]).toEqual([["done"], !said, false]);
  }
});

it("waits for a read under way also where the rest is told again meanwhile", () => {
  const { rests, told, tell, timesOut } = looks();
  rests.told("p", tell("first"));
  const slow = rests.begin("p");
  rests.told("p", tell("again"));
  timesOut();
  expect([told, rests.waits("p")]).toEqual([[], true]);
  // it ends with a card, which is known by the end of its sweep
  slow(true);
  expect(told).toEqual([]);
  rests.settle();
  expect([told, rests.waits("p")]).toEqual([["again"], false]);
});

it("counts the reads that say nothing for as long as the pane rests, and tells its rest at once after the last of them", () => {
  const { rests, told, tell } = looks();
  for (let read = 0; read < FAILED_READS_END; read++) {
    rests.told("p", tell(`${read}`));
    expect([told, rests.owes("p")]).toEqual([[], true]);
    rests.begin("p")(false);
  }
  rests.told("p", tell("done"));
  expect([told, rests.owes("p"), rests.waits("p")]).toEqual([["done"], false, false]);
  rests.forget("p");
  rests.told("p", tell("next"));
  expect([told, rests.owes("p")]).toEqual([["done"], true]);
});

it("tells nobody of a rest that is over, nor counts its read for the next", () => {
  const { rests, told, tell, timesOut } = looks();
  rests.told("p", tell("first"));
  const late = rests.begin("p");
  rests.forget("p");
  rests.told("p", tell("second"));
  late(true);
  rests.settle();
  expect([told, rests.owes("p")]).toEqual([[], true]);
  rests.clear();
  timesOut();
  expect(told).toEqual([]);
});

it("owes a pane nobody told of a look, once", () => {
  const { rests } = looks();
  expect(rests.owes("p")).toBe(true);
  rests.begin("p")(true);
  expect(rests.owes("p")).toBe(false);
});

it("holds a rest told soon after an answer for the agent to be told at work, and tells it after another look where nothing is", () => {
  for (const works of [true, false]) {
    const { rests, told, tell, timesOut, timers, env } = looks();
    rests.answered("p");
    env.now += 400;
    rests.told("p", tell("done"));
    rests.begin("p")(true);
    rests.settle();
    expect([told, timers.filter(({ live }) => live).map(({ ms }) => ms)]).toEqual([[], [RESUME_MS - 400]]);
    if (works) rests.forget("p");
    env.now += RESUME_MS - 400;
    timesOut();
    // a question that opened since the first look is seen before the rest is told
    expect([told, rests.owes("p"), rests.waits("p")]).toEqual([[], true, !works]);
    rests.begin("p")(true);
    rests.settle();
    expect(told).toEqual(works ? [] : ["done"]);
  }
});

it("does not count a look begun while that rest was held, however late it returns", () => {
  const { rests, told, tell, env } = looks();
  rests.answered("p");
  rests.told("p", tell("done"));
  const early = rests.begin("p");
  env.now += RESUME_MS;
  early(true);
  rests.settle();
  expect([told, rests.owes("p"), rests.waits("p")]).toEqual([[], true, true]);
  rests.begin("p")(true);
  rests.settle();
  expect(told).toEqual(["done"]);
});

it("holds the rest of a pane that moved as long after the answer as before the move", () => {
  const { rests, told, tell, env } = looks();
  rests.answered("p");
  rests.told("p", tell("before"));
  rests.moved("p", "q", tell("done"));
  rests.forget("p");
  rests.begin("q")(true);
  rests.settle();
  expect([told, rests.waits("p"), rests.waits("q")]).toEqual([[], false, true]);
  env.now += RESUME_MS;
  rests.begin("q")(true);
  rests.settle();
  expect(told).toEqual(["done"]);
});

it("tells the rest after that work at once: an answer counts for one rest only", () => {
  const { rests, told, tell } = looks();
  rests.answered("p");
  rests.forget("p");
  rests.told("p", tell("done"));
  rests.begin("p")(true);
  rests.settle();
  expect(told).toEqual(["done"]);
});
