/**
 * How each of Ovis's features is used (the counts table, apps/telemetry/README.md) as a table of the telemetry report: one
 * line per feature and side, phone and computer apart, or `host` for what runs without a page. Only days of apps that
 * count the features are asked (`counts.host` is there): `could` is the installs with such a day on that side, so a 0 means
 * that they could have told of it and none did, and with no such install the line says "not known".
 *
 * What the counts leave to another table: how an answer went (`answers` of the active message), a changed terminal runtime
 * and an app's version, and the settings of a feature, such as the Agents list's sorting (telemetry-settings-report.ts).
 */
import type { TelemetryCounter, TelemetryShown } from "../packages/protocol/telemetry.ts";
import { NOT_KNOWN } from "./telemetry-settings-report.ts";

type Row = Record<string, unknown>;
interface Feature { feature: string; use?: readonly TelemetryCounter[]; shown?: readonly TelemetryShown[]; host?: true }

/** Every counted feature, and the words that say it was used or was there to be seen. */
export const FEATURES: readonly Feature[] = [
  { feature: "SDK: ovis sdk call", use: ["sdk_call"], host: true },
  { feature: "SDK: another program", use: ["sdk_program"], host: true },
  { feature: "MCP (shown: a client asked Ovis anything)", use: ["mcp_call"], shown: ["mcp"], host: true },
  { feature: "Tasks between agents: started or handed over", use: ["task_start", "task_delegate"], host: true },
  { feature: "Tasks between agents: reported", use: ["task_report"], host: true },
  { feature: "Tasks between agents: their cards in Chat", use: ["delegated_tasks"], shown: ["delegated_tasks"] },
  { feature: "A question an agent asks with a card: asked", use: ["agent_ask"], host: true },
  { feature: "A question an agent asks with a card: answered", use: ["agent_ask_answer"], shown: ["agent_ask"] },
  { feature: "Jobs an agent runs on another PC", use: ["pc_job"], host: true },
  { feature: "The agents' Ovis skill, set up", use: ["agent_skills"] },
  { feature: "Ovis's message queue: Hold pressed", use: ["composer_hold"], shown: ["composer"] },
  { feature: "Ovis's message queue: waited", use: ["queue_wait"], host: true },
  { feature: "Ovis's message queue: sent", use: ["queue_sent"], host: true },
  { feature: "Ovis's message queue: withdrawn", use: ["queue_withdrawn"], host: true },
  { feature: "Ovis's message queue: stuck, for the person to look at", use: ["queue_stuck"], host: true },
  { feature: "Ovis's message queue: ended without knowing", use: ["queue_unsure"], host: true },
  { feature: "Model picker", use: ["model_change"], shown: ["model_picker"] },
  { feature: "Agent install helper", use: ["agent_install"] },
  { feature: "Agents list: pins", use: ["agent_pin"], shown: ["agent_pinned"] },
  { feature: "Agents list: locks", use: ["agent_lock"], shown: ["agent_locked"] },
  { feature: "Agents list: named groups", use: ["agent_group"] },
  { feature: "Workspace pins", use: ["workspace_pin"] },
  { feature: "Tab pins", use: ["tab_pin"] },
  { feature: "Moving from herdr to herdr-core (shown: the suggestion)", use: ["runtime_move"], shown: ["move_suggestion"] },
  { feature: "Pull requests: opened", use: ["pull_requests_open"], shown: ["pr_badge"] },
  { feature: "Pull requests: merged", use: ["pr_merge"], shown: ["pr_badge"] },
  { feature: "Worktrees: created, opened or removed", use: ["worktree_create", "worktree_open", "worktree_remove"] },
  { feature: "Start from a Git address", use: ["github_start"] },
  { feature: "Alert inside the open app (used: opened its pane)", use: ["in_app_alert"], shown: ["in_app_alert"] },
  { feature: "Agent recap", shown: ["recap"] },
  { feature: "Chat minimap", use: ["minimap_jump"], shown: ["minimap"] },
  { feature: "Status bar (used: its waiting button)", use: ["status_bar_waiting"], shown: ["status_bar"] },
  { feature: "Workspace icons", shown: ["workspace_icon"] },
  { feature: "Following herdr's focus", use: ["herdr_focus_followed"] },
  { feature: "herdr plugin actions", use: ["plugin_action"], shown: ["plugin_actions"] },
  { feature: "HTTPS on the home network", use: ["lan_https"], host: true },
  { feature: "This device's speed", use: ["device_timing_copy"], shown: ["device_timing"] },
  { feature: "Comparing commits", use: ["commit_compare"] },
  { feature: "Picking a sent line again", use: ["sent_message_pick"] },
  { feature: "The browser an agent drives", use: ["browser_agent_open", "browser_agent_start", "browser_agent_act", "browser_agent_tool"], host: true },
  { feature: "The browser an agent drives: through its own tool", use: ["browser_agent_tool"], host: true },
  { feature: "The browser an agent drives: seen, and taken over", use: ["browser_takeover"], shown: ["browser_control"] },
  { feature: "Earlier sessions: opened", use: ["session_history_open"] },
  { feature: "Earlier sessions: resumed", use: ["session_resume"] },
  { feature: "Agents stopped by a restart: restored", use: ["stopped_restore"], shown: ["stopped_sessions"] },
  { feature: "Command palette: opened", use: ["palette_open"] },
  { feature: "Command palette: a row run", use: ["palette_run"] },
  { feature: "A shortcut of one's own", use: ["own_shortcut"] },
  { feature: "Letta: a message sent (shown: a pane of it)", use: ["letta_send"], shown: ["letta_pane"] },
  { feature: "DeepSeek: a message sent", use: ["deepseek_send"] },
  { feature: "Collie", use: ["collie_call"] },
  { feature: "First-run guide: finished", use: ["setup_guide_done"], shown: ["setup_guide"] },
  { feature: "A subagent's own window", use: ["subagent_open"], shown: ["subagents"] },
  { feature: "Panes of other tabs, projects or PCs beside each other (used: one was put there)", use: ["beside_open"], shown: ["beside"] },
  { feature: "An HTML file drawn as a page", use: ["html_page"] },
  { feature: "Search in a conversation", use: ["conversation_search"] },
  { feature: "A device that may only watch (used: its page connected)", use: ["watching_open"], host: true },
];

export const FEATURES_COLUMN = "Does the receiver keep feature counts yet";
export const FEATURE_ROWS = "Installs per feature and side (read for the line below, never printed)";
export const FEATURE_USE = "Every feature, the last 28 finished days: installs that could have told (could), that saw it where it shows by itself (saw), that used it (used), those by on how many days they did, and all their days of use";

/** Asked first: a receiver whose counts have no such column yet knows nothing of any feature. */
export const FEATURES_COLUMN_QUERY = { title: FEATURES_COLUMN, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'counts' AND sql LIKE '%host TEXT%';" };

const words = JSON.stringify(FEATURES.flatMap(({ feature, use = [], shown = [] }) =>
  [...use.map((name) => [feature, "use", name]), ...shown.map((name) => [feature, "shown", name])])).replaceAll("'", "''");
const told = (side: string, column: string): string =>
  `SELECT '${side}' AS side, install_id, day, ${column} AS told FROM counts WHERE host IS NOT NULL AND ${column} IS NOT NULL AND day >= date('now', '-28 days') AND day < date('now')`;

export const FEATURES_QUERY = { title: FEATURE_ROWS, hidden: true, sql: `WITH
  f AS (SELECT json_extract(value, '$[0]') AS feature, json_extract(value, '$[1]') AS part, json_extract(value, '$[2]') AS name FROM json_each('${words}')),
  d AS (${told("phone", "narrow")} UNION ALL ${told("computer", "wide")} UNION ALL ${told("host", "host")}),
  n AS (SELECT d.side, d.install_id, d.day, 'use' AS part, item.key AS name FROM d CROSS JOIN json_each(d.told, '$.counts') AS item
    UNION ALL SELECT d.side, d.install_id, d.day, 'shown', item.value FROM d CROSS JOIN json_each(d.told, '$.shown') AS item),
  p AS (SELECT n.side, f.feature, n.install_id, COUNT(DISTINCT CASE WHEN n.part = 'use' THEN n.day END) AS days, MAX(n.part = 'shown') AS saw
    FROM n JOIN f ON f.part = n.part AND f.name = n.name GROUP BY n.side, f.feature, n.install_id)
  SELECT side, NULL AS feature, COUNT(DISTINCT install_id) AS installs, NULL AS saw, NULL AS used, NULL AS one_day, NULL AS days_2_to_6, NULL AS days_7_up, NULL AS all_days FROM d GROUP BY side
  UNION ALL SELECT side, feature, COUNT(*), SUM(saw), SUM(days > 0), SUM(days = 1), SUM(days BETWEEN 2 AND 6), SUM(days > 6), SUM(days) FROM p GROUP BY side, feature;`.replace(/\s+/g, " ") };

/** One line per feature and side it can be used on, used or not. */
export function featureUse(rows: readonly Row[]): Row[] {
  return FEATURES.flatMap(({ feature, use, shown, host }) => (host ? ["host"] : ["phone", "computer"]).map((side) => {
    const could = Number(rows.find((row) => row["side"] === side && row["feature"] === null)?.["installs"] ?? 0);
    const found = rows.find((row) => row["side"] === side && row["feature"] === feature);
    const cell = (counted: unknown, column: string): number | string => !counted ? "-" : could === 0 ? NOT_KNOWN : Number(found?.[column] ?? 0);
    return {
      feature, side, could, saw: cell(shown, "saw"), used: cell(use, "used"),
      one_day: cell(use, "one_day"), days_2_to_6: cell(use, "days_2_to_6"), days_7_up: cell(use, "days_7_up"), all_days: cell(use, "all_days"),
    };
  }));
}
