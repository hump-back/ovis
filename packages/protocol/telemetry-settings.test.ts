import { describe, expect, test } from "bun:test";
import { SETTINGS_LIST } from "./telemetry-notice.ts";
import {
  countedSetting, KEPT_DAYS, openedDays, settingsOfList, TELEMETRY_SETTING_NAMES, telemetrySettingsReading, telemetrySettingsSide, TRIED_DAYS, type TelemetrySettingsReading, type TelemetrySettingsSide,
} from "./telemetry-settings.ts";

const reading: TelemetrySettingsReading = { list: 1, device: "0123456789abcdef0123456789abcdef", kind: "phone", opened: true, changed: { theme: "light", wrapCode: null }, generation: 2 };
const side: TelemetrySettingsSide = { list: 1, opened: "3_to_6", states: { theme: "new", wrapCode: "gave_up" }, values: { theme: "light" }, before: ["wrapCode"] };

describe("the settings that are counted", () => {
  test("each belongs to a list this build knows, with words that are short and fixed", () => {
    for (const name of TELEMETRY_SETTING_NAMES) {
      const { since, words = [] } = countedSetting(name);
      expect(since).toBeGreaterThanOrEqual(1);
      expect(new Set(words).size).toBe(words.length);
      for (const word of words) expect(word).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/);
    }
    expect(settingsOfList(0)).toEqual([]);
    expect(settingsOfList(1)).toContain("theme");
    expect(settingsOfList(1)).not.toContain("collie");
    expect(settingsOfList(SETTINGS_LIST).length).toBeGreaterThan(100);
  });

  test("the days an app was opened are told as three ranges, cut where the states are", () => {
    expect([0, TRIED_DAYS - 1, TRIED_DAYS, KEPT_DAYS - 1, KEPT_DAYS].map(openedDays)).toEqual(["under_3", "under_3", "3_to_6", "3_to_6", "7_or_more"]);
  });
});

describe("a browser's reading", () => {
  test("keeps the names and words of the list only", () => {
    expect(telemetrySettingsReading(reading)).toEqual(reading);
    expect(telemetrySettingsReading({ ...reading, changed: { theme: "my theme", quickReplies: "hello", palette: "codex", __proto__x: "1" } })?.changed).toEqual({ quickReplies: null, theme: null });
  });

  test("is refused as a whole when a field is missing, unknown or not its kind", () => {
    const { generation: _generation, ...short } = reading;
    for (const value of [
      null, [], "reading", short, { ...reading, more: 1 }, { ...reading, list: 0 }, { ...reading, list: 1.5 }, { ...reading, device: "phone of Kim" }, { ...reading, kind: "tablet" },
      { ...reading, opened: 1 }, { ...reading, changed: null }, { ...reading, changed: ["theme"] }, { ...reading, generation: "2" },
    ]) expect(telemetrySettingsReading(value)).toBeNull();
  });
});

describe("a kind of device as the receiver keeps it", () => {
  test("drops what it does not know and keeps the rest", () => {
    expect(telemetrySettingsSide(side)).toEqual(side);
    expect(telemetrySettingsSide({ ...side, states: { ...side.states, later: "kept", diffStyle: "adored" }, values: { theme: "typed", wrapCode: "on", later: "x" }, before: ["wrapCode", "later", 7] })).toEqual({ ...side, values: {} });
  });

  test("is refused when its shape is another", () => {
    const { before: _before, ...short } = side;
    for (const value of [null, [], short, { ...side, more: 1 }, { ...side, opened: 4 }, { ...side, states: [] }, { ...side, values: null }, { ...side, before: {} }]) expect(telemetrySettingsSide(value)).toBeNull();
  });
});
