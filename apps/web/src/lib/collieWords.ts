/**
 * The worktrees a Collie's own words name (lib/collie.ts). A name is the one the sidebar shows, a worktree's or its
 * branch's, whole or short, of a worktree that is there now. Nothing is guessed: a name that two of the project's checkouts
 * go by is only text, and so is an ordinary word (`docs`, `login`) in the middle of a sentence. Such a name counts where the
 * reply sets it apart, in backticks or in bold.
 */
import { createContext } from "react";
import type { SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { projectOf } from "./collie.ts";
import { compactBranch, compactWorktreeName } from "./worktreeName.ts";

type Roster = Pick<SessionSnapshot, "panes" | "workspaces">;

const projectOfPane = ({ panes, workspaces }: Roster, paneId: string): { own: string; all: WorkspaceInfo[] } | null => {
  const own = panes.find((pane) => pane.pane_id === paneId)?.workspace_id;
  const home = workspaces.find((workspace) => workspace.workspace_id === own);
  return home ? { own: home.workspace_id, all: workspaces.filter((workspace) => projectOf(workspace) === projectOf(home)) } : null;
};

/** The worktrees of the project of the Collie in `paneId`, but the one it stands in itself. */
export function collieWorktrees(roster: Roster, paneId: string): WorkspaceInfo[] {
  const project = projectOfPane(roster, paneId);
  return project ? project.all.filter((workspace) => workspace.worktree?.is_linked_worktree === true && workspace.workspace_id !== project.own) : [];
}

/** Each name that is one worktree's alone, with that worktree's workspace. `branchOf`: as the sidebar read it, null for none. */
export function worktreeNames(roster: Roster, paneId: string, branchOf: (workspaceId: string) => string | null): Map<string, string> {
  const owners = new Map<string, Set<string>>();
  for (const { workspace_id: id, label, worktree } of projectOfPane(roster, paneId)?.all ?? []) {
    const branch = branchOf(id), short = compactBranch(branch);
    for (const name of [label, worktree?.is_linked_worktree ? compactWorktreeName(label) : null, short === null ? null : branch, short]) {
      if (name !== null && name.trim() !== "") owners.set(name, (owners.get(name) ?? new Set()).add(id));
    }
  }
  const linked = new Set(collieWorktrees(roster, paneId).map((workspace) => workspace.workspace_id));
  return new Map([...owners].flatMap(([name, ids]) => {
    const [id] = ids;
    return ids.size === 1 && linked.has(id!) ? [[name, id!] as const] : [];
  }));
}

export interface NamedWorktree { readonly name: string; readonly id: string }

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD = /[\p{L}\p{M}\p{N}_]/u;
/** What holds a longer name, a path, an address or an option together. */
const JOINT = /[-/\\@~+#$%&]/;
const escaped = (name: string): string => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
/** An ordinary word may be meant as one; a name with a digit, a dash, a slash or a dot is a name. */
const telling = (name: string): boolean => /\p{L}/u.test(name) && /[\p{N}\-_/.]/u.test(name);

/** Whether the character beside a name goes on with it. A Korean or Japanese ending joins a Latin name with no space between. */
function joins(edge: string, beside: string | undefined): boolean {
  return beside !== undefined && (JOINT.test(beside) || (WORD.test(beside) && (CJK.test(edge) || !CJK.test(beside))));
}

export class WorktreeWords {
  private readonly pattern: RegExp | null;

  constructor(private readonly names: ReadonlyMap<string, string>) {
    const inText = [...names.keys()].filter(telling).sort((a, b) => b.length - a.length);
    this.pattern = inText.length === 0 ? null : new RegExp(inText.map(escaped).join("|"), "gu");
  }

  /** The worktree that words set apart are the name of. */
  whole(words: string): string | undefined {
    return this.names.get(words);
  }

  split(text: string): (string | NamedWorktree)[] {
    if (this.pattern === null) return [text];
    const parts: (string | NamedWorktree)[] = [];
    let done = 0;
    this.pattern.lastIndex = 0;
    for (let match = this.pattern.exec(text); match !== null; match = this.pattern.exec(text)) {
      const name = match[0], end = match.index + name.length;
      const before = Array.from(text.slice(Math.max(0, match.index - 2), match.index)).at(-1);
      const [after, next] = Array.from(text.slice(end, end + 4)), letters = Array.from(name);
      const goesOn = after === "." || after === ":" ? joins("a", next) : joins(letters.at(-1)!, after);
      if (before === "." || joins(letters[0]!, before) || goesOn) {
        this.pattern.lastIndex = match.index + letters[0]!.length;
        continue;
      }
      if (match.index > done) parts.push(text.slice(done, match.index));
      parts.push({ name, id: this.names.get(name)! });
      done = end;
    }
    if (done < text.length || parts.length === 0) parts.push(text.slice(done));
    return parts;
  }
}

/** The worktrees this Chat's Collie can name, and what a press on one does; null in every other Chat. */
export interface CollieNames {
  readonly words: WorktreeWords;
  /** `beside`: the worktree opens in a pane beside this Chat; else the page goes to it */
  readonly beside: boolean;
  /** the worktree beside this Chat now */
  readonly shown: string | null;
  open(workspaceId: string): void;
}
export const CollieNamesContext = createContext<CollieNames | null>(null);
