/**
 * Which settings people change, and whether they stay with them: the third anonymous count, beside the
 * install/update events and the daily messages (telemetry.ts). A browser tells its own PC which settings differ
 * from their defaults (TelemetrySettingsReading); the PC counts the days the app was opened with each
 * (apps/host/services/telemetry-settings.ts) and, once a day has ended, sends where each one stands
 * (TelemetrySettingsUse, POST /v1/settings on the receiver).
 *
 * Only the names and words written in this file ever leave a PC: never a text a person typed, a name, a path, an
 * account or a date a setting was changed on. A setting nobody changed is not sent; its absence says that, for an
 * install whose message has that kind of device and a `list` that knows the setting.
 *
 * The Worker imports this file, so an edit here needs its deploy before the release (scripts/release-guards.ts).
 */
import { TELEMETRY_THEME_IDS, type TelemetryCounter } from "./telemetry.ts";

export interface CountedSetting {
  /**
   * the first SETTINGS_LIST (telemetry-notice.ts) that counts this setting as it is meant now. A new setting, or one
   * whose default changed or whose words now mean something else, takes the next list: what an older app says of it is not
   * mixed with what this one says, and a difference found on the first day of the new list is not taken for a choice made
   * that day. A word more (a new theme) needs none
   */
  since: number;
  /** the fixed words told of the value, where one word more than "changed" matters; any other value is told without one */
  words?: readonly string[];
  /** the counters that say it is used, where being on is not yet use (a filter shown is not a filter typed in) */
  use?: readonly TelemetryCounter[];
}

const SIZE = ["smaller", "larger"] as const;
const ON_OFF = ["on", "off"] as const;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/**
 * Every setting that is counted. A setting of the app that is neither here nor in NOT_COUNTED
 * (apps/web/src/lib/settingsCounting.ts, with the reason) does not compile, and its test holds each list's defaults, so
 * a changed one fails until it takes a new list.
 */
export const TELEMETRY_COUNTED_SETTINGS = {
  // look
  theme: { since: 1, words: ["dark", "light"] },
  darkTheme: { since: 1, words: TELEMETRY_THEME_IDS },
  lightTheme: { since: 1, words: TELEMETRY_THEME_IDS },
  customThemes: { since: 1, use: ["theme_file"] },
  markdownStyle: { since: 1, words: ["tinted", "colorful", "plain"] },
  statusIndicators: { since: 1, words: ["dots", "symbols", "herdr", "earlier"] },
  workingStyle: { since: 1, words: ["spark", "minimal", "dot"] },
  agentMarks: { since: 1 },
  density: { since: 1 },
  language: { since: 1, words: ["en", "zh", "ja", "ko"] },
  uiFontSize: { since: 1, words: SIZE },
  uiFontFamily: { since: 1 },
  chatFontSize: { since: 1, words: SIZE },
  chatFontFamily: { since: 1 },
  chatWidth: { since: 1, words: ["narrow", "wide", "full"] },
  // sidebar, workspaces and agents
  phoneTabs: { since: 1 },
  sidebarRows: { since: 1 },
  sidebarFilter: { since: 1, use: ["sidebar_filter"] },
  sidebarContext: { since: 1 },
  sidebarAgentTree: { since: 1 },
  sidebarHideAgentsList: { since: 1 },
  sidebarListSwitch: { since: 1, use: ["sidebar_list_switch"] },
  sidebarLists: { since: 1, words: ["workspaces", "agents"], use: ["sidebar_list_switch"] },
  sidebarPeek: { since: 1, use: ["sidebar_peek"] },
  sidebarBackgroundWorkspaces: { since: 1, use: ["background_workspaces"] },
  foldHelpers: { since: 1, use: ["agent_helpers_fold"] },
  pcLoad: { since: 1 },
  agentOrder: { since: 1, words: ["workspace", "activity"] },
  agentGroups: { since: 1 },
  agentGroupSort: { since: 1, words: ["recent", "name"] },
  agentSort: { since: 1, words: ["name", "name_reversed", "order_reversed"] },
  agentLocks: { since: 1, use: ["agent_lock"] },
  agentNamedGroups: { since: 1, use: ["agent_group"] },
  agentGroupNames: { since: 1, use: ["agent_group"] },
  autoTabNames: { since: 1 },
  collie: { since: 2, use: ["collie_call"] },
  // terminal
  terminalInputMode: { since: 1 },
  terminalFontSize: { since: 1, words: SIZE },
  terminalLineHeight: { since: 1, words: SIZE },
  terminalFontFamily: { since: 1 },
  terminalWheelSpeed: { since: 1, words: ["2_to_3", "4_to_6", "7_to_10"] },
  terminalScrollbackMb: { since: 1, words: ["2_mb", "5_mb", "20_mb", "50_mb"] },
  terminalDisplayMode: { since: 1, words: ["wrap", "original"] },
  terminalMirrorWrap: { since: 1, words: ON_OFF },
  terminalRenderer: { since: 1, words: ["webgl2", "dom"] },
  terminalImages: { since: 1, words: ON_OFF },
  terminalSecretField: { since: 1, words: ON_OFF, use: ["terminal_password_field"] },
  paneClipboard: { since: 1 },
  predictiveEcho: { since: 1, words: ["auto", "always"] },
  predictiveEchoUnderline: { since: 1 },
  releasePaneAway: { since: 1 },
  followHerdrFocus: { since: 1 },
  codexDrag: { since: 1 },
  restoreLostScreen: { since: 1 },
  // keys
  keyBarItems: { since: 1, words: ["full", "custom"] },
  keyBarOwnKeys: { since: 1, use: ["key_bar_own_key"] },
  keyBarCustomStyle: { since: 1 },
  keyBarHaptics: { since: 1 },
  chatKeyRow: { since: 1, use: ["chat_key_row"] },
  terminalAttachButton: { since: 1, use: ["terminal_attach"] },
  terminalKeyboardOnRequest: { since: 1 },
  terminalFoldKeyBar: { since: 1 },
  terminalDoubleTapPaste: { since: 1, use: ["terminal_double_tap_paste"] },
  shortcutOverrides: { since: 1 },
  herdrPrefixKeys: { since: 1, use: ["herdr_prefix"] },
  // chat and the message box
  defaultView: { since: 1, words: ["chat", "terminal"] },
  enterSends: { since: 1, words: ON_OFF },
  autoSendQueued: { since: 1 },
  suggestionChip: { since: 1, use: ["composer_suggestion"] },
  quickReplies: { since: 1, use: ["composer_quick_reply"] },
  showQuickReplies: { since: 1, use: ["composer_quick_reply"] },
  composerArtifacts: { since: 1, use: ["composer_artifacts"] },
  composerPasteSend: { since: 1, use: ["composer_paste_send"] },
  composerAttachLongPaste: { since: 1, use: ["composer_long_paste"] },
  composerBtw: { since: 1, use: ["composer_btw"] },
  showDelegatedTasks: { since: 2, use: ["delegated_tasks"] },
  showThinking: { since: 1 },
  expandThinking: { since: 1 },
  foldWork: { since: 1 },
  foldUpdates: { since: 1 },
  keepScreenOn: { since: 1 },
  // alerts
  alertsOn: { since: 1 },
  alertInput: { since: 1 },
  alertDone: { since: 1, words: ["off", "always"] },
  alertSound: { since: 1 },
  // plan usage and pull requests
  showUsage: { since: 1, use: ["usage_open"] },
  usageCount: { since: 1 },
  usageGlance: { since: 1 },
  usageSort: { since: 1, words: ["remaining", "used"] },
  usageSource: { since: 1, words: ["this_pc", "one_pc"] },
  usageOrder: { since: 1 },
  usageHidden: { since: 1 },
  showPullRequests: { since: 1, use: ["pull_requests_open"] },
  // files and links
  fileFontSize: { since: 1, words: SIZE },
  fileOpen: { since: 2 },
  editTextFiles: { since: 1, use: ["file_save"] },
  reopenFileOnReturn: { since: 1 },
  wrapCode: { since: 1 },
  diffStyle: { since: 1 },
  webLinks: { since: 1 },
  reuseExternalLinkTab: { since: 1 },
  // how agents start
  claudeLaunchMode: { since: 1, words: ["acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"] },
  codexLaunchMode: { since: 1, words: ["readOnly", "auto", "fullAccess"] },
  claudeLaunchModel: { since: 1 },
  claudeLaunchEffort: { since: 1, words: EFFORTS },
  codexLaunchModel: { since: 1 },
  codexLaunchEffort: { since: 1, words: [...EFFORTS, "ultra"] },
  piApprovals: { since: 1 },
  agentPermissions: { since: 1 },
  agentModels: { since: 1 },
  opencodeParentEnds: { since: 1 },
  ompHeldFiles: { since: 1 },
} as const satisfies Record<string, CountedSetting>;

export type TelemetrySettingName = keyof typeof TELEMETRY_COUNTED_SETTINGS;
export const TELEMETRY_SETTING_NAMES = Object.keys(TELEMETRY_COUNTED_SETTINGS).sort() as TelemetrySettingName[];
const COUNTED: Readonly<Record<TelemetrySettingName, CountedSetting>> = TELEMETRY_COUNTED_SETTINGS;

export function countedSetting(name: TelemetrySettingName): CountedSetting { return COUNTED[name]; }
export function isCountedSetting(name: string): name is TelemetrySettingName { return Object.hasOwn(COUNTED, name); }
/** the names an app with this list counts */
export function settingsOfList(list: number): TelemetrySettingName[] { return TELEMETRY_SETTING_NAMES.filter((name) => COUNTED[name].since <= list); }
function knownWord(name: TelemetrySettingName, word: unknown): string | null {
  return typeof word === "string" && COUNTED[name].words?.includes(word) === true ? word : null;
}

/** A phone or tablet, or a computer: the two are told apart, since a setting may be used on one and never on the other. */
export const TELEMETRY_DEVICE_KINDS = ["phone", "computer"] as const;
export type TelemetryDeviceKind = typeof TELEMETRY_DEVICE_KINDS[number];

/**
 * Where a changed setting stands on one kind of device:
 *  - tried: changed, and back at the default before the app was opened with it on TRIED_DAYS days
 *  - gave_up: opened with it on TRIED_DAYS days or more (or it was changed before counting began, so nobody knows on
 *    how many), and back at the default since
 *  - new: differs from the default, opened with it on fewer than KEPT_DAYS days so far
 *  - kept: differs from the default, opened with it on KEPT_DAYS days or more
 * The days are of the setting being away from its default, whichever value it had.
 */
export const TELEMETRY_SETTING_STATES = ["kept", "new", "gave_up", "tried"] as const;
export type TelemetrySettingState = typeof TELEMETRY_SETTING_STATES[number];
/** two days can be one evening past midnight; a third is a return */
export const TRIED_DAYS = 3;
/** seven opened days take in a weekend for most people, so a working week and a free day were both lived with */
export const KEPT_DAYS = 7;

/** On how many days the app was opened on this kind of device since counting began: below 7 nothing there can be `kept` yet. */
export const TELEMETRY_OPENED_DAYS = ["under_3", "3_to_6", "7_or_more"] as const;
export type TelemetryOpenedDays = typeof TELEMETRY_OPENED_DAYS[number];
export function openedDays(days: number): TelemetryOpenedDays {
  return days < TRIED_DAYS ? "under_3" : days < KEPT_DAYS ? "3_to_6" : "7_or_more";
}

/** One kind of device's settings at the end of a day. */
export interface TelemetrySettingsSide {
  /** the SETTINGS_LIST of the app these devices last used: which settings they could have told of */
  list: number;
  opened: TelemetryOpenedDays;
  /** every setting changed since counting began; one that is not here was never changed */
  states: Partial<Record<TelemetrySettingName, TelemetrySettingState>>;
  /** the fixed word of the value it has, or last had, for the settings that have words */
  values: Partial<Record<TelemetrySettingName, string>>;
  /** those of `states` that already differed when their counting began: chosen earlier, or left over from an older default */
  before: TelemetrySettingName[];
}

/**
 * One install's settings at the end of one UTC day that has ended, exactly as sent to POST /v1/settings. The
 * receiver keeps the latest per install. A kind of device the app was not opened on in the last 30 days is null.
 * Several devices of a kind are one: a setting kept on any of them is `kept`, then `new`, `gave_up`, `tried`.
 */
export interface TelemetrySettingsUse {
  event: "settings";
  day: string;
  install_id: string;
  version: string;
  phone: TelemetrySettingsSide | null;
  computer: TelemetrySettingsSide | null;
}

/**
 * What a browser tells its own PC, never the receiver: every setting that differs from its default now, with its word
 * or null. One that is absent is at its default.
 */
export interface TelemetrySettingsReading {
  /** the page's SETTINGS_LIST; the PC takes a reading of its own list only */
  list: number;
  /** a random key this browser made for the count, so two devices of one PC are not taken for one; it stays on the PC */
  device: string;
  kind: TelemetryDeviceKind;
  /** the app was just opened (loaded, or looked at again) with these values: today counts as a day with them. False for a change made in an open app */
  opened: boolean;
  changed: Partial<Record<TelemetrySettingName, string | null>>;
  /** the counting generation the page last heard (TelemetryStatus.counts_generation) */
  generation: number;
}

/** the most a settings message may be, larger than the other messages' limit: about 110 settings on two kinds of device */
export const MAX_SETTINGS_BYTES = 16 * 1024;
const DEVICE_KEY = /^[0-9a-f]{32}$/;

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}

export function isSettingsList(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 9999;
}

/** A browser's reading as its server takes it: names and words of this file only, any other dropped; null when it is not one. */
export function telemetrySettingsReading(value: unknown): TelemetrySettingsReading | null {
  const record = plainRecord(value);
  if (!record || Object.keys(record).length !== 6) return null;
  const { list, device, kind, opened, generation } = record;
  const changed = plainRecord(record["changed"]);
  if (!changed || !isSettingsList(list) || typeof device !== "string" || !DEVICE_KEY.test(device)) return null;
  if ((kind !== "phone" && kind !== "computer") || typeof opened !== "boolean") return null;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) return null;
  const clean: TelemetrySettingsReading["changed"] = {};
  for (const name of Object.keys(changed).sort()) if (isCountedSetting(name)) clean[name] = knownWord(name, changed[name]);
  return { list, device, kind, opened, changed: clean, generation };
}

/**
 * One kind of device as the receiver keeps it. A setting or a word it does not know (a newer app's) is dropped and the
 * rest kept; null when the shape is not one at all.
 */
export function telemetrySettingsSide(value: unknown): TelemetrySettingsSide | null {
  const record = plainRecord(value);
  if (!record || Object.keys(record).length !== 5) return null;
  const list = record["list"];
  const opened = TELEMETRY_OPENED_DAYS.find((range) => range === record["opened"]);
  const states = plainRecord(record["states"]);
  const values = plainRecord(record["values"]);
  const before = record["before"];
  if (!isSettingsList(list) || !opened || !states || !values || !Array.isArray(before)) return null;
  const clean: TelemetrySettingsSide = { list, opened, states: {}, values: {}, before: [] };
  for (const name of Object.keys(states).sort()) {
    const state = TELEMETRY_SETTING_STATES.find((known) => known === states[name]);
    if (!isCountedSetting(name) || !state) continue;
    clean.states[name] = state;
    const word = knownWord(name, values[name]);
    if (word !== null) clean.values[name] = word;
    if (before.includes(name)) clean.before.push(name);
  }
  return clean;
}
