import { expect, it } from "bun:test";
import { keptAs, LISTED, riskOf } from "../../../../next/client/shortcut-rules.ts";
import { exactChordRisk, isReservedShortcutKey, parseExactChord } from "./shortcutBindings.ts";
import { MENU_SHORTCUT_KEYS, recordShortcut, SHORTCUT_KEYS } from "./shortcutRecorder.ts";

const PLACES: Readonly<Record<string, string>> = { "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", ";": "Semicolon", "'": "Quote", "\\": "Backslash", ",": "Comma", ".": "Period", "/": "Slash", "`": "Backquote", "§": "IntlBackslash" };
const placeOf = (key: string): string => PLACES[key] ?? (/^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key);

// the new screens keep a key under the same name, and this client drops one that it does not allow
it.each([true, false])("the new screens take, refuse and warn of the same keys (Apple: %s)", (mac) => {
  expect(LISTED).toEqual(MENU_SHORTCUT_KEYS);
  let kept = 0;
  for (const key of [...SHORTCUT_KEYS, "Enter", "F5", "Escape", "Tab", "é"]) for (let held = 1; held < 16; held++) {
    const event = { key, code: placeOf(key), ctrlKey: (held & 1) > 0, altKey: (held & 2) > 0, shiftKey: (held & 4) > 0, metaKey: (held & 8) > 0 }, here = recordShortcut(event, mac), there = keptAs(event, key, mac);
    if ("problem" in there) expect(here, JSON.stringify(event)).toEqual({ kind: "invalid", reason: there.problem });
    else { kept++; expect(here, JSON.stringify(event)).toEqual(there.value.includes("+") ? { kind: "exact", value: there.value, risk: riskOf(there.value, mac) } : { kind: "key", key: there.value }); }
  }
  expect(kept).toBeGreaterThan(200);
  for (const key of SHORTCUT_KEYS) {
    expect(riskOf(key, mac), key).toBe(isReservedShortcutKey(key, mac) ? "browser" : null);
    for (const held of ["ctrl", "alt", "meta", "alt+meta", "ctrl+shift"]) expect(riskOf(`${held}+${key}`, mac), `${held}+${key}`).toBe(exactChordRisk(parseExactChord(`${held}+${key}`)!, mac));
  }
});
