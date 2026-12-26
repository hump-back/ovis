import { expect, it } from "bun:test";
import { formatBytes, formatCountdown, pcApi } from "./settings-parts.tsx";

it("formats byte counts, countdowns, and local/remote API paths", () => {
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1536)).toBe("2 KB");
  expect(formatBytes(5.4 * 1024 * 1024)).toBe("5.4 MB");
  expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
  expect(formatCountdown(new Date(1000 + 125_000).toISOString(), 1000)).toBe("2:05");
  expect(formatCountdown(new Date(1000).toISOString(), 1000)).toBeNull();
  expect(pcApi({ id: null, address: "" }, "workspace/github/status")).toBe("/api/workspace/github/status");
  expect(pcApi({ id: "mini", address: "/pc/mini" }, "workspace/github/status")).toBe("/api/machines/mini/workspace/github/status");
});
