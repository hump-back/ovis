import { expect, it } from "bun:test";
import { remember, rememberWeighed } from "./remember.ts";

it("evicts the oldest write, refreshing replaced entries but not reads", () => {
  const map = new Map<string, number>();
  for (const key of ["a", "b", "c"]) remember(map, key, 1, 3);
  remember(map, "a", 2, 3);
  expect(map.get("b")).toBe(1);
  remember(map, "d", 1, 3);
  expect([...map.keys()]).toEqual(["c", "a", "d"]);
  expect(map.get("a")).toBe(2);
});

it("retains nothing at zero capacity", () => {
  const map = new Map<number, string>();
  remember(map, 0, "value", 0);
  expect(map.size).toBe(0);
});

it("keeps the last writes that weigh the limit together, and the newest whatever it weighs", () => {
  const map = new Map<string, { weight: number }>();
  const left: string[] = [];
  const write = (key: string, value: { weight: number }) => rememberWeighed(map, key, value, 10, (kept) => kept.weight, (gone) => left.push(gone));
  const grows = { weight: 2 };
  write("a", { weight: 4 });
  write("b", grows);
  write("c", { weight: 4 });
  expect([...map.keys()]).toEqual(["a", "b", "c"]);
  grows.weight = 5;
  write("d", { weight: 1 });
  expect([...map.keys()]).toEqual(["b", "c", "d"]);
  write("e", { weight: 50 });
  expect([...map.keys()]).toEqual(["e"]);
  expect(left).toEqual(["a", "b", "c", "d"]);
});
