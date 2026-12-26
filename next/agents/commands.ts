import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Command } from "./agent.ts";
import { homedir } from "./homes.ts";

/** So many names are looked at below one folder, and so much is read of a file: anybody may have written them, and a link may lead to a whole disk. */
const NAMES = 5_000, TOP_BYTES = 8_192, WHOLE_BYTES = 2_000_000;

/** The first bytes of a plain file, or `whole` of it; null for what is none or longer. A pipe of that name would never end. */
async function text(path: string, whole = false, flags = 0): Promise<string | null> {
  try {
    await using file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | flags);
    const { size, ...is } = await file.stat().then((of) => ({ size: of.size, file: of.isFile() }));
    if (!is.file || (whole && size > WHOLE_BYTES)) return null;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(whole ? size : TOP_BYTES), 0, whole ? size : TOP_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } catch { return null; }
}
/** What a file of settings says; nothing where there is none, or none that can be read. */
const parsed = (parse: (text: string) => unknown) => async (file: string): Promise<Record<string, unknown>> => {
  try { return Object(parse(await text(file, true) ?? "")) as Record<string, unknown>; } catch { return {}; }
};
export const json = parsed(Bun.JSONC.parse), toml = parsed(Bun.TOML.parse), yaml = parsed(Bun.YAML.parse);

/** What is in a folder, as long as there is room for more names. */
async function inside(folder: string, room: { left: number }): Promise<{ folders: string[]; files: string[] }> {
  const found = { folders: [] as string[], files: [] as string[] };
  try {
    for await (const entry of await opendir(folder)) {
      if (room.left-- <= 0) break;
      if (entry.name.startsWith(".")) continue;
      if (!entry.isFile()) found.folders.push(join(folder, entry.name));
      if (!entry.isDirectory()) found.files.push(join(folder, entry.name));
    }
  } catch { /* it has none */ }
  return found;
}

const said = (top: Record<string, unknown>, name: string): string => JSON.stringify(top[name] ?? "").replaceAll('"', "").toLowerCase();
/** What stands at the top of a skill or a command file; `named`: by the name in it; `told`: one that has no word about itself is none. */
function read(top: string, name: string, named = false, told = named): Command[] {
  let of: Record<string, unknown> = {};
  try { of = Object(Bun.YAML.parse(/^---\r?\n([^]*?)\r?\n---/.exec(top)?.[1] ?? "")) as typeof of; } catch { /* it has its name */ }
  if (/^(?:false|no|off|0)$/.test(said(of, "user-invocable")) || said(of, "disable-slash-command") === "true") return [];
  const own = of["name"], about = typeof of["description"] === "string" ? of["description"].replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (told && !about) return [];
  return [{ name: named && typeof own === "string" && /^.{1,100}$/.test(own) ? own : name, about }];
}

export interface Looks {
  deep?: number;
  /** By what stands at their top, else by their folder. */
  named?: boolean;
  /** One that says nothing about itself there is none: so it is for most that go by that name. */
  told?: boolean;
  /** The real folders of those that are turned off. */
  off?: ReadonlySet<string> | ((folder: string) => boolean);
  /** As Codex looks: also in the folders of a skill, and at no `SKILL.md` that is a link. What it gives for a real folder stands before the name. */
  space?: (folder: string) => Promise<string | null>;
}
/** The skills in the folders of `root`, and in the folders of those down to `deep`. */
export async function skills(root: string, { deep = 1, named = false, told = named, off, space }: Looks = {}): Promise<Command[]> {
  const found: Command[] = [], seen = new Set<string>(), room = { left: NAMES };
  let folders = [root];
  for (let depth = 0; depth <= deep; depth++) {
    const next: string[] = [];
    for (const folder of folders) {
      // links may lead round in a circle
      const place = await realpath(folder).catch(() => null);
      if (place === null || seen.has(place)) continue;
      seen.add(place);
      const top = depth > 0 ? await text(join(folder, "SKILL.md"), false, space && constants.O_NOFOLLOW) : null;
      if (top !== null && !(typeof off === "function" ? off(folder) : off?.has(place))) {
        const before = await space?.(place);
        found.push(...read(top, basename(folder), named, told).map((skill) => before ? { ...skill, name: `${before}:${skill.name}` } : skill));
      }
      if ((top === null || space) && depth < deep) next.push(...(await inside(folder, room)).folders);
    }
    folders = next;
  }
  return found;
}

/** The command files in `root`, and in its folders down to `deep`: `git/commit.md` is `git:commit`. */
export async function files(root: string, { between = ":", deep = 4 }: { between?: string; deep?: number } = {}): Promise<Command[]> {
  const found: Command[] = [], seen = new Set<string>(), room = { left: NAMES };
  let folders = [{ at: root, before: "" }];
  for (let depth = 0; depth < deep; depth++) {
    const next: typeof folders = [];
    for (const { at, before } of folders) {
      const place = await realpath(at).catch(() => null);
      if (place === null || seen.has(place)) continue;
      seen.add(place);
      const { folders: inner, files } = await inside(at, room);
      for (const file of files) if (file.endsWith(".md")) { const top = await text(file); if (top !== null) found.push(...read(top, before + basename(file, ".md"))); }
      next.push(...inner.map((folder) => ({ at: folder, before: `${before}${basename(folder)}${between}` })));
    }
    folders = next;
  }
  return found;
}

/** The folder and those above it, up to its repository or the home folder. */
export async function upwards(folder: string): Promise<string[]> {
  const all: string[] = [];
  for (let at = folder; at !== homedir() && at !== dirname(at); at = dirname(at)) {
    all.push(at);
    if (await stat(join(at, ".git")).then(() => true, () => false)) break;
  }
  return all;
}

/** The folders in one, by name, `1.9` before `1.10`. */
export const folders = async (root: string): Promise<string[]> => (await inside(root, { left: NAMES })).folders.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

/** What a program does itself, by name. */
export const own = (commands: Readonly<Record<string, string>>): Command[] => Object.entries(commands).map(([name, about]) => ({ name, about }));

/** By name; the first of a name counts. One with a blank in it nobody can type. */
export const listed = (...commands: readonly (readonly Command[])[]): Command[] =>
  [...new Map(commands.flat().filter(({ name }) => !/\s/.test(name)).reverse().map((command) => [`${command.sign ?? "/"}${command.name}`, command])).values()].sort((a, b) => a.name.localeCompare(b.name));
