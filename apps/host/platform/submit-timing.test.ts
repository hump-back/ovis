import { expect, it } from "bun:test";
import { submitLaneEntered, submitLookup, submitOutcome, timedSubmit } from "./submit-timing.ts";

it("scopes anonymous submit measurements to each concurrent request", async () => {
  const records: unknown[] = [];
  await Promise.all(["agy", "unlisted-private-name"].map(name => timedSubmit(async () => {
    submitLaneEntered();
    await Bun.sleep(1);
    submitLookup(name, name === "agy", performance.now());
    submitOutcome("accepted");
  }, row => records.push(row))));
  expect(records).toHaveLength(2);
  expect(records).toContainEqual(expect.objectContaining({ agent: "agy", counts: { target: 1 } }));
  expect(records).toContainEqual(expect.objectContaining({ agent: "other", counts: { roster: 1 } }));
  expect(JSON.stringify(records)).not.toContain("private-name");
});
