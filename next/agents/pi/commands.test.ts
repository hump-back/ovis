import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commands } from "./commands.ts";

it("leaves out the skills that the settings take out", async () => {
  const root = mkdtempSync(join(tmpdir(), "commands-")), before = process.env["PI_CODING_AGENT_DIR"];
  const write = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  for (const name of ["shown", "hidden", "old-one"]) write(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About it\n---\n`);
  write("settings.json", JSON.stringify({ skills: ["-./skills/hidden", "!skills/old-*", "more"] }));
  process.env["PI_CODING_AGENT_DIR"] = root;
  try {
    expect((await commands(root)).map(({ name }) => name).filter((name) => /shown|hidden|old/.test(name))).toEqual(["skill:shown"]);
  } finally {
    if (before === undefined) delete process.env["PI_CODING_AGENT_DIR"]; else process.env["PI_CODING_AGENT_DIR"] = before;
    rmSync(root, { recursive: true });
  }
});
