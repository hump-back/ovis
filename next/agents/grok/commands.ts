import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "../agent.ts";
import { files, listed, own, skills, upwards } from "../commands.ts";

const OWN = {
  btw: "Ask something aside while it works", compact: "Summarize the conversation to free context", "deep-research": "Search the web and write a report", effort: "Set how much it thinks", goal: "Set, look at or clear the lasting goal",
  model: "Choose the model", new: "Start a new conversation", rename: "Name the conversation", resume: "Go on with an earlier conversation",
};

/** Its own, and the skills and command files it finds in the folders of others as well. */
export async function commands(folder: string): Promise<Command[]> {
  const home = process.env["GROK_HOME"] || join(homedir(), ".grok");
  const roots = [...(await upwards(folder)).flatMap((at) => [".grok", ".agents", ".claude", ".cursor"].map((kind) => join(at, kind))), home, ...[".claude", ".cursor", ".agents"].map((kind) => join(homedir(), kind)), join(home, "bundled")];
  const found = await Promise.all(roots.flatMap((root) => [skills(join(root, "skills"), { deep: 4, named: true }), files(join(root, "commands"), { deep: 1 })]));
  return listed(own(OWN), found.flat());
}
