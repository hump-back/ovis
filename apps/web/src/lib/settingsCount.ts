/**
 * When the settings that differ from their defaults (lib/settingsCounting.ts) are told to this page's own server, which
 * counts the days (packages/protocol/telemetry-settings.ts). As with the button counts (lib/usageCounters.ts), nothing is
 * told before the server's word: counts on, not blocked, its current notice shown, and the same list of settings.
 *
 * A day counts for a value only when the app was opened with it: loaded, looked at again, or first touched on a new day in
 * a page left open, and still in view OPENED_MS later. A page that reloads was not opened by that. A change is told once
 * it has stood for SETTLED_MS, so one taken back within a minute never was; an app opened again meanwhile is told with the
 * values from before it. A change heard before anything was pressed since the app was opened was made on another device or
 * in another tab: this one was opened with it. One telling waits for the answer to the last, so none overtakes a newer one,
 * and one that was lost is not repeated: the values are read anew. While the page has lost its server's events it tells
 * nothing: a shared setting may have been changed elsewhere meanwhile.
 */
import { useEffect } from "react";
import { COUNTS_ON, SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import { isCountedSetting, type TelemetryDeviceKind, type TelemetrySettingsReading } from "../../../../packages/protocol/telemetry-settings.ts";
import type { TelemetryStatus } from "../../../../packages/protocol/telemetry.ts";
import { changeTelemetry, onTelemetryStatus } from "./api.ts";
import { MOBILE_TERMINAL_QUERY, storedSettings } from "./settings.ts";
import { changedSettings } from "./settingsCounting.ts";
import { useSettingsStore } from "./settingsSelectors.ts";
import { currentSurface } from "./telemetrySurface.ts";
import { countingAllowed, tally } from "./usageCounters.ts";

export const OPENED_MS = 3_000;
export const SETTLED_MS = 60_000;
const RETRY_MS = 60_000;
const MAX_RETRIES = 3;

type Changed = TelemetrySettingsReading["changed"];

export interface SettingsCountOptions {
  /** whether this build counts at all (COUNTS_ON) */
  on: boolean;
  send: (reading: TelemetrySettingsReading) => Promise<unknown>;
  /** this browser's random key for the count, made when first asked for; null where nothing can be stored */
  device: () => string | null;
  /** the counts were turned off: nothing of them stays in this browser */
  forget: () => void;
  kind: () => TelemetryDeviceKind;
  visible: () => boolean;
  /** the UTC day an opening of this tab was last told, kept over a reload */
  openedDay: { read: () => string | null; write: (day: string) => void };
  now: () => number;
  setTimer: (fn: () => void, ms: number) => () => void;
}

export function createSettingsCount(options: SettingsCountOptions) {
  let status: TelemetryStatus | null = null;
  /** the server refused a reading (a device that can only watch): this page tells no more */
  let refused = false;
  /** what differs from the defaults now; null until the page knows the settings all browsers share */
  let read: ((core: boolean) => Changed) | null = null;
  /** what is told: each setting as it last stood for SETTLED_MS */
  let settled: Changed = {};
  /** the values as last heard, and since when those stand that are not in `settled` yet */
  let last: Changed = {};
  const since = new Map<string, number>();
  /** an opening not told yet */
  let opening = false;
  let told = "";
  let toldOpened = "";
  let retries = 0;
  /** whether what other devices change reaches this page now */
  let inTouch = true;
  /** something was pressed here since the app was opened */
  let pressed = false;
  /** a reading is on its way, and whether there is more to tell once it is answered */
  let sending = false;
  let waiting = false;
  /** the UTC day this tab was last opened on, and whether that was in this page: not before its reload */
  let openDay: string | null = null;
  let openedHere = false;
  let cancelTell: (() => void) | null = null;
  let cancelSettle: (() => void) | null = null;

  const today = (): string => new Date(options.now()).toISOString().slice(0, 10);
  const allowed = (): boolean => options.on && !refused && countingAllowed(status) && status?.settings_list === SETTINGS_LIST;
  const values = (): Changed => read?.(status?.active.runtime === "herdr-core") ?? {};
  const names = (a: Changed, b: Changed) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(isCountedSetting).sort();
  /** takes every value but one that changed less than SETTLED_MS ago, which stays as it was before */
  const settle = (): void => {
    const now = values();
    const next: Changed = {};
    for (const name of names(settled, now)) {
      const changedAt = since.get(name);
      const waits = changedAt !== undefined && options.now() - changedAt < SETTLED_MS;
      if (!waits) since.delete(name);
      const value = (waits ? settled : now)[name];
      if (value !== undefined) next[name] = value;
    }
    settled = next;
    last = now;
  };
  /** tells again as the next waiting change has stood long enough */
  const settleIn = (): void => {
    cancelSettle?.();
    cancelSettle = null;
    const due = Math.min(...[...since.values()].map((at) => at + SETTLED_MS).filter((at) => at > options.now()));
    if (Number.isFinite(due)) cancelSettle = options.setTimer(() => { cancelSettle = null; tell(); settleIn(); }, due - options.now());
  };
  const tellIn = (ms: number): void => {
    cancelTell?.();
    cancelTell = options.setTimer(() => { cancelTell = null; tell(); }, ms);
  };

  function tell(): void {
    if (read === null || !allowed() || !inTouch) return;
    if (sending) { waiting = true; return; }
    settle();
    const generation = status?.counts_generation ?? 0;
    const key = `${today()} ${generation} ${JSON.stringify(settled)}`;
    // one still not told as its day ends is not an opening of the next day
    const opened = opening && openDay === today();
    opening = false;
    if (told === key && (!opened || toldOpened === key)) return;
    const device = options.device();
    if (device === null) return;
    told = key;
    if (opened) toldOpened = key;
    const day = today();
    sending = true;
    const answered = (): void => {
      sending = false;
      if (!waiting) return;
      waiting = false;
      tell();
    };
    options.send({ list: SETTINGS_LIST, device, kind: options.kind(), opened, changed: settled, generation }).then(() => {
      retries = 0;
      // one answered after an off, or an off and on, is no opening of the count that runs now
      if (opened && allowed() && generation === (status?.counts_generation ?? 0)) options.openedDay.write(day);
      answered();
    }, (error: unknown) => {
      if ((error as { status?: unknown } | null)?.status === 403) { refused = true; answered(); return; }
      if (told === key) told = "";
      if (toldOpened === key) toldOpened = "";
      opening ||= opened && options.visible();
      if (retries < MAX_RETRIES) { retries += 1; tellIn(RETRY_MS); }
      answered();
    });
  }

  const opened = (): void => {
    if (!options.visible()) return;
    opening = true;
    pressed = false;
    openDay = today();
    openedHere = true;
    tellIn(OPENED_MS);
  };

  return {
    opened,
    /** a press or a key in the page: the day's first is an opening, where the page stood open since an earlier day */
    touched(): void {
      if (read !== null && openDay !== today()) opened();
      pressed = true;
    },
    /** out of view: what was open for less than OPENED_MS was not opened */
    left(): void { opening = false; },
    /** the server's events were lost, or are back: what they missed comes right after, and then there may be more to tell */
    reached(now: boolean): void {
      if (now === inTouch) return;
      inTouch = now;
      if (now) tellIn(OPENED_MS);
    },
    /** a setting of this tab may have changed */
    changed(): void {
      if (read === null) return;
      const now = values();
      let elsewhere = false;
      for (const name of names(last, now)) {
        if (last[name] === now[name]) continue;
        if (!pressed && options.visible() && !since.has(name)) elsewhere = true;
        else if (now[name] === settled[name]) since.delete(name);
        else since.set(name, options.now());
      }
      last = now;
      settleIn();
      if (!elsewhere) return;
      opening ||= openedHere && openDay === today();
      if (cancelTell === null) tell();
    },
    heard(next: TelemetryStatus | null): void {
      // a late answer from before an off says nothing about now
      if (next?.counts_generation !== undefined && status?.counts_generation !== undefined && next.counts_generation < status.counts_generation) return;
      const first = status === null;
      const before = allowed() ? status?.counts_generation : null;
      status = next;
      if (next?.enabled === false) options.forget();
      if (!allowed() || before === next?.counts_generation) return;
      // counting began, or began anew after an off, in an app that is open; heard for the first time, it only lets go what waits
      if (first) tellIn(OPENED_MS);
      else opened();
    },
    /** `source` reads the settings from here on; what it returns stops it */
    start(source: (core: boolean) => Changed, reloaded: boolean): () => void {
      read = source;
      openDay = options.openedDay.read();
      since.clear();
      settle();
      if (reloaded) tellIn(OPENED_MS);
      else opened();
      return () => {
        read = null;
        cancelTell?.();
        cancelSettle?.();
        cancelTell = cancelSettle = null;
      };
    },
  };
}

const DEVICE_STORAGE_KEY = "ovis:count-device";
const OPENED_STORAGE_KEY = "ovis:count-opened";

function readDevice(): string | null {
  try {
    const kept = window.localStorage.getItem(DEVICE_STORAGE_KEY);
    if (kept !== null && /^[0-9a-f]{32}$/.test(kept)) return kept;
    const made = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    window.localStorage.setItem(DEVICE_STORAGE_KEY, made);
    return made;
  } catch {
    return null;
  }
}

function deviceKind(): TelemetryDeviceKind {
  switch (currentSurface()) {
    case "ios-app": case "android-app": case "mobile-pwa": case "mobile-browser": return "phone";
    case "mac-app": case "pwa": case "browser": return "computer";
  }
}

const settingsCount = createSettingsCount({
  on: COUNTS_ON,
  send: (settings_reading) => changeTelemetry({ settings_reading }),
  device: readDevice,
  forget: () => {
    try { window.localStorage.removeItem(DEVICE_STORAGE_KEY); window.sessionStorage.removeItem(OPENED_STORAGE_KEY); } catch { /* storage denied: there is nothing */ }
  },
  kind: deviceKind,
  visible: () => document.visibilityState === "visible",
  openedDay: {
    read: () => { try { return window.sessionStorage.getItem(OPENED_STORAGE_KEY); } catch { return null; } },
    write: (day) => { try { window.sessionStorage.setItem(OPENED_STORAGE_KEY, day); } catch { /* storage denied: nothing is told either */ } },
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
});

// heard from the start: the app asks once as it opens, maybe before the shared settings are known
if (typeof document !== "undefined") onTelemetryStatus((status) => tally(() => settingsCount.heard(status)));

const HERDR_SIGNS_KEY = "ovis:herdr-signs";
/** The signs of the Herdr app or of earlier Ovis, which only the new screens have and keep beside `statusIndicators`: they hold as long as that is what it was then (next/client/settings.ts). */
function signsBeside(indicators: string): "herdr" | "earlier" | undefined {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(HERDR_SIGNS_KEY) ?? "null");
    return kept === indicators ? "herdr" : kept === `earlier:${indicators}` ? "earlier" : undefined;
  } catch { return undefined; }
}
const matches = (query: string): boolean => window.matchMedia?.(query).matches === true;

/** Tells which settings are changed while the app is open, once `known`: the settings all browsers share are in; `cut` while what others change does not arrive. */
export function useSettingsCount(known: boolean, cut: boolean): void {
  const store = useSettingsStore();
  useEffect(() => tally(() => settingsCount.reached(!cut)), [cut]);
  useEffect(() => {
    if (!known) return undefined;
    const reloaded = (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
    let stop: (() => void) | undefined;
    tally(() => {
      stop = settingsCount.start((core) => {
        const touch = matches("(pointer: coarse)");
        // a computer's window is narrow for a while; its settings are not chosen for that
        const small = deviceKind() === "phone" && matches(MOBILE_TERMINAL_QUERY);
        const settings = storedSettings(store.own());
        return changedSettings(settings, { touch, narrow: touch || small, smallTerminal: small, core, ownSigns: signsBeside(settings.statusIndicators) });
      }, reloaded);
    });
    const unwatch = store.watch(() => tally(() => settingsCount.changed()));
    // the new screens change this one in a key of its own, which the settings here do not follow
    const onStorage = ({ key }: StorageEvent): void => { if (key === null || key === HERDR_SIGNS_KEY) tally(() => settingsCount.changed()); };
    const onVisibility = (): void => tally(() => { if (document.visibilityState === "visible") settingsCount.opened(); else settingsCount.left(); });
    const onTouch = (): void => tally(() => settingsCount.touched());
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onTouch, { capture: true, passive: true });
    window.addEventListener("keydown", onTouch, { capture: true, passive: true });
    return () => {
      stop?.();
      unwatch();
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onTouch, { capture: true });
      window.removeEventListener("keydown", onTouch, { capture: true });
    };
  }, [store, known]);
}
