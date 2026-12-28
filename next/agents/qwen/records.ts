import { basename } from "node:path";
import { qwenFile, qwenPrompt, qwenRecord, qwenResult } from "./format.ts";
import type { Records } from "../agent.ts";
import { type Json, jsonlRecords, type Place, type Told } from "../jsonl.ts";

const visible = (line: Json): boolean => line["isSidechain"] !== true && line["isMeta"] !== true;

function place(line: Json): Place | null {
  if (!visible(line) || typeof line["uuid"] !== "string") return null;
  const rewind = line["type"] === "system" && line["subtype"] === "rewind";
  const parent = line["parentUuid"];
  return {
    id: line["uuid"],
    parent: typeof parent === "string" ? parent : rewind && parent !== null ? "" : null,
    prompt: rewind,
    ...(rewind && { strict: true as const }),
  };
}

function tell(line: Json): Told[] {
  if (!visible(line)) return [];
  const at = typeof line["timestamp"] === "string" ? Date.parse(line["timestamp"]) || null : null;
  const prompt = qwenPrompt(line);
  if (prompt !== null) {
    return [{ type: "user", at, text: prompt, files: [], ...line["subtype"] === "mid_turn_user_message" && { during: true } }];
  }
  const { role, parts } = qwenRecord(line["message"]);
  if (!Array.isArray(parts)) return [];
  if (line["type"] === "tool_result") return parts.flatMap((part): Told[] => {
    const response = qwenRecord(qwenRecord(part).functionResponse);
    return typeof response.id === "string" && response.id ? [{ type: "answer", call: response.id, ...qwenResult(line, response, response.id) }] : [];
  });
  if (line["type"] !== "assistant" || role !== "model") return [];
  const told: Told[] = [], model = line["model"];
  if (typeof model === "string" && model) told.push({ type: "runs", runs: { model: { id: model, name: model } } });
  let prose = "";
  const flush = () => {
    if (prose.trim()) told.push({ type: "text", at, text: prose.trim() });
    prose = "";
  };
  for (const part of parts.map(qwenRecord)) {
    if (part.thought === true) continue;
    if (typeof part.text === "string") prose += part.text;
    const call = qwenRecord(part.functionCall);
    if (typeof call.id !== "string" || !call.id || typeof call.name !== "string") continue;
    flush();
    told.push({ type: "call", at, call: call.id, name: call.name === "run_shell_command" ? "shell" : call.name, input: qwenRecord(call.args) });
  }
  flush();
  return told;
}

export const records: Records = {
  ...jsonlRecords({
    of: async () => [],
    tell,
    place,
    bound: qwenFile,
    about: (record, lines) => {
      const folder = lines.find((line) => typeof line["cwd"] === "string")?.["cwd"] as string | undefined;
      return folder ? { folder, resume: basename(qwenFile(record).path, ".jsonl") } : null;
    },
  }),
  holds: true,
  own: async (running, _near, fresh) => running.held?.("qwen", fresh),
};
