import * as z from "zod/mini";

/** What the code begins with; the page of 0.5 knows it by the same word (`PC_CODE` in `packages/protocol/machines.ts`). */
const BEGINS = "ovis-pc:";
/** A PC has one address for each relay that it stands on, about 250 letters each. Every one is tried at each attempt, and so are no more. */
export const MOST_ADDRESSES = 8;
/** So long is no code of a PC: eight of the longest addresses, the longest name, and the rest. */
const MOST_LETTERS = 16_384;
/** What a PC shows for another one, which may be anybody's: nothing is done with one that a PC does not write. `secret` lets one PC in, once, while the six digits that were made with it stand; `addresses` are where the PC is to be found, `server` which one it is. */
const PcCode = z.object({
  secret: z.string().check(z.regex(/^[\w-]{42}[AEIMQUYcgkosw048]$/)),
  addresses: z.array(z.string().check(z.regex(/^tc[\w-]{1,1022}$/))).check(z.minLength(1), z.maxLength(MOST_ADDRESSES), z.refine((all) => new Set(all).size === all.length)),
  name: z.string().check(z.regex(/^\P{Cc}{0,255}$/u)),
  server: z.string().check(z.regex(/^([0-9a-f]{32})?$/)),
});
export type PcCode = z.infer<typeof PcCode>;

export const writePcCode = (code: PcCode): string => BEGINS + Buffer.from(JSON.stringify(code)).toString("base64url");

/** Null for what is no such code, or a part of one. */
export function readPcCode(text: string): PcCode | null {
  if (text.length > MOST_LETTERS) return null;
  try { return PcCode.parse(JSON.parse(Buffer.from(text.trim().slice(BEGINS.length), "base64url").toString())); } catch { return null; }
}
