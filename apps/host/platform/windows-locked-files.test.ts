import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { windowsLockedFiles } from "./windows-locked-files.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ovis-locked-"));
  for (const name of ["a.lock", "b.lock", "c.lock"]) writeFileSync(join(folder, name), "");
  mkdirSync(join(folder, "d.lock"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const names = (locked: (name: string) => boolean) => windowsLockedFiles(folder, (path) => locked(basename(path))).map(({ name }) => name).sort();
const fails = (code: string): never => { throw Object.assign(new Error(code), { code }); };

it("lists the locked files of a folder, and none where there is no folder", () => {
  expect(names((name) => name !== "b.lock")).toEqual(["a.lock", "c.lock"]);
  expect(windowsLockedFiles(folder, () => true)[0]!.changed).toBeGreaterThan(Date.now() - 60_000);
  expect(windowsLockedFiles(join(folder, "missing"), () => true)).toEqual([]);
  expect(() => windowsLockedFiles(join(folder, "a.lock"), () => true)).toThrow();
});

it("counts a file it cannot look at, and not one that is gone", () => {
  expect(names((name) => name === "a.lock" ? fails("EPERM") : name === "b.lock" ? fails("ENOENT") : false)).toEqual(["a.lock"]);
});

it.skipIf(process.platform === "win32")("takes a file it can read for one nobody locked", () => {
  expect(windowsLockedFiles(folder)).toEqual([]);
});
