import { linesOf } from "../screen.ts";

const RULE = /^ *─{8,}(?: [^─]+ ─+)?$/;
const PROMPT = /^ *> {0,3}/;
const PLACEHOLDER = "Type your message or @path/to/file";

/** Qwen draws the composer between two rules, immediately above its status row. */
export function written(screen: string): string | null {
  const lines = linesOf(screen);
  const footer = lines.findLastIndex(line => line.trim() !== "");
  if (footer < 3 || !/^ *➜ +\S/.test(lines[footer]!) || !RULE.test(lines[footer - 1]!)) return null;
  const bottom = footer - 1;
  const top = lines.findLastIndex((line, index) => index < bottom && RULE.test(line));
  if (top < 0) return null;
  const box = lines.slice(top + 1, bottom);
  const sign = PROMPT.exec(box[0] ?? "");
  if (!sign || !box.slice(1).every(line => !line || /^ {4}/.test(line))) return null;
  const text = [box[0]!.slice(sign[0].length), ...box.slice(1).map(line => line.slice(sign[0].length))].join("\n").trimEnd();
  return text === PLACEHOLDER ? "" : text;
}

export function input(screen: string): "empty" | "draft" | null {
  const text = written(screen);
  return text === null ? null : text ? "draft" : "empty";
}
