import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TELEMETRY_FEATURE_COUNTERS, TELEMETRY_HOST_COUNTERS } from "../packages/protocol/telemetry.ts";
import { FEATURES, FEATURES_QUERY, featureUse } from "./telemetry-features-report.ts";

type Row = Record<string, unknown>;
type Used = { counts: Row; shown: string[] } | null;

/** the receiver's own counts table in memory, and the report's query against it */
function receiver() {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(import.meta.dir, "../apps/telemetry/schema.sql"), "utf8"));
  const json = (used: Used) => used === null ? null : JSON.stringify(used);
  const day = (install: string, back: number, narrow: Used, wide: Used, host: Used) =>
    db.prepare("INSERT INTO counts (day, install_id, version, narrow, wide, host) VALUES (date('now', ?), ?, '0.5.20', ?, ?, ?)").run(`-${back} days`, install, json(narrow), json(wide), json(host));
  const line = (feature: string, side: string) => featureUse(db.query(FEATURES_QUERY.sql).all() as Row[]).find((row) => row["feature"] === feature && row["side"] === side);
  return { day, line };
}
const none = { counts: {}, shown: [] };

test("every counted feature has a line that reads it", () => {
  const read = new Set(FEATURES.flatMap(({ use = [] }) => use));
  expect([...TELEMETRY_HOST_COUNTERS, ...TELEMETRY_FEATURE_COUNTERS].filter((name) => !read.has(name))).toEqual([]);
});

test("a feature's installs are told by the days they used it, phone and computer apart", () => {
  const { day, line } = receiver();
  for (const back of [1, 2, 3]) day("a", back, { counts: { model_change: 1 }, shown: ["model_picker"] }, null, none);
  day("b", 1, { counts: {}, shown: ["model_picker"] }, { counts: { model_change: 4 }, shown: [] }, none);
  day("c", 1, none, null, none);
  expect(line("Model picker", "phone")).toEqual({ feature: "Model picker", side: "phone", could: 3, saw: 2, used: 1, one_day: 0, days_2_to_6: 1, days_7_up: 0, all_days: 3 });
  expect(line("Model picker", "computer")).toMatchObject({ could: 1, saw: 0, used: 1, one_day: 1 });
});

test("a feature of several words counts an install and a day once", () => {
  const { day, line } = receiver();
  day("a", 1, null, null, { counts: { task_start: 1, task_delegate: 2 }, shown: [] });
  expect(line("Tasks between agents: started or handed over", "host")).toMatchObject({ could: 1, used: 1, one_day: 1, all_days: 1, saw: "-" });
});

test("an app that counted no features is not a 0: with no other, the feature is not known", () => {
  const { day, line } = receiver();
  day("old", 1, { counts: { chat_send: 3 }, shown: ["composer"] }, null, null);
  expect(line("Model picker", "phone")).toMatchObject({ could: 0, saw: "not known", used: "not known" });
  day("new", 1, none, null, none);
  expect(line("Model picker", "phone")).toMatchObject({ could: 1, saw: 0, used: 0 });
});
