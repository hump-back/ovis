import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "../protocol/v1.ts";
import { Repos } from "./repos.ts";

function made(): { root: string; git: (folder: string, ...args: string[]) => void; [Symbol.dispose](): void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "repos-")));
  const git = (folder: string, ...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(["git", "-C", join(root, folder), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    if (exitCode !== 0) throw new Error(String(stderr));
  };
  return { root, git, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) };
}
const workspace = (id: string, folder: string, more: Partial<Workspace> = {}): Workspace => ({ kind: "workspace", id, name: id, panes: [], tabs: [], folder, ...more });
const told = (workspaces: Workspace[]) => workspaces.map(({ id, repo, branch }) => [id, repo, branch]);

it("knows a repository's worktrees, their branches as they change, and what is in none", async () => {
  using here = made();
  const { root, git } = here;
  for (const folder of ["shop/src", "plain"]) mkdirSync(join(root, folder), { recursive: true });
  git("shop", "init", "-q", "-b", "main");
  git("shop", "commit", "-q", "--allow-empty", "-m", "one");
  git("shop", "worktree", "add", "-q", "-b", "feat/retry", "../retry");
  const repos = new Repos(), id = join(root, "shop/.git");
  const all = [workspace("main", join(root, "shop/src")), workspace("retry", join(root, "retry")), workspace("plain", join(root, "plain"))];
  expect(told(await repos.place(all))).toEqual([["main", { id, linked: false }, "main"], ["retry", { id, linked: true }, "feat/retry"], ["plain", undefined, undefined]]);

  // the runtime knows from which one of several a worktree was made
  expect((await repos.place([{ ...all[0]!, repo: { id: "its own", linked: false } }, all[1]!])).map(({ repo }) => repo)).toEqual([{ id, linked: false, told: true }, { id, linked: true }]);
  // herdr deletes only a checkout that it opened itself, and says so
  const can = async (worktrees?: Workspace["worktrees"]) => (await repos.place(all.map((one) => ({ ...one, ...worktrees && { worktrees } })))).map(({ worktrees }) => worktrees);
  expect([await can("deletes"), await can("starts"), await can()]).toEqual([["starts", "deletes", undefined], ["starts", undefined, undefined], [undefined, undefined, undefined]]);
  // which works further down in it, and has all of it deleted
  mkdirSync(join(root, "retry/src"));
  expect(await repos.place([workspace("below", join(root, "retry/src"), { worktrees: "deletes" })])).toMatchObject([{ folder: join(root, "retry/src"), checkout: join(root, "retry") }]);
  await repos.place(all);

  git("retry", "checkout", "-q", "-b", "fix/other");
  git("shop", "checkout", "-q", "--detach");
  // a shell that went into a worktree is still a shell of the main checkout's workspace
  expect(told(await repos.place([workspace("main", join(root, "retry")), all[1]!, all[2]!]))).toEqual([["main", { id, linked: false }, undefined], ["retry", { id, linked: true }, "fix/other"], ["plain", undefined, undefined]]);
  expect((await repos.place(all)).map(({ detached }) => detached)).toEqual([true, undefined, undefined]);
  // a folder may become a repository later
  git("plain", "init", "-q", "-b", "main");
  expect(told(await repos.place([all[2]!]))).toEqual([["plain", { id: join(root, "plain/.git"), linked: false }, "main"]]);
});

it("follows a link to the repository its folder is in", async () => {
  using here = made();
  const { root, git } = here;
  mkdirSync(join(root, "shop/src"), { recursive: true });
  git("shop", "init", "-q", "-b", "main");
  symlinkSync(join(root, "shop/src"), join(root, "link"), "junction");
  expect(told(await new Repos().place([workspace("link", join(root, "link"))]))).toEqual([["link", { id: join(root, "shop/.git"), linked: false }, "main"]]);
});

it("takes the runtime's word where git's files say nothing", async () => {
  using here = made();
  const { root } = here, repo = { id: "/gone/.git", linked: true };
  mkdirSync(join(root, "odd"));
  writeFileSync(join(root, "odd/.git"), "gitdir: //elsewhere/share\n");
  expect(told(await new Repos().place([workspace("gone", join(root, "gone"), { repo }), workspace("odd", join(root, "odd"))]))).toEqual([["gone", repo, undefined], ["odd", undefined, undefined]]);
});
