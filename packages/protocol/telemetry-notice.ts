/**
 * The notice's wording as a number: an install that saw an older one sees the notice again, and
 * sends nothing until it has (3: events now carry an allowlisted settings snapshot; 4: a daily
 * active message with the harness kinds; 5: that message also counts the day's usage, TelemetryUsage;
 * 6: a finished day's button counts, TelemetryCounts, which this version turns on: COUNTS_ON;
 * 7: which settings were changed and whether they stayed so, TelemetrySettingsUse, and the use of more of the app's
 * features, with those agents and scripts use while no page is open, on the new client's screens (next/) as on today's).
 */
export const NOTICE_VERSION = 7;

/**
 * The notice that says the app's buttons are counted (TelemetryCounts). Below it nothing counts them,
 * in the browser or on the server, and nothing sends them: raising NOTICE_VERSION to it, with its
 * wording, is what turns the counts on, so the words and the sending ship in one change.
 */
export const COUNTS_NOTICE_VERSION = 6;

/** whether this build counts the app's buttons: only once its notice says so */
export const COUNTS_ON: boolean = NOTICE_VERSION >= COUNTS_NOTICE_VERSION;

/**
 * Which list of settings this app counts (telemetry-settings.ts TELEMETRY_COUNTED_SETTINGS): the settings whose `since` is
 * at most this. Raise it when a setting is added or removed, or when its default changes, and give the added or
 * changed one this number as its `since`. A page tells a server of the same list only, so the two never mean different things.
 *  1: the settings of 0.5.19
 *  2: with `collie` and `showDelegatedTasks`, and `fileOpen` with Split as its default
 * It is kept here and not beside the names, since the Worker does not read it: one deployed Worker takes every list.
 */
export const SETTINGS_LIST = 2;
