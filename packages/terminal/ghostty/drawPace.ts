/**
 * more output than this written between two drawn frames makes the second a flood's frame: characters of text (UTF-16
 * code units; a Hangul syllable counts one, not its three UTF-8 bytes), however the stream hands it over (textUnits)
 */
export const FLOOD_CHARS = 4 * 1024;
/** a flood's frames in a row before the drawing is paced */
export const FLOOD_FRAMES = 3;
export const FLOOD_GAP_MIN_MS = 100;
export const FLOOD_GAP_MAX_MS = 500;
/** a paced frame waits this many times what the last one cost to draw and lay out */
const FLOOD_GAP_COST = 3;

/**
 * The UTF-16 code units `data` holds. UTF-8 is counted without decoding it: a continuation byte counts with the byte that
 * leads its character, which the write before may hold (so up to three open a write uncounted), and a stray one counts one,
 * as the replacement character it is drawn as.
 */
export function textUnits(data: string | Uint8Array): number {
  if (typeof data === "string") return data.length;
  let units = 0;
  let expected = 3;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]!;
    if (byte < 0x80) {
      units++;
      expected = 0;
    } else if (byte < 0xc0) {
      if (expected > 0) expected--;
      else units++;
    } else {
      units += byte >= 0xf0 ? 2 : 1;
      expected = byte >= 0xf0 ? 3 : byte >= 0xe0 ? 2 : 1;
    }
  }
  return units;
}

/**
 * When a terminal flooded with output draws its next frame. Every byte is parsed as it comes; only the drawing waits.
 * Drawing every animation frame of a flood (a 4 MB `cat`, `seq` on a raw herdr-core stream) costs a slow device nearly
 * all of it in layout, for frames nobody can read. So once FLOOD_FRAMES drawn frames in a row each came after more than
 * FLOOD_CHARS of output, a frame for new output waits until three times what the last one cost has passed since it began,
 * at least FLOOD_GAP_MIN_MS and at most FLOOD_GAP_MAX_MS: the device spends about a quarter of the flood drawing.
 *
 * The flood is told by how much output came between frames, never by how many frames come: typing echoes a few bytes, and a TUI redraws
 * a screen at a time, so both are drawn in the next animation frame. A key the user types ends the pacing at once.
 */
export class DrawPace {
  private written = 0;
  private floodFrames = 0;
  private drawnAt = -Infinity;
  private cost = 0;

  wrote(units: number): void { this.written += units; }

  /** A frame is drawn at `now`. True when it is a flood's: its cost is then told through `drawn`. */
  drawing(now: number): boolean {
    this.floodFrames = this.written > FLOOD_CHARS ? this.floodFrames + 1 : 0;
    this.written = 0;
    this.drawnAt = now;
    return this.floodFrames > 0;
  }

  /** what the frame `drawing` began cost to draw and lay out */
  drawn(cost: number): void { this.cost = cost; }

  /** the user typed: what the program answers is drawn at once */
  typed(): void { this.floodFrames = 0; }

  /** How long from `now` a frame for new output waits: 0 draws it in the next animation frame. */
  wait(now: number): number {
    if (this.floodFrames < FLOOD_FRAMES) return 0;
    const gap = Math.min(FLOOD_GAP_MAX_MS, Math.max(FLOOD_GAP_MIN_MS, FLOOD_GAP_COST * this.cost));
    return Math.max(0, gap - (now - this.drawnAt));
  }
}
