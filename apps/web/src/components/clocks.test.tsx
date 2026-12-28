import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { act, type ReactNode } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { JoinWait } from "./JoinWait.tsx";

const START = Date.parse("2026-12-22T12:00:00.000Z");
let page: Page;

beforeEach(() => {
  page = openPage();
  jest.useFakeTimers({ now: START });
});
afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

const show = (node: ReactNode) => page.render(<SettingsProvider>{node}</SettingsProvider>);
const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const turn = (state: "hidden" | "visible") => act(async () => {
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: state });
  page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
});
const words = () => page.container.textContent ?? "";

it("JoinWait counts the seconds down to nothing, and starts over with a new time", async () => {
  await show(<JoinWait pc="desk" retryAt={START + 3_000} />);
  expect(words()).toContain("again in 3 s");
  await pass(1_000);
  expect(words()).toContain("again in 2 s");
  await pass(5_000);
  expect(words()).toContain("again in 0 s");
  // half a second into a turn: the new count is read at once, not at the next turn
  await pass(500);
  await show(<JoinWait pc="desk" retryAt={START + 6_500 + 10_000} />);
  expect(words()).toContain("again in 10 s");
  await pass(1_000);
  expect(words()).toContain("again in 9 s");
});

it("a countdown rests while the page is hidden and is right as soon as it shows again", async () => {
  await show(<JoinWait pc="desk" retryAt={START + 60_000} />);
  await turn("hidden");
  await pass(20_000);
  expect(words()).toContain("again in 60 s");
  await turn("visible");
  expect(words()).toContain("again in 40 s");
});
