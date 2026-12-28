export { suggestWorktreeBranch, worktreeLabel } from "../../../../packages/protocol/worktree-name.ts";

/**
 * A worktree workspace's name without what herdr adds to it: the `worktree-` prefix and the four-digit hash after
 * it, only when both are there (`worktree-brave-valley-7fc6`); any other name is kept whole.
 */
export function compactWorktreeName(label: string): string {
  const generated = /^worktree-(.+)-[0-9a-f]{4}$/.exec(label);
  return generated ? generated[1]! : label;
}

const BRANCH_KIND = /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|perf|test|tests|ci|build|style|release)\//;

export function compactBranch(branch: string | null): string | null {
  if (branch === null || branch === "main" || branch === "master") return null;
  return branch.replace(BRANCH_KIND, "") || branch;
}
