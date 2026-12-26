import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Command } from "../agent.ts";
import { files, json, listed, type Looks, own, skills, upwards } from "../commands.ts";

const home = (): string => process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".pi", "agent");

/** The skills in `roots`, each behind `skill:`, as pi and what is built on it call them. */
export const skillsOf = async (roots: readonly string[], off?: Looks["off"]): Promise<Command[]> =>
  (await Promise.all(roots.map((root) => skills(root, { deep: 4, named: true, ...off && { off } })))).flat().map((skill) => ({ ...skill, name: `skill:${skill.name}` }));

/** What the settings take out of the person's own skills: `-a/path`, or `!a*pattern`. */
async function left(): Promise<(folder: string) => boolean> {
  const { skills } = await json(join(home(), "settings.json")), all = Array.isArray(skills) ? skills.filter((one) => typeof one === "string") : [];
  const paths = all.filter((one) => one.startsWith("-")).map((one) => resolve(home(), one.slice(1).replace(/^~(?=\/|$)/, homedir()))), globs = all.filter((one) => one.startsWith("!")).map((one) => new Bun.Glob(one.slice(1)));
  return (folder) => {
    const file = join(folder, "SKILL.md");
    return paths.some((path) => path === file || path === folder || folder.startsWith(path + sep)) || globs.some((glob) => [folder, file, relative(home(), folder), relative(home(), file)].some((path) => glob.match(path)));
  };
}

/** Whether somebody trusts the project, or a folder above it: without that pi leaves alone what lies there. */
async function trusted(folder: string): Promise<boolean> {
  const [said, { defaultProjectTrust }] = await Promise.all([json(join(home(), "trust.json")), json(join(home(), "settings.json"))]);
  for (let at = await realpath(folder).catch(() => folder); ; at = dirname(at)) {
    const word = said[at];
    if (typeof word === "boolean") return word;
    if (at === dirname(at)) return defaultProjectTrust === "always";
  }
}

export async function commands(folder: string): Promise<Command[]> {
  const project = await trusted(folder), flat = { deep: 1 };
  return listed(own({
    clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", llama: "Manage the models of llama.cpp", mcp: "Look at and manage MCP servers", model: "Choose the model", name: "Name the conversation",
    new: "Start a new conversation", resume: "Go on with an earlier conversation", thinking: "Set how much it thinks",
  }), project ? await files(join(folder, ".pi", "prompts"), flat) : [], await files(join(home(), "prompts"), flat),
  await skillsOf(project ? [join(folder, ".pi", "skills"), ...(await upwards(folder)).map((at) => join(at, ".agents", "skills"))] : []),
  await skillsOf([join(home(), "skills"), join(homedir(), ".agents", "skills")], await left()));
}
