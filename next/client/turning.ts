import { crc32, deflateSync } from "node:zlib";
import type { Plugin } from "vite";

/**
 * The ring that says that an agent works: a faint circle with a bright quarter that goes round (.turns in style.css). There
 * may be a hundred of them for hours, and an animation gives each a layer of its own, which makes a frame of a chat that is
 * scrolled three times as long; a timer has the page do more at rest than anything else on it. So it is a moving picture:
 * the browser shows its next step by itself, the same one in all of them, and none in a page that is out of sight. As a
 * mask it could take any colour, but that costs WebKit twice as much, so the build draws one for each theme, and own-theme.ts
 * puts the colour of one that somebody brought along into its palette, the first chunk behind the head.
 */
const STEPS = 8, TURN_S = .9;
/** Four times its 11px, which stays sharp on every screen: a circle through the middle of its line, half of that line, and how much of it is seen where it is faint. */
const SIZE = 44, RADIUS = 18, HALF = 4, FAINT = .27;
/** So many points of each pixel are looked at, in a row and in a column; and so many shades there are. */
const POINTS = 8, SHADES = 16;

const numbers = (size: 2 | 4, ...values: number[]): Buffer => { const out = Buffer.alloc(size * values.length); for (const [i, value] of values.entries()) out.writeUIntBE(value, i * size, size); return out; };
function chunk(name: string, ...data: Uint8Array[]): Buffer {
  const body = Buffer.concat([Buffer.from(name), ...data]);
  return Buffer.concat([numbers(4, body.length - 4), body, numbers(4, crc32(body))]);
}

/** How much is seen of the ring in a pixel, once it has turned so far. */
function shade(column: number, row: number, turned: number): number {
  let sum = 0;
  for (let i = 0; i < POINTS ** 2; i += 1) {
    const x = column + (i % POINTS + .5) / POINTS - SIZE / 2, y = row + (Math.floor(i / POINTS) + .5) / POINTS - SIZE / 2;
    if (Math.abs(Math.hypot(x, y) - RADIUS) > HALF) continue;
    const from = Math.abs(Math.atan2(x, -y) - turned) % (2 * Math.PI);
    sum += Math.min(from, 2 * Math.PI - from) <= Math.PI / 4 ? 1 : FAINT;
  }
  return Math.round(sum / POINTS ** 2 * (SHADES - 1));
}

/** One step: of each row the byte that says that it stands there as it is, and then two pixels in each. */
const drawn = (step: number): Buffer => deflateSync(Buffer.concat(Array.from({ length: SIZE }, (_, row) => {
  const of = (column: number): number => shade(column, row, 2 * Math.PI * step / STEPS);
  return Buffer.from([0, ...Array.from({ length: SIZE / 2 }, (_, i) => of(2 * i) * 16 + of(2 * i + 1))]);
})), { level: 9 });

let steps: Buffer[] | undefined;
/** The picture, an animated PNG, whose shades are all of this colour (`#rrggbb`). */
export function ringOf(colour: string): Buffer {
  steps ??= Array.from({ length: STEPS }, (_, step) => step).flatMap((step) => [
    chunk("fcTL", numbers(4, Math.max(0, 2 * step - 1), SIZE, SIZE, 0, 0), numbers(2, TURN_S * 10_000 / STEPS, 10_000), Buffer.from([0, 0])),
    step === 0 ? chunk("IDAT", drawn(step)) : chunk("fdAT", numbers(4, 2 * step), drawn(step)),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", numbers(4, SIZE, SIZE), Buffer.from([4, 3, 0, 0, 0])),
    chunk("PLTE", Buffer.from(colour.slice(1).repeat(SHADES), "hex")), chunk("tRNS", Buffer.from(Array.from({ length: SHADES }, (_, i) => i * 255 / (SHADES - 1)))),
    chunk("acTL", numbers(4, STEPS, 0)), ...steps, chunk("IEND"),
  ]);
}

/** Every theme that says what colour has an agent at work gets the ring in it. It stands after Tailwind, which puts the styles together. */
export const turning: Plugin = {
  name: "next-turning-ring", enforce: "pre",
  transform: { filter: { id: /\.css(?:$|\?)/, code: /--working:\s*#/ }, handler: (code) => ({ code: code.replace(/--working:\s*(#[0-9a-f]{6})(?=\s*[;}])/g, (own, colour: string) => `${own}; --ring: url("data:image/png;base64,${ringOf(colour).toString("base64")}")`), map: null }) },
};
