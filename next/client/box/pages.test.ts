import { expect, test } from "bun:test";
import { isLocalPage, pageTyped, reached } from "./pages.ts";

const at = (origin: string) => { const { protocol, hostname } = new URL(origin); return { protocol, hostname, origin }; };

test("a page of the PC is reached under the name this device knows the PC by, and Ovis never shows itself", () => {
  expect(reached("http://localhost:5173/a?b#c", at("http://home:7317"))).toEqual({ url: "http://home:5173/a?b#c", framed: true });
  expect(reached("http://127.0.0.1:5173/", at("https://home.example:17421"))).toEqual({ url: "http://home.example:5173/", framed: false });
  expect(reached("http://localhost:7317/next/", at("http://localhost:7317"))).toBeNull();
  for (const other of ["https://example.com/", "http://localhost.example.com:80/", "javascript:alert(1)", "file:///etc/passwd", "http://user@evil:1/"]) {
    expect(isLocalPage(other)).toBe(false);
    expect(reached(other, at("http://home:7317"))).toBeNull();
  }
});

test("a port is enough to name a page", () => {
  expect(["5173", ":5173/app", "localhost:5173", "http://127.0.0.1:80/x"].map(pageTyped)).toEqual(["http://localhost:5173/", "http://localhost:5173/app", "http://localhost:5173/", "http://127.0.0.1/x"]);
  expect(["", "hello", "example.com:80", "99999"].map(pageTyped)).toEqual([null, null, null, null]);
});
