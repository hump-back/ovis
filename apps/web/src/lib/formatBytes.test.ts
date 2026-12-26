import { describe, expect, it } from "bun:test";

import { formatBytes } from "./formatBytes.ts";

const MB = 1024 * 1024;

describe("formatBytes", () => {
  it("names a size in the largest unit that fits, down to bytes and an empty file", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(179)).toBe("179 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(256 * 1024)).toBe("256 KB");
    expect(formatBytes(MB)).toBe("1 MB");
    expect(formatBytes(130 * MB)).toBe("130 MB");
  });

  it("rounds megabytes to tenths below 10 MB and whole megabytes from 10 MB", () => {
    // Compare both sides of every rounding threshold, including the exact 1.25 MiB tie.
    for (let tenths = 10; tenths < 100; tenths++) {
      const next = Math.ceil((2 * tenths + 1) * MB / 20);
      expect(formatBytes(next - 1)).toBe(`${tenths / 10} MB`);
      expect(formatBytes(next)).toBe(`${(tenths + 1) / 10} MB`);
    }
    expect(formatBytes(10 * MB)).toBe("10 MB");
    expect(formatBytes(10.5 * MB)).toBe("11 MB");
    expect(formatBytes(MB - 1)).toBe("1024 KB");
  });
});
