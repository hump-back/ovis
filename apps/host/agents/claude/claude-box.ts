import { displayWidth } from "../../../../packages/protocol/secret-prompt.ts";
import { SOLID_RULE_RE } from "../../dialogs/shared.ts";

// Named sessions and OmO's running label can replace part of the rule.
export const BOX_LABELED_RULE_RE = /^─{2,}\s.*─$/;

/**
 * Claude Code 2.1.358 fits the title first, leaving as few as zero leading
 * strokes. The space before the title still occupies a cell. Only accept
 * this weaker marker directly above the prompt and at the exact width of
 * the solid bottom rule. Never use it as a bottom rule or inside a wrap.
 */
export function compactClaudeTop(lines: readonly string[], start: number, end: number): boolean {
  const top = lines[start]!.trimEnd();
  if (!/^─? [^\s─].* ─$/u.test(top) || !/^❯(?:\s|$)/u.test(lines[start + 1] ?? "")) return false;
  const bottom = lines[end]!.trimEnd();
  return SOLID_RULE_RE.test(bottom) && displayWidth(top) === bottom.length;
}
