import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { openPage, type Page } from "./page.fixture.ts";
import { onPageUse, watchPageInUse } from "./presence.ts";

const MINUTE = 60_000;

describe("whether a page is in use", () => {
  let page: Page;
  let told: boolean[];
  let stop: () => void;
  let focused: boolean;

  beforeEach(() => {
    page = openPage();
    jest.useFakeTimers();
    told = [];
    focused = true;
    document.hasFocus = () => focused;
    stop = watchPageInUse((active) => { told.push(active); });
  });

  afterEach(async () => {
    stop();
    jest.useRealTimers();
    await page.close();
  });

  const event = (type: string, at: { screenX?: number; screenY?: number } = {}): void => {
    document.body.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), at));
  };

  it("takes a page somebody only left open in front for not in use", () => {
    window.dispatchEvent(new window.Event("focus"));
    jest.advanceTimersByTime(10 * MINUTE);
    expect(told).toEqual([false]);
  });

  it.each(["keydown", "pointerdown", "wheel"])("is in use for two minutes after a %s", (type) => {
    event(type);
    expect(told).toEqual([false, true]);
    jest.advanceTimersByTime(2 * MINUTE - 1);
    expect(told).toEqual([false, true]);
    jest.advanceTimersByTime(1);
    expect(told).toEqual([false, true, false]);
  });

  it("goes on being in use while somebody goes on, and says so once", () => {
    for (let minute = 0; minute < 10; minute += 1) { event("keydown"); jest.advanceTimersByTime(MINUTE); }
    expect(told).toEqual([false, true]);
    jest.advanceTimersByTime(MINUTE);
    expect(told).toEqual([false, true, false]);
    event("keydown");
    expect(told).toEqual([false, true, false, true]);
  });

  it("does not take a pointer that lies still for somebody", () => {
    event("pointermove", { screenX: 10, screenY: 10 });
    event("pointermove", { screenX: 10, screenY: 10 });
    expect(told).toEqual([false]);
    event("pointermove", { screenX: 11, screenY: 10 });
    expect(told).toEqual([false, true]);
    jest.advanceTimersByTime(MINUTE);
    event("pointermove", { screenX: 11, screenY: 10 });
    jest.advanceTimersByTime(MINUTE);
    expect(told).toEqual([false, true, false]);
  });

  it("hears a key the terminal keeps to itself", () => {
    document.body.addEventListener("keydown", (key) => { key.stopImmediatePropagation(); }, { once: true });
    event("keydown");
    expect(told).toEqual([false, true]);
  });

  it("is over at once when the window loses focus, and not again by the focus alone after two minutes", () => {
    event("keydown");
    focused = false;
    window.dispatchEvent(new window.Event("blur"));
    expect(told).toEqual([false, true, false]);
    jest.advanceTimersByTime(3 * MINUTE);
    focused = true;
    window.dispatchEvent(new window.Event("focus"));
    expect(told).toEqual([false, true, false]);
    event("keydown");
    expect(told).toEqual([false, true, false, true]);
  });

  it("tells of each key or pointer in a page in front, after the page was said to be in use by it", () => {
    const heard: string[] = [];
    const stops = [onPageUse(() => { heard.push(told.at(-1) ? "in use" : "not in use"); })];
    event("keydown");
    event("pointermove", { screenX: 10, screenY: 10 });
    expect(heard).toEqual(["in use"]);
    event("pointermove", { screenX: 11, screenY: 10 });
    expect(heard).toHaveLength(2);
    focused = false;
    event("pointermove", { screenX: 12, screenY: 10 });
    expect(heard).toHaveLength(2);
    focused = true;
    stops.pop()!();
    event("keydown");
    expect(heard).toHaveLength(2);
  });

  it("tells each connection, one that opens later too, and hears nothing once all are closed", () => {
    event("keydown");
    const later: boolean[] = [];
    const stopLater = watchPageInUse((active) => { later.push(active); });
    expect(later).toEqual([true]);
    stopLater();
    stop();
    jest.advanceTimersByTime(3 * MINUTE);
    event("keydown");
    expect([told, later]).toEqual([[false, true], [true]]);
  });
});
