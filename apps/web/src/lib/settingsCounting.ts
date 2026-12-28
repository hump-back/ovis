/**
 * Which settings differ from their defaults here, as the anonymous count asks (packages/protocol/telemetry-settings.ts):
 * a name from its list and at most one of its fixed words, never the value itself. A setting of the app is either in that
 * list or in NOT_COUNTED below with the reason; one in neither does not compile. When it is told: lib/settingsCount.ts.
 */
import { SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import { countedSetting, settingsOfList, type TelemetrySettingName, type TelemetrySettingsReading } from "../../../../packages/protocol/telemetry-settings.ts";
import { DEFAULT_KEY_BAR_LAYOUT, keyBarLayoutOf } from "../../../../packages/terminal/keyBar.ts";
import { chatFontSize, defaultTerminalFontSize, defaultTerminalLineHeight, enterSendsOn, secretFieldOn, uiFontSize } from "./settings.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { defaultThemeSetting } from "./themeBoot.ts";

/** A setting that is not counted, and why. Every other one is in TELEMETRY_COUNTED_SETTINGS. */
export const NOT_COUNTED: Readonly<Record<Exclude<keyof Settings, TelemetrySettingName>, string>> = {
  palette: "follows theme, darkTheme and lightTheme, which are counted; kept for older tabs",
  paletteLight: "a copy of lightTheme for older tabs",
  paletteDark: "a copy of darkTheme for older tabs",
  keyBarExtras: "the key bar as versions before keyBarItems kept it; nothing in Settings changes it",
  keyBarCustomItems: "the custom bar set aside while a fixed layout is chosen: keyBarItems says which is in use",
  keyBarRevision: "a counter of saves, not a choice",
  fileFontBase: "the sizes fileFontSize was chosen beside, written with it",
  lockedAgents: "a list that empties as panes close, so it is never kept: the agent_lock counter says it is used",
  pinnedTabs: "a list that empties as tabs close, so it is never kept: the tab_pin counter says it is used",
  agentGroupOf: "a list that empties as panes close, so it is never kept: the agent_group counter says it is used",
  pressLastMyself: "a rule for the agents that only the new screens have a row for; to count it takes a new list",
};

/** What the defaults of this device depend on: a setting at the value the device would have by itself is not changed. */
export interface CountingDevice {
  /** a touch screen: Enter breaks the line, and a password has a field of its own */
  touch: boolean;
  /** a narrow screen, where a wide pane is folded */
  narrow: boolean;
  /** a screen whose terminals start with the phone's text size and line height */
  smallTerminal: boolean;
  /** this PC's terminals come from herdr-core, where a pane's pictures are drawn unless turned off */
  core: boolean;
  /** the status signs that only the new screens have, where somebody chose those (settingsCount.ts) */
  ownSigns?: "herdr" | "earlier" | undefined;
}

type CountedHere = Extract<TelemetrySettingName, keyof Settings>;
/** what a setting is told as: its word, null for changed without one, undefined for at its default */
type Told = string | null | undefined;

const size = (chosen: number | null, own: number): Told => chosen === null || chosen === own ? undefined : chosen < own ? "smaller" : "larger";
const choice = (on: boolean, own: boolean): Told => on === own ? undefined : on ? "on" : "off";

/** The settings whose plain value says too much, or not whether it was changed. */
const READERS: Partial<Record<CountedHere, (settings: Settings, device: CountingDevice) => Told>> = {
  theme: ({ theme }) => theme === defaultThemeSetting() ? undefined : theme,
  // Direct is what Auto does, and what the picker writes for it
  terminalInputMode: ({ terminalInputMode }) => terminalInputMode === "line" ? null : undefined,
  keyBarItems: ({ keyBarItems }) => { const layout = keyBarLayoutOf(keyBarItems); return layout === DEFAULT_KEY_BAR_LAYOUT ? undefined : layout; },
  agentSort: ({ agentSort: { by, reverse } }) => by === "name" ? (reverse ? "name_reversed" : "name") : reverse ? "order_reversed" : undefined,
  statusIndicators: ({ statusIndicators }, { ownSigns }) => ownSigns ?? (statusIndicators === "classic" ? undefined : statusIndicators),
  pcLoad: ({ pcLoad }) => pcLoad === false ? null : undefined,
  uiFontSize: (settings) => size(settings.uiFontSize, uiFontSize({ ...settings, uiFontSize: null })),
  chatFontSize: (settings) => size(settings.chatFontSize, chatFontSize({ ...settings, chatFontSize: null })),
  fileFontSize: (settings) => {
    const { fileFontSize: chosen, fileFontBase: base } = settings;
    const told = size(chosen, chatFontSize(settings));
    // where the chat has the same size by now, a file's source keeps the scale it was chosen with (applyToDocument)
    return told !== undefined || chosen === null || base?.size !== chosen ? told : size(chosen * base.ui, base.chat * uiFontSize(settings));
  },
  terminalFontSize: (settings, { smallTerminal }) => size(settings.terminalFontSize, defaultTerminalFontSize(smallTerminal)),
  terminalLineHeight: (settings, { smallTerminal }) => size(settings.terminalLineHeight, defaultTerminalLineHeight(smallTerminal)),
  terminalWheelSpeed: ({ terminalWheelSpeed: speed }) => speed <= 1 ? undefined : speed <= 3 ? "2_to_3" : speed <= 6 ? "4_to_6" : "7_to_10",
  // unset is Ghostty's 10 MB
  terminalScrollbackMb: ({ terminalScrollbackMb: mb }) => mb === null || mb === 10 ? undefined : `${mb}_mb`,
  terminalMirrorWrap: ({ terminalMirrorWrap }, { narrow }) => choice(terminalMirrorWrap ?? narrow, narrow),
  terminalImages: ({ terminalImages }, { core }) => choice(terminalImages ?? core, core),
  terminalSecretField: (settings, { touch }) => choice(secretFieldOn(settings, touch), touch),
  enterSends: (settings, { touch }) => choice(enterSendsOn(settings, touch), !touch),
  // a PC's id is not told, only that one was picked
  usageSource: ({ usageSource }) => usageSource === "*" ? undefined : usageSource === "" ? "this_pc" : "one_pc",
};

function toldOf(name: CountedHere, settings: Settings, device: CountingDevice): Told {
  const reader = READERS[name];
  if (reader) return reader(settings, device);
  const value = settings[name];
  if (JSON.stringify(value) === JSON.stringify(DEFAULT_SETTINGS[name])) return undefined;
  return typeof value === "string" ? value : null;
}

/** Every counted setting away from its default, with its word where it is one of the setting's fixed words. */
export function changedSettings(settings: Settings, device: CountingDevice): TelemetrySettingsReading["changed"] {
  const changed: TelemetrySettingsReading["changed"] = {};
  for (const name of settingsOfList(SETTINGS_LIST)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, name)) continue;
    const told = toldOf(name as CountedHere, settings, device);
    // a text a person typed is no word of the list, so it can only be told as changed
    if (told !== undefined) changed[name] = told !== null && countedSetting(name).words?.includes(told) === true ? told : null;
  }
  return changed;
}
