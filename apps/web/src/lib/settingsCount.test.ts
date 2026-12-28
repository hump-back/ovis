import { describe, expect, test } from "bun:test";
import { SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import type { TelemetrySettingsReading } from "../../../../packages/protocol/telemetry-settings.ts";
import type { TelemetryStatus } from "../../../../packages/protocol/telemetry.ts";
import { createSettingsCount, OPENED_MS, SETTLED_MS } from "./settingsCount.ts";

const allowed: TelemetryStatus = {
  enabled: true, blocked_by_env: false, notice_seen: true, counts_generation: 3, settings_list: SETTINGS_LIST, next: null,
  active: {
    event: "active", day: "2026-10-07", install_id: "0b5f3c2e-8a51-4c47-9d0e-3f6a2b1c9e84", version: "0.6.0", os: "linux", arch: "x64", install_method: "source",
    runtime: "herdr", harnesses: [], usage: { surfaces: [], ingress: [], prompt_answers: 0, alerts_delivered: 0, alerts_opened: 0 },
  },
};
type Changed = TelemetrySettingsReading["changed"];

/** one tab, its clock and its timers, and what it told its server */
function tab(options: { reloaded?: boolean; openedDay?: string; status?: TelemetryStatus | null; fail?: () => unknown; answer?: () => Promise<void> } = {}) {
  let now = Date.parse("2026-10-07T12:00:00Z");
  let timers: { at: number; fn: () => void }[] = [];
  let changed: Changed = {};
  let visible = true;
  let openedDay = options.openedDay ?? null;
  let device: string | null = null;
  const sent: TelemetrySettingsReading[] = [];
  const answers: Promise<unknown>[] = [];
  const count = createSettingsCount({
    on: true,
    send: (reading) => {
      sent.push(reading);
      const error = options.fail?.();
      const answer = options.answer?.() ?? (error === undefined ? Promise.resolve() : Promise.reject(error as Error));
      answers.push(answer);
      return answer;
    },
    device: () => device ??= "a".repeat(32),
    forget: () => { device = null; openedDay = null; },
    kind: () => "phone",
    visible: () => visible,
    openedDay: { read: () => openedDay, write: (day) => { openedDay = day; } },
    now: () => now,
    setTimer: (fn, ms) => { const timer = { at: now + ms, fn }; timers.push(timer); return () => { timers = timers.filter((other) => other !== timer); }; },
  });
  /** the server's answers so far, heard by the page, and what the page tells upon them */
  const answered = async (): Promise<void> => { for (let heard = -1; heard !== answers.length;) { heard = answers.length; await Promise.allSettled(answers); } };
  const next = (until: number) => timers.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
  const fire = (timer: { at: number; fn: () => void }): void => {
    timers = timers.filter((other) => other !== timer);
    now = timer.at;
    timer.fn();
  };
  /** time goes by while no answer comes */
  const advance = (ms: number): void => {
    const until = now + ms;
    for (let timer = next(until); timer; timer = next(until)) fire(timer);
    now = until;
  };
  /** time goes by, each reading answered at once */
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms;
    for (let timer = next(until); timer; timer = next(until)) { fire(timer); await answered(); }
    now = until;
  };
  if (options.status !== null) count.heard(options.status ?? allowed);
  count.start(() => changed, options.reloaded === true);
  return {
    count, sent, pass, advance, answers: () => answers,
    /** a person changes settings here */
    set(next: Changed) { count.touched(); changed = next; count.changed(); },
    /** a change made on another device or in another tab arrives */
    arrive(next: Changed) { changed = next; count.changed(); },
    show(on: boolean) { visible = on; if (on) count.opened(); else count.left(); },
    device: () => device,
    openedDay: () => openedDay,
    told: () => sent.map(({ opened, changed: values }) => [opened, values]),
  };
}

describe("when a page tells its server which settings are changed", () => {
  test("tells the values it was opened with, once, after it was looked at for a moment", async () => {
    const page = tab();
    await page.pass(OPENED_MS - 1);
    expect(page.sent).toEqual([]);
    await page.pass(1);
    expect(page.sent).toEqual([{ list: SETTINGS_LIST, device: "a".repeat(32), kind: "phone", opened: true, changed: {}, generation: 3 }]);
    page.show(false);
    page.show(true);
    await page.pass(SETTLED_MS);
    expect(page.sent).toHaveLength(1);
  });

  test("a page looked at for less than that was not opened", async () => {
    const page = tab();
    await page.pass(1_000);
    page.show(false);
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[false, {}]]);
  });

  test("a change that is taken back within a minute is never told", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    page.set({ wrapCode: null });
    await page.pass(30_000);
    page.set({});
    await page.pass(10 * SETTLED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("each change has its own minute: one made later neither hides a trial that stood nor hurries its own", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    page.set({ wrapCode: null });
    await page.pass(SETTLED_MS - 10_000);
    page.set({ wrapCode: null, chatWidth: "wide" });
    await page.pass(10_000);
    expect(page.told()).toEqual([[true, {}], [false, { wrapCode: null }]]);
    page.set({ chatWidth: "wide" });
    await page.pass(SETTLED_MS - 10_000);
    expect(page.told().slice(2)).toEqual([[false, { chatWidth: "wide", wrapCode: null }]]);
    await page.pass(10_000);
    expect(page.told().slice(3)).toEqual([[false, { chatWidth: "wide" }]]);
  });

  test("a change that stands is told as a change, and counts as opened with it only at the next opening", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    page.set({ chatWidth: "wide" });
    await page.pass(SETTLED_MS);
    expect(page.told()).toEqual([[true, {}], [false, { chatWidth: "wide" }]]);
    page.show(false);
    await page.pass(60 * 60_000);
    page.show(true);
    await page.pass(OPENED_MS);
    expect(page.told().at(-1)).toEqual([true, { chatWidth: "wide" }]);
  });

  test("opened again within the minute, it is told with the values from before the change", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    page.set({ chatWidth: "wide" });
    await page.pass(1_000);
    page.show(false);
    await page.pass(1_000);
    page.show(true);
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("what another device chose while this one was away is what the app was opened with, soon or late", async () => {
    const soon = tab();
    soon.arrive({ theme: "light" });
    await soon.pass(OPENED_MS);
    expect(soon.told()).toEqual([[true, { theme: "light" }]]);
    const late = tab();
    await late.pass(OPENED_MS + 5_000);
    late.arrive({ theme: "light" });
    expect(late.told()).toEqual([[true, {}], [true, { theme: "light" }]]);
  });

  test("a change of another device's while this one is in use waits its minute too, as does one heard in a hidden tab", async () => {
    const used = tab();
    await used.pass(OPENED_MS);
    used.count.touched();
    used.arrive({ theme: "light" });
    await used.pass(SETTLED_MS / 2);
    used.arrive({});
    await used.pass(2 * SETTLED_MS);
    expect(used.told()).toEqual([[true, {}]]);
    const hidden = tab();
    await hidden.pass(OPENED_MS);
    hidden.show(false);
    hidden.arrive({ theme: "light" });
    hidden.arrive({});
    await hidden.pass(2 * SETTLED_MS);
    expect(hidden.told()).toEqual([[true, {}]]);
  });

  test("a value that is back as it was is told again, where the server last heard another", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    page.set({ theme: "light" });
    await page.pass(SETTLED_MS);
    page.show(false);
    page.show(true);
    page.arrive({});
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}], [false, { theme: "light" }], [true, {}]]);
  });

  test("one reading waits for the answer to the last, so an old one never lands on a new one", async () => {
    const answers: (() => void)[] = [];
    const page = tab({ answer: () => new Promise<void>((resolve) => { answers.push(resolve); }) });
    page.advance(OPENED_MS);
    page.set({ wrapCode: null });
    page.advance(SETTLED_MS);
    page.set({});
    page.advance(SETTLED_MS);
    expect(page.told()).toEqual([[true, {}]]);
    page.set({ diffStyle: null });
    page.advance(SETTLED_MS);
    answers[0]!();
    await page.answers()[0];
    expect(page.told()).toEqual([[true, {}], [false, { diffStyle: null }]]);
  });

  test("a page left open over night is opened again by its first press of the day, not by the night", async () => {
    const page = tab();
    page.set({ wrapCode: null });
    await page.pass(24 * 60 * 60_000);
    const before = page.sent.length;
    page.count.touched();
    page.count.touched();
    await page.pass(OPENED_MS);
    expect(page.told().slice(before)).toEqual([[true, { wrapCode: null }]]);
  });

  test("a reload is not an opening of a day it already had", async () => {
    const page = tab({ reloaded: true, openedDay: "2026-10-07" });
    await page.pass(OPENED_MS);
    page.count.touched();
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[false, {}]]);
  });

  test("nor is a change heard from another tab while it reloads", async () => {
    const page = tab({ reloaded: true, openedDay: "2026-10-07" });
    page.arrive({ theme: "light" });
    await page.pass(OPENED_MS);
    page.arrive({ theme: "dark" });
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[false, { theme: "light" }], [false, { theme: "dark" }]]);
  });

  test("a tab keeps the day of an opening only once that was told", async () => {
    const page = tab();
    expect(page.openedDay()).toBeNull();
    await page.pass(OPENED_MS);
    expect(page.openedDay()).toBe("2026-10-07");
    const silent = tab({ status: { ...allowed, notice_seen: false } });
    await silent.pass(SETTLED_MS);
    silent.count.touched();
    expect(silent.openedDay()).toBeNull();
    const lost = tab({ fail: () => new Error("offline") });
    await lost.pass(OPENED_MS);
    expect(lost.openedDay()).toBeNull();
  });

  test("tells nothing before the server's word, while off, blocked or before the notice, and nothing to a server of another list", async () => {
    const { settings_list: _none, ...older } = allowed;
    const no: (TelemetryStatus | null)[] = [null, { ...allowed, enabled: false }, { ...allowed, blocked_by_env: true }, { ...allowed, notice_seen: false }, { ...allowed, settings_list: SETTINGS_LIST + 1 }, older];
    for (const status of no) {
      const page = tab({ status });
      page.set({ wrapCode: null });
      await page.pass(10 * SETTLED_MS);
      expect(page.sent).toEqual([]);
      expect(page.device()).toBeNull();
    }
  });

  test("tells what it holds once the notice was seen, as an app opened with it", async () => {
    const page = tab({ status: { ...allowed, notice_seen: false } });
    await page.pass(SETTLED_MS);
    page.count.heard(allowed);
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("turned off, the device's key goes, and nothing is told until the counts are on again", async () => {
    const page = tab();
    await page.pass(OPENED_MS);
    expect(page.device()).not.toBeNull();
    page.count.heard({ ...allowed, enabled: false, counts_generation: 4 });
    expect(page.device()).toBeNull();
    expect(page.openedDay()).toBeNull();
    page.set({ wrapCode: null });
    await page.pass(10 * SETTLED_MS);
    // a late answer from before the off turns nothing on
    page.count.heard(allowed);
    await page.pass(10 * SETTLED_MS);
    expect(page.sent).toHaveLength(1);
    page.count.heard({ ...allowed, counts_generation: 5 });
    await page.pass(OPENED_MS);
    expect(page.sent.slice(1)).toEqual([expect.objectContaining({ generation: 5, opened: true, changed: { wrapCode: null } })]);
  });

  test("an opening answered only after an off and on is not kept as one of the new count", async () => {
    let arrives = (): void => {};
    const page = tab({ answer: () => new Promise((resolve) => { arrives = resolve; }) });
    page.advance(OPENED_MS);
    page.count.heard({ ...allowed, enabled: false, counts_generation: 4 });
    page.count.heard({ ...allowed, counts_generation: 5 });
    arrives();
    await Promise.allSettled(page.answers());
    expect(page.openedDay()).toBeNull();
  });

  test("a lost reading is not repeated: the next one holds the values as they are by then", async () => {
    let offline = true;
    const page = tab({ fail: () => offline ? new Error("offline") : undefined });
    page.arrive({ theme: "light" });
    await page.pass(OPENED_MS);
    // reset in another tab, before the retry
    page.arrive({});
    offline = false;
    await page.pass(SETTLED_MS);
    expect(page.told()[0]).toEqual([true, { theme: "light" }]);
    expect(page.told().slice(1).every(([, values]) => Object.keys(values as Changed).length === 0)).toBe(true);
    expect(page.sent.length).toBeGreaterThan(1);
  });

  test("tells nothing while the server's events are lost, and then what they brought", async () => {
    const page = tab();
    page.arrive({ theme: "light" });
    page.count.reached(false);
    await page.pass(10 * SETTLED_MS);
    expect(page.sent).toEqual([]);
    page.count.reached(true);
    page.arrive({});
    await page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}]]);
    // looked away before they came back: that was no opening
    const left = tab();
    left.count.reached(false);
    await left.pass(OPENED_MS);
    left.show(false);
    left.count.reached(true);
    await left.pass(OPENED_MS);
    expect(left.told()).toEqual([[false, {}]]);
  });

  test("an opening lost as its day ends is not one of the next day", async () => {
    let offline = true;
    const page = tab({ fail: () => offline ? new Error("offline") : undefined });
    await page.pass(12 * 60 * 60_000 - 30_000);
    page.show(false);
    page.show(true);
    page.set({ wrapCode: null });
    await page.pass(OPENED_MS);
    const before = page.sent.length;
    offline = false;
    await page.pass(2 * SETTLED_MS);
    expect(page.told().slice(before)).toEqual([[false, { wrapCode: null }]]);
  });

  test("a reading that was lost is told again a few times, and one refused is not", async () => {
    const lost = tab({ fail: () => new Error("offline") });
    await lost.pass(OPENED_MS);
    for (let turn = 0; turn < 10; turn++) await lost.pass(SETTLED_MS);
    expect(lost.sent).toHaveLength(4);
    expect(lost.sent.every(({ opened }) => opened)).toBe(true);
    const refused = tab({ fail: () => Object.assign(new Error("watch only"), { status: 403 }) });
    await refused.pass(OPENED_MS);
    for (let turn = 0; turn < 10; turn++) await refused.pass(SETTLED_MS);
    refused.set({ wrapCode: null });
    await refused.pass(SETTLED_MS);
    expect(refused.sent).toHaveLength(1);
  });
});
