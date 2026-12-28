/** The top-level records shared by both Ovis readers of Qwen Code's JSONL. */
export function qwenRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function qwenPrompt(value: unknown): string | null {
  const entry = qwenRecord(value);
  const message = qwenRecord(entry.message);
  if (entry.type !== "user" || (entry.subtype !== undefined && entry.subtype !== "mid_turn_user_message")
    || entry.isSidechain === true || entry.isMeta === true || message.role !== "user" || !Array.isArray(message.parts)) return null;
  const parts = message.parts.map(qwenRecord);
  if (parts.some(part => "functionResponse" in part)) return null;
  return parts.flatMap(({ thought, text }) => thought !== true && typeof text === "string" ? [text] : []).join("").trim() || null;
}

export function qwenResult(entry: Record<string, unknown>, response: Record<string, unknown>, id: string): { text: string; ok: boolean } {
  const value = response.response;
  const payload = qwenRecord(value), result = qwenRecord(entry.toolCallResult);
  const detail = result.callId === id ? result : {};
  const text = payload.error ?? payload.output ?? value;
  const failed = payload.error != null || detail.status === "error" || detail.status === "cancelled"
    || detail.executionStatus === "error" || detail.executionStatus === "not_started";
  return { text: typeof text === "string" ? text : JSON.stringify(text ?? {}), ok: !failed };
}

/** Private reader key. The chat ID uses the path alone so it survives the first write. */
export const qwenFileKey = (path: string, { dev, ino }: { dev: number | bigint; ino: number | bigint }): string => `${path}\0${dev}:${ino}`;

export function qwenFile(record: string): { path: string; identity: string } {
  const boundary = record.lastIndexOf("\0");
  if (boundary < 0) throw new Error("Qwen transcript has no file binding");
  return { path: record.slice(0, boundary), identity: record.slice(boundary + 1) };
}
