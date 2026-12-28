import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SHIPPED } from "./visit.ts";

export type Shipped = (typeof SHIPPED)[number];
const REPOSITORY = "https://github.com/ovis-sh/ovis";

/** The built client of a release: what it published, or for 0.4.20, which published none, a build of its tag. */
export async function shippedClient(version: Shipped): Promise<string> {
  const kept = join(process.env["OVIS_OLD_CLIENTS"] ?? join(tmpdir(), "ovis-old-clients"), version);
  if (existsSync(join(kept, "index.html"))) return kept;
  const work = `${kept}.new`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, "dist"), { recursive: true });
  const run = (command: string[], cwd = work): void => {
    const { exitCode, stderr } = Bun.spawnSync(command, { cwd, stdout: "ignore", stderr: "pipe" });
    if (exitCode !== 0) throw new Error(`${command.join(" ")}: ${stderr.toString()}`);
  };
  const published = version !== "0.4.20";
  const answer = await fetch(published ? `${REPOSITORY}/releases/download/v${version}/ovis-dist.tar.gz` : `${REPOSITORY}/archive/refs/tags/v${version}.tar.gz`);
  if (!answer.ok) throw new Error(`v${version}: HTTP ${answer.status}`);
  writeFileSync(join(work, "download.tar.gz"), new Uint8Array(await answer.arrayBuffer()));
  if (published) run(["tar", "-xzf", "download.tar.gz", "-C", "dist"]);
  else {
    mkdirSync(join(work, "source"));
    run(["tar", "-xzf", "download.tar.gz", "--strip-components=1", "-C", "source"]);
    run([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts"], join(work, "source"));
    run([process.execPath, "--bun", "node_modules/vite/bin/vite.js", "build", "--outDir", join(work, "dist")], join(work, "source"));
  }
  if (!readFileSync(join(work, "dist", "index.html"), "utf8").includes("<script")) throw new Error(`v${version} has no page`);
  renameSync(join(work, "dist"), kept);
  rmSync(work, { recursive: true, force: true });
  return kept;
}
