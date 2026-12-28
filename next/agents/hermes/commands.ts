import { dirname, join } from "node:path";
import type { Command } from "../agent.ts";
import { listed, own, skills, yaml } from "../commands.ts";
import { STORE } from "./records.ts";

const OWN = {
  approvals: "Set what it asks for before it acts", bg: "Run a prompt in a session of its own", branch: "Branch the conversation", btw: "Ask something aside while it works", clear: "Start a new conversation", compress: "Summarize the conversation to free context",
  context: "Show what fills the context", cron: "Manage what runs at a time", diff: "Show what changed in Git", export: "Export a profile", fast: "Turn fast mode on or off", goal: "Set the lasting goal", heartbeat: "Say something again and again when it rests",
  help: "Show its commands", init: "Write an AGENTS.md for this project", insights: "Show how it is used", kanban: "Show the board of tasks", learn: "Make a skill of something", loop: "Run a prompt again and again", memory: "Look through its memory",
  moa: "Ask several models at once", new: "Start a new conversation", personality: "Choose how it speaks", plan: "Write a plan and do nothing yet", profile: "Show its profile", queue: "Keep a prompt for the next turn", reasoning: "Set how much it thinks",
  refine: "Learn from this conversation", reload: "Read its settings anew", "reload-skills": "Look for skills anew", resume: "Go on with an earlier conversation", retry: "Send the last message again", review: "Have another agent review the work",
  rollback: "Go back to an earlier state of the files", save: "Export the conversation", status: "Show how the session stands", steer: "Say something to it while it works", stop: "Stop what runs in the background", title: "Name the conversation", tools: "Turn its tools on or off",
  usage: "Show what was used", version: "Show its version", worktree: "Manage worktrees", yolo: "Turn off that it asks first",
};

/** Written in small letters with a line between the words. */
const plain = (name: string): string => name.toLowerCase().replace(/[ _]/g, "-").replace(/[^\p{L}\p{N}-]/gu, "").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
export async function commands(): Promise<Command[]> {
  const home = dirname(STORE), { disabled } = Object((await yaml(join(home, "config.yaml")))["skills"]) as { disabled?: unknown }, off = Array.isArray(disabled) ? disabled : [];
  return listed(own(OWN), (await skills(join(home, "skills"), { deep: 5, named: true, told: false })).flatMap((skill) => off.includes(skill.name) || !plain(skill.name) ? [] : [{ ...skill, name: plain(skill.name) }]));
}
