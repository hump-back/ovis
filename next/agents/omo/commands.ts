import { homedir } from "node:os";
import { join } from "node:path";
import type { Command } from "../agent.ts";
import { listed, own } from "../commands.ts";
import { skillsOf } from "../pi/commands.ts";

const OWN = {
  account: "Manage the accounts of any provider", btw: "Ask something aside while it works", clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", computer: "Turn the use of the computer on or off",
  diff: "Show what changed in Git", doctor: "Check its memory", dream: "Go through several conversations for its memory", export: "Export the conversation", fallback: "Choose which models step in for another",
  fast: "Turn fast mode on or off", files: "Show the files of this session", goal: "Set, look at or clear the lasting goal", history: "Search the earlier messages", import: "Go on with an exported conversation",
  loop: "Run a prompt again and again", mcp: "Look at and manage MCP servers", memory: "Show what it remembers", model: "Choose the model", new: "Start a new conversation", people: "Show the people it knows",
  recompile: "Read its memory anew at the next turn", reflect: "Go through this conversation for its memory", reload: "Load skills, prompts and extensions anew", remember: "Keep something in its memory",
  rename: "Name the conversation", resume: "Go on with an earlier conversation", rules: "Show the rules that count here", search: "Search earlier conversations", session: "Show what this session has used",
  todo: "Show or change the list of what is to do", websearch: "Show what searches the web",
};

export const commands = async (): Promise<Command[]> => listed(own(OWN), await skillsOf([join(process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".omo", "agent"), "skills"), join(homedir(), ".agents", "skills")]));
