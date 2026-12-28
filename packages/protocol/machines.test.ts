import { expect, it } from "bun:test";
import { machinePath } from "./machines.ts";

it("scopes a suffix to the selected PC, its own machines/... routes too, and leaves an explicit /api/machines path to this PC", () => {
  expect(machinePath("pc", "machines/relay/account/check")).toBe("/api/machines/pc/machines/relay/account/check");
  expect(machinePath("pc", "pane/read")).toBe("/api/machines/pc/pane/read");
  expect(machinePath("pc", "/api/session")).toBe("/api/machines/pc/session");
  expect(machinePath("pc", "/api/machines?x=1")).toBe("/api/machines?x=1");
  expect(machinePath("a b", "pane/read")).toBe("/api/machines/a%20b/pane/read");
  expect(machinePath("local", "machines")).toBe("/api/machines");
  expect(machinePath("local", "pane/read")).toBe("/api/pane/read");
});
