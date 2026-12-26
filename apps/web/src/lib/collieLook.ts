/**
 * The worktree the person looks at, which their next message to its project's Collie names (lib/collie.ts), so that "merge
 * this and close it" needs no name. It is the one that stands beside the Collie, else the one looked at last. The box
 * shows it before the message goes, and the person can leave it out there. Looking around sends nothing.
 */
import { createContext } from "react";
import type { SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { projectOf } from "./collie.ts";
import { collieWorktrees } from "./collieWords.ts";
import type { Translate } from "./i18n.ts";

/** `folder` tells a worktree from another one under the same workspace ID, which herdr gives out again. */
export interface LookedAt { readonly machineId: string; readonly collie: string; readonly workspace: string; readonly folder: string }
/** `visit` counts the times the person went to one: a message that named it may be known to have gone only after the next. */
export interface Visit extends LookedAt { readonly visit: number }
export interface Look extends Visit {
  /** a message named it since: once it is no longer beside the Collie, the next one need not */
  readonly told: boolean;
  /** the person left it out, until they look at it again */
  readonly out: boolean;
}
/** One for each Collie, the last. */
export type Looks = readonly Look[];

const STORAGE_KEY = "ovis:looked";
const ofCollie = (one: Pick<LookedAt, "machineId" | "collie">, other: Pick<LookedAt, "machineId" | "collie">): boolean => one.machineId === other.machineId && one.collie === other.collie;
export const sameLook = (one: LookedAt, other: LookedAt): boolean => ofCollie(one, other) && one.workspace === other.workspace && one.folder === other.folder;

/** What a pane on the screen shows of a Collie's project: the worktree it is in, and that Collie. Null for any other pane. */
export function lookAt(machineId: string, snapshot: SessionSnapshot | null | undefined, paneId: string | null): LookedAt | null {
  const workspace = snapshot?.panes.find((pane) => pane.pane_id === paneId)?.workspace_id;
  if (!snapshot || workspace === undefined) return null;
  for (const collie of snapshot.collies ?? []) {
    const folder = collieWorktrees(snapshot, collie).find((worktree) => worktree.workspace_id === workspace)?.worktree?.checkout_path;
    if (folder !== undefined) return { machineId, collie, workspace, folder };
  }
  return null;
}

/** `again`: the person went to it, or pressed its name: whatever they talked of since, it is what they looked at last */
export function looked(looks: Looks, { machineId, collie, workspace, folder }: LookedAt, again: boolean): Looks {
  const at = { machineId, collie, workspace, folder };
  const before = looks.find((look) => ofCollie(look, at));
  if (!before) return [...looks, { ...at, visit: 0, told: false, out: false }];
  if (sameLook(before, at) && !again) return looks;
  return looks.map((look) => look === before ? { ...at, visit: before.visit + 1, told: false, out: false } : look);
}

/** What stands on the screen without being gone to: the one named already stays the one, while it is there too. */
export function inSight(looks: Looks, shown: readonly LookedAt[]): Looks {
  return shown.reduce((now, at) => now.some((look) => shown.some((each) => sameLook(look, each)) && ofCollie(look, at)) ? now : looked(now, at, false), looks);
}

export function marked(looks: Looks, at: Visit, mark: "told" | "out"): Looks {
  const meant = looks.find((look) => sameLook(look, at) && look.visit === at.visit);
  return !meant || meant[mark] ? looks : looks.map((look) => look === meant ? { ...look, [mark]: true } : look);
}

/** What a message to this Collie names now. A worktree that is gone is nothing to name. */
export interface Named { readonly at: Visit; readonly beside: boolean; readonly name: string; /** another checkout of the project goes by the name too */ readonly shared: boolean }
export function named(looks: Looks, machineId: string, collie: string, snapshot: SessionSnapshot, shown: readonly LookedAt[]): Named | null {
  const look = looks.find((each) => ofCollie(each, { machineId, collie }));
  if (!look || look.out || snapshot.collies?.includes(collie) !== true) return null;
  const beside = shown.some((each) => sameLook(each, look));
  const workspace = collieWorktrees(snapshot, collie).find((each) => each.workspace_id === look.workspace && each.worktree?.checkout_path === look.folder);
  if (!workspace || (look.told && !beside)) return null;
  const { machineId: machine, workspace: id, folder, visit } = look;
  return { at: { machineId: machine, collie, workspace: id, folder, visit }, beside, name: workspace.label, shared: sharesName(snapshot, workspace) };
}

const sharesName = (snapshot: SessionSnapshot, workspace: WorkspaceInfo): boolean =>
  snapshot.workspaces.some((other) => other.workspace_id !== workspace.workspace_id && other.label === workspace.label && projectOf(other) === projectOf(workspace));

/** One line, whatever a label holds: any agent on the PC can give one, and this line stands in the person's message. */
const plain = (text: string): string => text.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, " ").replaceAll('"', "'").trim();
const NAME_CHARS = 80;

/** The line itself, in the person's language: the name, and the branch and the folder, which only this worktree has. */
export function lookLine({ at, beside, name }: Named, branch: string | null, t: Translate): string {
  const short = plain(name), cut = short.length > NAME_CHARS ? `${short.slice(0, NAME_CHARS - 1)}…` : short;
  const worktree = `"${cut}" (${[...(branch === null ? [] : [plain(branch)]), plain(at.folder)].join(", ")})`;
  return `[${t(beside ? "Worktree open beside this chat: {worktree}" : "Worktree I looked at last: {worktree}", { worktree })}]`;
}

/** After the person's own words. A cancelled message that Claude put back in the box has its line already. */
export const withLook = (message: string, line: string): string => line === "" || message.includes(line) ? message : `${message}\n\n${line}`;

/** What the box of a Collie's Chat offers to name; null in every other Chat. */
export interface OfferedLook {
  readonly named: Named;
  readonly branch: string | null;
  readonly mark: (at: Visit, mark: "told" | "out") => void;
}
export const CollieLookContext = createContext<OfferedLook | null>(null);

function readLook(value: unknown): Look[] {
  const look = value as Partial<Look> | null;
  if (!look || typeof look !== "object" || [look.machineId, look.collie, look.workspace, look.folder].some((part) => typeof part !== "string")) return [];
  return [{ machineId: look.machineId!, collie: look.collie!, workspace: look.workspace!, folder: look.folder!, visit: Number(look.visit) || 0, told: look.told === true, out: look.out === true }];
}

/** This window's, as what stands beside its Collies is (lib/collieBeside.ts): a phone draws its page again often. */
export function storedLooks(): Looks {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
    return Array.isArray(value) ? value.flatMap(readLook) : [];
  } catch {
    return [];
  }
}

export function storeLooks(looks: Looks): void {
  try {
    if (looks.length === 0) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(looks));
  } catch {
  }
}
