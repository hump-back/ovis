import { join } from "node:path";
import type { Command } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";
import { configs, homedir, run } from "../homes.ts";

const OWN = {
  compact: "Summarize the conversation to free context", exit: "End OpenCode", init: "Write an AGENTS.md for this project", new: "Start a new conversation",
  redo: "Take the undoing back", review: "Review the changes", undo: "Take the last message back", update: "Update OpenCode",
};
/** What came with its second version, which has the skills behind an `@` instead: only its own list can add one of those to a message, so they are not in this one. */
const SECOND = { cd: "Go to another folder", clear: "Empty the conversation", highlights: "Show what is new", pair: "Connect another device", reload: "Read its settings anew", rename: "Name the conversation", restart: "Start its server anew", stats: "Show what was used", terminal: "Open a terminal" };

/** The commands somebody wrote into its settings. */
const written = async (folder: string): Promise<Command[]> => (await Promise.all(["opencode.json", "opencode.jsonc"].map((file) => json(join(folder, file))))).flatMap((settings) => Object.entries(Object(settings["command"] ?? settings["commands"]) as Record<string, { description?: unknown } | null>)
  .map(([name, command]) => ({ name, about: typeof command?.description === "string" ? command.description : "" })));

/** Null while nobody knows. */
let second: Promise<boolean | null> | undefined;
export async function commands(folder: string): Promise<Command[]> {
  const project = await upwards(folder), config = process.env["OPENCODE_CONFIG_DIR"] || join(configs(), "opencode");
  const isSecond = await (second ??= run(["opencode", "--version"]).then((said) => { if (said === null) second = undefined; return said === null ? null : /\bv?([2-9]|\d\d)\.\d+\.\d/.test(said); }));
  const places = [...project.map((at) => join(at, ".opencode")), config], shared = [...project, homedir()].flatMap((at) => [join(at, ".agents"), join(at, ".claude")]);
  const [ofSettings, ofFiles, ofSkills] = await Promise.all([
    Promise.all([...project, ...places].map(written)),
    Promise.all(places.flatMap((at) => ["commands", "command"].map((kind) => files(join(at, kind), { between: "/" })))),
    isSecond !== false ? [] : Promise.all([...places.flatMap((at) => ["skills", "skill"].map((kind) => join(at, kind))), ...shared.map((at) => join(at, "skills"))].map((root) => skills(root, { deep: 4 }))),
  ]);
  return listed(own(isSecond ? { ...OWN, ...SECOND } : OWN), ofSettings.flat(), ofFiles.flat(), ofSkills.flat());
}
