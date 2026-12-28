import type { ScreenCell, ScreenLine, ScreenRows } from "./terminalScreen.ts";

// Matches Codex's prompt markers (`›` normally, `»` at Ultra effort; packages/protocol/input-row.ts),
// excluding arbitrary `>` text such as Markdown blockquotes.
const isCodexPromptMarker = (text: string): boolean => /^[›»](?: |$)/.test(text.trimStart());
const isCodexNumberedRow = (text: string): boolean => /^[›»] \d+\./.test(text.trimStart());
const CODEX_PICKER_HINT = /\besc (?:back|cancel|close|exit|dismiss)\b|\benter (?:select|submit|save|continue|open|resume)\b/;

function rowBgKey(line: ScreenLine | undefined, scratch: ScreenCell): string | null {
  if (!line) return null;
  const cell = line.getCell(0, scratch);
  if (!cell || cell.isBgDefault()) return null;
  return `${cell.isBgRGB() ? "r" : "p"}:${cell.getBgColor()}`;
}

/**
 * Zero-based row inside Codex's scrollable transcript for touch wheel reports, or null when
 * the grid has no visible transcript row between Codex's header and composer.
 *
 * Inspects the rendered screen when available to clear both multi-row top headers (top bar +
 * wrapped pinned prompt sharing a non-default background) and bottom composers (including tall
 * multiline drafts starting with `›`). Falls back to a safe interior band on blank grids.
 */
export function codexTranscriptRow(rows: number, screen?: ScreenRows | null): number | null {
  if (rows <= 2) return null;
  let top = 2;
  let bottom = Math.max(top, rows - 7);
  if (screen) {
    const base = screen.viewportY;
    const scratch = screen.getNullCell();
    const textAt = (y: number): string => screen.getLine(base + y)?.translateToString(true) ?? "";

    const bg0 = rowBgKey(screen.getLine(base), scratch);
    const bg1 = rowBgKey(screen.getLine(base + 1), scratch);
    const promptAt0 = isCodexPromptMarker(textAt(0)) && !isCodexNumberedRow(textAt(0));
    const promptAt1 = isCodexPromptMarker(textAt(1)) && !isCodexNumberedRow(textAt(1));
    let headerEnd = 0;
    if (promptAt1) {
      headerEnd = 2;
      if (bg1 !== null) {
        while (headerEnd < rows && rowBgKey(screen.getLine(base + headerEnd), scratch) === bg1) headerEnd++;
      }
    } else if (promptAt0) {
      headerEnd = 1;
      if (bg0 !== null) {
        while (headerEnd < rows && rowBgKey(screen.getLine(base + headerEnd), scratch) === bg0) headerEnd++;
      }
    }

    // Bottom landmark: last composer prompt (`› ` or Ultra `» `) below any pinned header band.
    // Skip numbered picker items (`› 1.`) only when a picker hint sits below them so a user's
    // numbered composer draft (`› 1. ...`) is still recognized as the composer boundary.
    let composerTop = -1;
    let sawPickerHintBelow = false;
    for (let y = rows - 1; y >= Math.max(1, headerEnd); y--) {
      const lineText = textAt(y);
      if (isCodexPromptMarker(lineText) && !(sawPickerHintBelow && isCodexNumberedRow(lineText))) {
        composerTop = y;
        break;
      }
      if (CODEX_PICKER_HINT.test(lineText)) sawPickerHintBelow = true;
    }
    if (headerEnd > 0) top = headerEnd;
    else if (composerTop >= 0) top = 1;
    if (composerTop >= 0) bottom = composerTop - 1;
    if (composerTop >= 0 && bottom < top) return null;
  }
  if (top >= rows) return null;
  const clampedBottom = Math.min(rows - 1, Math.max(top, bottom));
  return Math.floor((top + clampedBottom) / 2);
}
