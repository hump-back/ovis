import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version as packaged } from "../../../../package.json";
import { buildRevision, buildVersion } from "./app-revision.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function app(build?: unknown): string {
  const root = mkdtempSync(join(tmpdir(), "ovis-app-"));
  roots.push(root);
  if (build !== undefined) { mkdirSync(join(root, "dist")); writeFileSync(join(root, "dist", "build.json"), typeof build === "string" ? build : JSON.stringify(build)); }
  return root;
}
const A = "a".repeat(40), B = "b".repeat(40);

it("names the release the supervisor runs, and no build it cannot vouch for", () => {
  expect(buildRevision({ OVIS_REVISION: A })).toBe(A);
  expect(buildRevision({})).toBeUndefined();
  expect(buildRevision({ OVIS_REVISION: "main" })).toBeUndefined();
});

it("is the version the build stamped, a beta's where package.json names the release before it, else package.json's", () => {
  expect(buildVersion(app({ revision: B, dirty: false, version: "0.5.14-beta.10" }))).toBe("0.5.14-beta.10");
  for (const build of [undefined, "not json", { revision: B }, { version: "main" }]) expect(buildVersion(app(build))).toBe(packaged);
});
