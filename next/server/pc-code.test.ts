import { randomBytes } from "node:crypto";
import { describe, expect, it, spyOn } from "bun:test";
import { MOST_ADDRESSES, type PcCode, readPcCode, writePcCode } from "./pc-code.ts";

const secret = (): string => randomBytes(32).toString("base64url"), longest = `tc${"a".repeat(1_022)}`;
const addresses = (many: number): string[] => Array.from({ length: many }, (_, i) => longest.slice(0, -1) + String(i % 10) + (i > 9 ? String(i) : ""));
const code: PcCode = { secret: secret(), addresses: ["tcomFrWCBx_-9"], name: "desk", server: "0123456789abcdef".repeat(2) };

describe("the code of another PC", () => {
  it("is read as it was written, also the longest that a PC can show", () => {
    const most = { ...code, addresses: addresses(MOST_ADDRESSES), name: "책".repeat(255) };
    expect(readPcCode(` ${writePcCode(code)}\n`)).toEqual(code);
    expect(readPcCode(writePcCode(most))).toEqual(most);
    expect(readPcCode(writePcCode({ ...code, name: "", server: "" }))).not.toBeNull();
  });

  const hostile: Record<string, Partial<PcCode>> = {
    "no address": { addresses: [] },
    "one address too many": { addresses: addresses(MOST_ADDRESSES).map((one) => one.slice(0, 20) + one.at(-1)!).concat("tcx") },
    "an address twice": { addresses: ["tcx", "tcy", "tcx"] },
    "an address that is too long": { addresses: [`${longest}a`] },
    "an address of another form": { addresses: ["https://example.com"] },
    "an address with more behind it": { addresses: ["tcx\n"] },
    "a secret that is too short": { secret: secret().slice(1) },
    "a secret that is too long": { secret: `${secret()}A` },
    "a secret of other letters": { secret: `${secret().slice(0, 42)}=` },
    "a name that is too long": { name: "a".repeat(256) },
    "a name of more than one line": { name: "desk\nattic" },
    "a server that none is": { server: "desk" },
  };
  for (const [what, part] of Object.entries(hostile)) it(`is none with ${what}`, () => { expect(readPcCode(writePcCode({ ...code, ...part }))).toBeNull(); });

  it("is not even decoded where it is longer than one can be", () => {
    // which would be one, by all that it says
    const padded = `ovis-pc:${Buffer.from(JSON.stringify(code) + " ".repeat(5_000_000)).toString("base64url")}`;
    using decodes = spyOn(Buffer, "from");
    expect(readPcCode(padded)).toBeNull();
    expect(decodes).not.toHaveBeenCalled();
  });
});
