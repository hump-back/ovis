import { expect, it } from "bun:test";
import { tell } from "./records.ts";

it("knows a limit by its words, and when it is over where they say so", () => {
  const at = "2026-12-24T12:00:00.000Z", said = (errorMessage: string) => tell({ type: "message", timestamp: at, message: { role: "assistant", content: [], stopReason: "error", errorMessage } })[0];
  expect(["You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min.", "429: The usage limit has been reached", "Overloaded"].map(said)).toMatchObject([
    { failed: true, limit: { opens: Date.parse(at) + 90 * 60_000 } }, { failed: true, limit: { opens: null } }, { text: "Overloaded", failed: true },
  ]);
  expect(said("Overloaded")).not.toHaveProperty("limit");
});
