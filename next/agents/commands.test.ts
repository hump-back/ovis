import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { files, json, skills } from "./commands.ts";

it("reads what lies in a folder of skills, and is held up by nothing there", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "commands-"))), write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  try {
    write("skills/a/SKILL.md", "---\nname: ship\ndescription: Ships\n---\n");
    write("skills/team/b/SKILL.md", "---\ndescription: Deep\n---\n");
    write("skills/off/SKILL.md", "---\nname: off\ndescription: Off\n---\n");
    // no word about itself, a broken top, and only words
    write("skills/c/SKILL.md", "---\nname: c\n---\n");
    write("skills/d/SKILL.md", "---\nname: [\n---\n");
    write("skills/e/SKILL.md", "Hello");
    symlinkSync(join(root, "skills"), join(root, "skills/round"));
    symlinkSync(join(root, "skills/off"), join(root, "skills/again"));
    expect((await skills(join(root, "skills"), { deep: 3, named: true, off: new Set([join(root, "skills/off")]) })).map(({ name }) => name).sort()).toEqual(["b", "ship"]);
    expect((await skills(join(root, "skills"), { named: true, told: false })).map(({ name }) => name)).toContain("c");
    write("commands/git/commit.md", "Commit");
    // on a Mac the whole disk has /home, a network volume, and macOS asks whoever sits there whether that may be read
    symlinkSync(process.platform === "darwin" ? "/usr" : "/", join(root, "commands/all"));
    const from = performance.now();
    expect((await files(join(root, "commands"))).map(({ name }) => name)).toContain("git:commit");
    expect(performance.now() - from).toBeLessThan(5_000);
    if (process.platform !== "win32") {
      expect(Bun.spawnSync(["mkfifo", join(root, "settings.json")]).exitCode).toBe(0);
      expect(await json(join(root, "settings.json"))).toEqual({});
    }
    expect(await json(join(root, "none.json"))).toEqual({});
  } finally { rmSync(root, { recursive: true }); }
}, 10_000);
