import { describe, expect, test } from "bun:test";
import { parseOmpSuggestion } from "./omp-input.ts";

const fg = (r: number, g: number, b: number) => `\u001b[38;2;${r};${g};${b}m`;
const RESET = "\u001b[0m";

describe("omp's predicted next prompt", () => {
  // omp 18.18.3 as herdr reads it with ANSI at 120 columns, in the default band composer
  const status = ` ${fg(107, 114, 128)}π${RESET} ${fg(42, 48, 56)}>${RESET} ${fg(0, 180, 255)}◒ GPT-6.1 Sol${RESET} ${fg(42, 48, 56)}>${RESET} ${fg(0, 180, 255)}─2%${RESET}${fg(42, 48, 56)}${"─".repeat(40)}${RESET}`;
  const band = (input: string) => `${RESET}${fg(0, 180, 255)}╰─ ${RESET}${input}${" ".repeat(60)}`;
  const DARK_DIM = fg(95, 102, 115);
  const LIGHT_DIM = fg(118, 118, 118);
  const screen = (...composer: string[]) => [
    " Done: the tests pass and the branch is pushed.",
    "",
    ...composer,
    "",
  ].join("\r\n");

  test("reads the prediction in the empty composer, over a dark or a light background", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`${LIGHT_DIM}그럼 다음 단계는 뭐야?${RESET}`)))).toBe("그럼 다음 단계는 뭐야?");
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38;5;242mopen the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen("", band(`${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
  });

  test("past omp's own cursor, drawn steady when the hardware cursor is off", () => {
    // omp 18.18 draws `▏` without blink, in the terminal's own color; Vim's normal mode an inverse blank
    expect(parseOmpSuggestion(screen(status, band(`▏${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`\u001b[7m \u001b[0m${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`|${DARK_DIM}open the PR${RESET}`)))).toBeNull();
  });

  test("in the other composer shapes", () => {
    const rule = `${fg(61, 66, 74)}${"─".repeat(118)}${RESET}`;
    expect(parseOmpSuggestion(screen(`${fg(61, 66, 74)}╭─ π > GPT-6.1 Sol ${"─".repeat(90)}╮${RESET}`, `${fg(61, 66, 74)}╰─ ${RESET}${DARK_DIM}open the PR${RESET}${" ".repeat(80)}${fg(61, 66, 74)}─╯${RESET}`))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(rule, `${fg(0, 180, 255)}❯ ${RESET}${DARK_DIM}open the PR${RESET}`, rule, status))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(rule, `${DARK_DIM}open the PR${RESET}`, rule, status))).toBe("open the PR");
  });

  test("a pi prediction that begins like another shape's gutter keeps it (#3643)", () => {
    const rule = `${fg(61, 66, 74)}${"─".repeat(118)}${RESET}`;
    expect(parseOmpSuggestion(screen(rule, `${DARK_DIM}| continue${RESET}`, rule, status))).toBe("| continue");
    expect(parseOmpSuggestion(screen(rule, `\u001b[38;5;244m❯ ${RESET}\u001b[38;5;244mopen the PR${RESET}`, rule, status))).toBe("open the PR");
    // and its empty composer's right-aligned hint is no prediction, nor read from the `❯ ` on. omp draws the hint's
    // key (⇧⇥) in its accent; here all of it is in the dim, the case where only the `❯ ` reading could take it
    for (const spaces of [40, 80, 125]) {
      const edge = `${fg(61, 66, 74)}${"─".repeat(spaces + 20)}${RESET}`;
      const hint = `\u001b[38;5;244m❯ ${RESET}${" ".repeat(spaces)}\u001b[38;5;244mShift+Tab effort${RESET}`;
      expect(parseOmpSuggestion(screen(edge, hint, edge, status))).toBeNull();
    }
    for (const cap of ["+ ", "▐ ", "▎ ", "╰─ "]) expect(parseOmpSuggestion(screen(rule, `${DARK_DIM}${cap}check the diff${RESET}`, rule, status)), cap).toBe(`${cap}check the diff`);
    expect(parseOmpSuggestion(screen(`${fg(61, 66, 74)}╭─ π > GPT-6.1 Sol ${"─".repeat(90)}╮${RESET}`, `${fg(61, 66, 74)}│ ${RESET}${DARK_DIM}open the PR${RESET}`, `${fg(61, 66, 74)}╰${"─".repeat(116)}╯${RESET}`))).toBe("open the PR");
  });

  test("nothing while text is typed: omp paints it in its contrast-safe fallback for the theme's text", () => {
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}hello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(0, 0, 0)}hello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38;5;254mhello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band("hello typed text")))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}open ${RESET}${DARK_DIM}the PR${RESET}`)))).toBeNull();
  });

  test("nothing for the empty composer's right-aligned hint, or an empty composer", () => {
    expect(parseOmpSuggestion(screen(status, band(`${" ".repeat(70)}${fg(0, 180, 255)}⇧⇥${RESET} ${DARK_DIM}effort${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band("")))).toBeNull();
  });

  test("nothing for a prediction cut short at the row's edge", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}update the changelog, then open the PR and ask for a rev…${RESET}`)))).toBeNull();
  });

  test("nothing for a colored glyph alone: it is no prompt", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}●${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}계속${RESET}`)))).toBe("계속");
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}2${RESET}`)))).toBe("2");
  });

  test("nothing for typed text in a theme's own text color, a named color, or a custom theme's color", () => {
    // dark-poimandres sets text #a6accd; the 16 named colors are the terminal's to pick
    expect(parseOmpSuggestion(screen(status, band(`${fg(166, 172, 205)}hello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(205, 214, 244)}hello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`\u001b[90mhello typed text${RESET}`)))).toBeNull();
    // light-poimandres types in #506477, another theme's dim; a skill reads in an accent, as #7e57c2 is one
    expect(parseOmpSuggestion(screen(status, band(`${fg(80, 100, 119)}hello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`\u001b[1m${fg(126, 87, 194)}/skill:review${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38;5;60mhello typed text${RESET}`)))).toBeNull();
    // a typed model @mention, which omp 18.14 draws bold in statusLineModel: six built-in themes map that to the cells 59
    // and 248 without truecolor, another theme's dim; a prediction in those cells is never bold (#3643)
    for (const cell of [59, 248]) {
      expect(parseOmpSuggestion(screen(status, band(`\u001b[38;5;${cell}m\u001b[1m◆ opus-5.5\u001b[22m\u001b[39m${RESET}`)))).toBeNull();
      expect(parseOmpSuggestion(screen(status, band(`\u001b[38;5;${cell}mopen the PR${RESET}`)))).toBe("open the PR");
    }
  });

  test("nothing for a queue draft's header, drawn in the same dim over the draft's blank first row", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}Queueing ➤${RESET}`), "   "))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}Queueing \u{f054}${RESET}`)))).toBeNull();
  });

  test("a prediction with a character outside the BMP", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}🚀 ship it, 𠮷野家 다음${RESET}`)))).toBe("🚀 ship it, 𠮷野家 다음");
  });

  test("a typed `|` or `▏` is no cursor: omp paints it in its text color", () => {
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}|${RESET}${DARK_DIM}continue${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}▏${RESET}${DARK_DIM}continue${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}▏continue${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}▏continue${RESET}`)))).toBe("▏continue");
    expect(parseOmpSuggestion(screen(status, band(`|${DARK_DIM}continue${RESET}`)))).toBeNull();
  });

  test("colors in their colon form, and a background whose channels look like codes", () => {
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38:2::95:102:115mopen the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38:2:95:102:115mopen the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`\u001b[38:2::229:229:231mhello typed text${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`${fg(229, 229, 231)}\u001b[4:3m\u001b[58:2::255:95:95mhelo\u001b[4:0m\u001b[59m${RESET}`)))).toBeNull();
    expect(parseOmpSuggestion(screen(status, band(`\u001b[48:2::0:7:2m${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
    expect(parseOmpSuggestion(screen(status, band(`\u001b[48;2;0;7;2m${DARK_DIM}open the PR${RESET}`)))).toBe("open the PR");
  });

  test("only a composer that ends the screen", () => {
    expect(parseOmpSuggestion(screen(status, band(`${DARK_DIM}open the PR${RESET}`), "  /review  Review the changes"))).toBeNull();
    expect(parseOmpSuggestion(screen(`${DARK_DIM}open the PR${RESET}`))).toBeNull();
    expect(parseOmpSuggestion(screen(status, `${DARK_DIM}open the PR${RESET}`))).toBeNull();
  });
});
