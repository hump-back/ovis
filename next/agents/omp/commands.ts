import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "../agent.ts";
import { files, listed, own, skills, upwards } from "../commands.ts";

const OWN = {
  "add-dir": "Add a folder to this session", advisor: "Have a second model look at each turn", browser: "Show or hide the browser it uses", btw: "Ask something aside while it works", compact: "Summarize the conversation to free context",
  computer: "Turn the use of the computer on or off", dump: "Copy the whole conversation", export: "Export the conversation", "extended-context": "Turn the larger context on or off", fast: "Turn fast mode on or off", force: "Make the next turn use a tool",
  "forget-approvals": "Forget what was allowed for good", fresh: "Start anew with the provider, in the same conversation", handoff: "Sum the session up and go on with that", init: "Write an AGENTS.md for this project", jobs: "Show what runs in the background",
  memory: "Look at and look after its memory", model: "Choose the model", modelpreset: "Keep and change sets of models", pin: "Keep this session at the top", prewalk: "Hand over once to another model", ratchet: "Improve a prompt by its measure",
  "reload-plugins": "Load skills, commands and plugins anew", "remove-dir": "Take a folder out of this session", rename: "Name the conversation", resume: "Go on with an earlier conversation", retry: "Try the last turn again", security: "Look for security faults",
  shake: "Drop what is large from the context", share: "Share the conversation by a link", skillful: "Tell it of all skills or not", slow: "Turn slow mode on or off", ssh: "Manage SSH hosts", switch: "Choose the model for this session", todo: "Show or change the list of what is to do",
  trace: "Show this session's course", wt: "Go on in a new worktree",
};

/** Its own, the command files, and the skills it finds in the folders of others as well. */
export async function commands(folder: string): Promise<Command[]> {
  const agent = process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".omp", "agent"), project = await upwards(folder), claude = join(homedir(), ".claude");
  // those of the person for Claude it takes only where its settings say so
  const roots = [...project.map((at) => join(at, ".omp")), agent, ...project.map((at) => join(at, ".claude")), ...project.flatMap((at) => [join(at, ".agent"), join(at, ".agents")]), join(homedir(), ".agents")];
  const [found, written] = await Promise.all([Promise.all(roots.map((root) => skills(join(root, "skills"), { named: true }))), Promise.all([...[join(folder, ".omp"), agent].map((root) => files(join(root, "commands"), { deep: 1 })), ...[claude, join(folder, ".claude")].map((root) => files(join(root, "commands")))])]);
  return listed(own(OWN), written.flat(), found.flat().map((skill) => ({ ...skill, name: `skill:${skill.name}`, inside: true as const })));
}
