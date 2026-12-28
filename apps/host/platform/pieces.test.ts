import { expect, it } from "bun:test";
import { piece } from "./pieces.ts";

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };

it("does one piece after the other, whoever asked first, and lets others have a turn between them", async () => {
  const done: string[] = [];
  let over = false, others = 0;
  const go = async (name: string): Promise<void> => { for (let n = 0; n < 3; n++) await piece(() => { busy(2); done.push(`${name}${n} ${others}`); others = 0; }); };
  const look = (): void => { others += 1; if (!over) setImmediate(look); };
  setImmediate(look);
  await Promise.all([go("a"), go("b")]);
  over = true;
  expect(done.map((one) => one.split(" ")[0]!)).toEqual(["a0", "b0", "a1", "b1", "a2", "b2"]);
  expect(done.slice(1).every((one) => !one.endsWith(" 0"))).toBe(true);
});

it("leaves the thread free after a piece for a quarter of the time that took", async () => {
  let ended = 0;
  await piece(() => { busy(40); ended = performance.now(); });
  // a timer may be called up to a millisecond before its time
  expect(await piece(() => performance.now() - ended)).toBeGreaterThan(8);
});

it("lets the others in the line go on after a piece that nobody waits for, and gives the next one to who asked only after a rest", async () => {
  let ended = 0;
  const order: string[] = [];
  const own = piece(() => { busy(40); ended = performance.now(); }, true).then(() => order.push("who asked"));
  await piece(() => order.push("another one"));
  await own;
  expect(order).toEqual(["another one", "who asked"]);
  expect(performance.now() - ended).toBeGreaterThan(38);
});

it("goes on after a piece that failed", async () => {
  const failed = piece(() => { throw new Error("gone"); }), next = piece(() => "read");
  await expect(failed).rejects.toThrow("gone");
  expect(await next).toBe("read");
});
