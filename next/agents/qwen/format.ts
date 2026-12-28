/** The top-level records shared by both Ovis readers of Qwen Code's JSONL. */
export function qwenRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function qwenPromptParts(entry: Record<string, unknown>): Record<string, unknown>[] | null {
  const message = qwenRecord(entry.message);
  if (entry.type !== "user" || (entry.subtype !== undefined && entry.subtype !== "mid_turn_user_message")
    || entry.isSidechain === true || entry.isMeta === true || message.role !== "user" || !Array.isArray(message.parts)) return null;
  const parts = message.parts.map(qwenRecord);
  return parts.some(part => "functionResponse" in part) ? null : parts;
}

export function qwenPrompt(value: unknown): string | null {
  const parts = qwenPromptParts(qwenRecord(value));
  return parts?.flatMap(({ thought, text }) => thought !== true && typeof text === "string" ? [text] : []).join("").trim() || null;
}

interface QwenTextAttachment {
  id: string;
  text: string;
  paths: string[];
}

const ATTACHMENT_COUNT = 32;
const ATTACHMENT_PATH_BYTES = 4096;
const PATH_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/u;

/** An @ expansion keeps the exact text the person sent alongside its successful file reads. */
export function qwenTextAttachment(entry: Record<string, unknown>): QwenTextAttachment | undefined {
  if (entry.type !== "system" || entry.subtype !== "at_command" || entry.isMeta === true
    || entry.isSidechain === true || typeof entry.uuid !== "string" || !entry.uuid) return;
  const { status, userText, filesRead } = qwenRecord(entry.systemPayload);
  if (status !== "success" || typeof userText !== "string" || !Array.isArray(filesRead) || filesRead.length === 0) return;
  const paths = new Set<string>();
  for (const path of filesRead) {
    if (typeof path !== "string" || !path || !userText.includes("@" + path)) return;
    if (paths.size < ATTACHMENT_COUNT && path.startsWith("/") && !path.startsWith("//") && !path.endsWith("/")
      && Buffer.byteLength(path) <= ATTACHMENT_PATH_BYTES && !PATH_CONTROL.test(path)) paths.add(path);
  }
  return { id: entry.uuid, text: userText, paths: [...paths] };
}

export function qwenOriginalAttachedPrompt(entry: Record<string, unknown>, attachment: QwenTextAttachment): string | undefined {
  if (entry.parentUuid !== attachment.id) return;
  const parts = qwenPromptParts(entry);
  if (parts && parts.length > 1 && parts[0]?.text === attachment.text) return attachment.text;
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
