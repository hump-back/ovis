import type { Agent } from "../agent.ts";
import { records } from "./records.ts";
import { input, written } from "./screen.ts";

export const qwen: Agent = {
  id: "qwen", name: "Qwen Code", reportedAs: ["qwen-code"],
  start: ({ model, resume }) => ["qwen", ...model ? ["--model", model] : [], ...resume ? ["--resume", resume] : []],
  first: ["--prompt-interactive"],
  input, written, namesAtOnce: true, records,
};
