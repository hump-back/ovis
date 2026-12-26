/**
 * The PC's own record of which settings its browsers have changed and on how many days the app was opened with each
 * (packages/protocol/telemetry-settings.ts), kept in telemetry.json beside the other counts. Telemetry (telemetry.ts) owns
 * the file, its lock and the sending; what is here only adds a browser's reading and says where each setting stands.
 *
 * A setting of the device is counted per device, one shared by every browser (SHARED_SETTING_KEYS) once per kind of
 * device: it is one choice, but whether it is lived with on a phone is asked apart from the computer. Nothing here is an
 * exact count past KEPT_DAYS, and no day but the last one is kept.
 */
import { SHARED_SETTING_KEYS } from "../../../packages/protocol/preferences.ts";
import {
  countedSetting, isCountedSetting, isSettingsList, KEPT_DAYS, openedDays, settingsOfList, TELEMETRY_DEVICE_KINDS, TELEMETRY_SETTING_STATES, telemetrySettingsSide, TRIED_DAYS,
  type TelemetryDeviceKind, type TelemetrySettingName, type TelemetrySettingsReading, type TelemetrySettingsSide, type TelemetrySettingsUse, type TelemetrySettingState,
} from "../../../packages/protocol/telemetry-settings.ts";
import { isJsonObject } from "../platform/http.ts";

/** a device not opened for this long no longer speaks for its kind, and one not heard from either is forgotten */
const DEVICE_DAYS = 30;
/** a private window makes a new device each time: past this many, the one unseen the longest goes */
const MAX_DEVICES = 32;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SHARED: ReadonlySet<string> = new Set(SHARED_SETTING_KEYS);

interface Entry {
  /** the value's fixed word, or null */
  word: string | null;
  /** whether it differs from the default now */
  on: boolean;
  /** the days the app was opened with it, up to KEPT_DAYS */
  days: number;
  /** the last of those days */
  last: string | null;
  /** it differed already when its counting began here */
  before: boolean;
}

interface Slot {
  /** the SETTINGS_LIST of its last reading */
  list: number;
  /** the UTC day of its last reading */
  seen: string;
  /** the days the app was opened, up to KEPT_DAYS, and the last of them */
  opened: number;
  last: string | null;
  entries: Partial<Record<TelemetrySettingName, Entry>>;
}

interface DeviceSlot extends Slot { device: string; kind: TelemetryDeviceKind }

/** A finished day, as it will be sent but for the install's id. */
export interface SettingsDay {
  day: string;
  version: string;
  phone: TelemetrySettingsSide | null;
  computer: TelemetrySettingsSide | null;
}

export interface SettingsLedger {
  /** the UTC day of the last reading while that day is not in `due` yet; null when nothing was read since */
  day: string | null;
  /** the app's version that day */
  version: string;
  devices: DeviceSlot[];
  shared: Record<TelemetryDeviceKind, Slot | null>;
  /** the last finished day, not delivered yet. A later one takes its place: each says where everything stands */
  due: SettingsDay | null;
}

export function emptyLedger(): SettingsLedger {
  return { day: null, version: "", devices: [], shared: { phone: null, computer: null }, due: null };
}

const daysBefore = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

function stateOf(entry: Entry): TelemetrySettingState {
  if (entry.on) return entry.days >= KEPT_DAYS ? "kept" : "new";
  // one that differed before its counting began was lived with for nobody knows how long: not a passing try
  return entry.days >= TRIED_DAYS || entry.before ? "gave_up" : "tried";
}

/** one kind of device as `day` ends, or null when the app was opened on none in DEVICE_DAYS: a tab nobody looks at tells its settings too, as it reloads for a new version */
function sideOf(ledger: SettingsLedger, kind: TelemetryDeviceKind, day: string): TelemetrySettingsSide | null {
  const oldest = daysBefore(day, DEVICE_DAYS);
  const openedLately = (slot: Slot): boolean => slot.last !== null && slot.last >= oldest;
  const shared = ledger.shared[kind];
  if (shared === null || !openedLately(shared)) return null;
  const devices = ledger.devices.filter((slot) => slot.kind === kind && openedLately(slot));
  const side: TelemetrySettingsSide = { list: shared.list, opened: openedDays(shared.opened), states: {}, values: {}, before: [] };
  for (const name of settingsOfList(shared.list)) {
    const { since } = countedSetting(name);
    let best: { state: TelemetrySettingState; entry: Entry } | null = null;
    for (const slot of SHARED.has(name) ? [shared] : devices) {
      const entry = slot.entries[name];
      // a device still on an older list told of this setting as it was meant then
      if (!entry || slot.list < since) continue;
      const state = stateOf(entry);
      const rank = best === null ? -1 : TELEMETRY_SETTING_STATES.indexOf(state) - TELEMETRY_SETTING_STATES.indexOf(best.state);
      if (best === null || rank < 0 || (rank === 0 && entry.days > best.entry.days)) best = { state, entry };
    }
    if (best === null) continue;
    side.states[name] = best.state;
    if (best.entry.word !== null) side.values[name] = best.entry.word;
    if (best.entry.before) side.before.push(name);
  }
  return side;
}

function finishedDay(ledger: SettingsLedger, day: string, version: string): SettingsDay {
  return { day, version, phone: sideOf(ledger, "phone", day), computer: sideOf(ledger, "computer", day) };
}

/** Sets the last read day aside to be sent once it is over at `today`; whether anything changed. */
export function closeSettingsDay(ledger: SettingsLedger, today: string): boolean {
  if (ledger.day === null || ledger.day >= today) return false;
  const finished = finishedDay(ledger, ledger.day, ledger.version);
  // a day on which the app was opened nowhere says nothing, and the one before it may still be owed
  if (finished.phone !== null || finished.computer !== null) ledger.due = finished;
  ledger.day = null;
  return true;
}

function readInto(slot: Slot, names: readonly TelemetrySettingName[], reading: TelemetrySettingsReading, day: string): void {
  for (const name of names) {
    // the first reading of this setting as it is meant now: what is already changed was changed before
    const begins = countedSetting(name).since > slot.list;
    if (begins) delete slot.entries[name];
    const word = reading.changed[name];
    const known = slot.entries[name];
    if (word === undefined) {
      if (known) known.on = false;
      continue;
    }
    const entry = known ?? { word, on: true, days: 0, last: null, before: begins };
    entry.on = true;
    entry.word = word;
    if (reading.opened && entry.last !== day) {
      entry.days = Math.min(entry.days + 1, KEPT_DAYS);
      entry.last = day;
    }
    slot.entries[name] = entry;
  }
  slot.list = reading.list;
  slot.seen = day;
  if (reading.opened && slot.last !== day) {
    slot.opened = Math.min(slot.opened + 1, KEPT_DAYS);
    slot.last = day;
  }
}

/** Adds what a browser told on the UTC day `day` to the record, after setting an earlier day aside. */
export function readSettings(ledger: SettingsLedger, reading: TelemetrySettingsReading, day: string, version: string): void {
  closeSettingsDay(ledger, day);
  const fresh = (): Slot => ({ list: 0, seen: day, opened: 0, last: null, entries: {} });
  const oldest = daysBefore(day, DEVICE_DAYS);
  ledger.devices = ledger.devices.filter((slot) => slot.seen >= oldest && (slot.device !== reading.device || slot.kind === reading.kind));
  for (const kind of TELEMETRY_DEVICE_KINDS) if ((ledger.shared[kind]?.seen ?? oldest) < oldest) ledger.shared[kind] = null;
  let own = ledger.devices.find((slot) => slot.device === reading.device);
  if (!own) {
    own = { ...fresh(), device: reading.device, kind: reading.kind };
    ledger.devices = [...ledger.devices.sort((a, b) => (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0)).slice(0, MAX_DEVICES - 1), own];
  }
  const shared = ledger.shared[reading.kind] ??= fresh();
  const names = settingsOfList(reading.list);
  readInto(own, names.filter((name) => !SHARED.has(name)), reading, day);
  readInto(shared, names.filter((name) => SHARED.has(name)), reading, day);
  ledger.day = day;
  ledger.version = version;
}

/** What goes to the receiver for a finished day; without one, what today's would be if it ended now. */
export function settingsMessage(ledger: SettingsLedger | null, installId: string, now: { day: string; version: string }, finished?: SettingsDay): TelemetrySettingsUse {
  const { day, version, phone, computer } = finished ?? finishedDay(ledger ?? emptyLedger(), now.day, now.version);
  return { event: "settings", day, install_id: installId, version, phone, computer };
}

const isDay = (value: unknown): value is string => typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const isDays = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= KEPT_DAYS;

function savedSlot(value: unknown): Slot | null {
  if (!isJsonObject(value) || !isSettingsList(value["list"]) || !isDay(value["seen"]) || !isDays(value["opened"]) || !isJsonObject(value["entries"])) return null;
  const entries: Slot["entries"] = {};
  for (const [name, entry] of Object.entries(value["entries"])) {
    if (!isCountedSetting(name) || !isJsonObject(entry) || typeof entry["on"] !== "boolean" || !isDays(entry["days"])) continue;
    const word = typeof entry["word"] === "string" && countedSetting(name).words?.includes(entry["word"]) === true ? entry["word"] : null;
    entries[name] = { word, on: entry["on"], days: entry["days"], last: isDay(entry["last"]) ? entry["last"] : null, before: entry["before"] === true };
  }
  return { list: value["list"], seen: value["seen"], opened: value["opened"], last: isDay(value["last"]) ? value["last"] : null, entries };
}

function savedDay(value: unknown): SettingsDay | null {
  if (!isJsonObject(value) || !isDay(value["day"]) || typeof value["version"] !== "string") return null;
  const phone = value["phone"] === null ? null : telemetrySettingsSide(value["phone"]);
  const computer = value["computer"] === null ? null : telemetrySettingsSide(value["computer"]);
  return phone === null && computer === null ? null : { day: value["day"], version: value["version"], phone, computer };
}

/** The record as telemetry.json holds it; null when it holds none, or one that is not one. */
export function savedLedger(value: unknown): SettingsLedger | null {
  if (!isJsonObject(value) || typeof value["version"] !== "string" || !Array.isArray(value["devices"]) || !isJsonObject(value["shared"])) return null;
  const devices: DeviceSlot[] = [];
  for (const item of value["devices"]) {
    const slot = savedSlot(item);
    if (!slot) continue;
    const { device, kind } = item as Record<string, unknown>;
    if (typeof device !== "string" || (kind !== "phone" && kind !== "computer") || devices.some((known) => known.device === device)) continue;
    devices.push({ ...slot, device, kind });
  }
  return {
    day: isDay(value["day"]) ? value["day"] : null,
    version: value["version"],
    devices,
    shared: { phone: savedSlot(value["shared"]["phone"]), computer: savedSlot(value["shared"]["computer"]) },
    due: savedDay(value["due"]),
  };
}
