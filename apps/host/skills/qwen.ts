import { dirname, isAbsolute, join, resolve } from "node:path";
import type { CommandForm } from "../../../packages/protocol/protocol.ts";
import type { AgentCommandSource } from "./index.ts";
import { environValue, parseJsonc, plainObject, readConfigText } from "./walk.ts";

const ARGUMENT: CommandForm[] = [{ match: "other", interaction: "none" }];
const OPTIONAL_ARGUMENT: CommandForm[] = [{ match: "bare", interaction: "none" }, ...ARGUMENT];

// Interactive commands verified against Qwen Code 0.32.0's builtin definitions.
// Include the argument forms that run directly. Bare /model and /effort open Qwen's terminal pickers.
const commands = {
  model: { description: "Switch the current model by ID", forms: ARGUMENT },
  effort: { description: "Set reasoning effort for the current model", forms: ARGUMENT },
  rename: { description: "Set the session title or let Qwen generate one", forms: OPTIONAL_ARGUMENT },
  compress: { description: "Compress the conversation context", forms: OPTIONAL_ARGUMENT },
} satisfies Record<string, { description: string; forms: CommandForm[] }>;

const DISABLED_COMMANDS_FLAG = "--disabled-slash-commands";
const DISABLED_COMMANDS_ENV = "QWEN_DISABLED_SLASH_COMMANDS";

/** Qwen takes comma-separated, repeated, and space-separated values for this array option. */
function disabledCommandFlags(argv: readonly string[]): string[] {
  const disabled = new Set<string>();
  let collecting = false;
  for (let arg of argv) {
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      collecting = arg === DISABLED_COMMANDS_FLAG || arg.startsWith(`${DISABLED_COMMANDS_FLAG}=`);
      if (!collecting || arg === DISABLED_COMMANDS_FLAG) continue;
      arg = arg.slice(DISABLED_COMMANDS_FLAG.length + 1);
    }
    if (!collecting) continue;
    for (const value of arg.split(",")) {
      const name = value.trim().toLowerCase();
      if (Object.hasOwn(commands, name)) disabled.add(name);
    }
  }
  return [...disabled];
}

/** Only catalog settings and catalog command names cross into the command worker. */
export function qwenCommandEnvironment(env: readonly string[] | null, argv: readonly string[]): string[] | null {
  const settings = env?.filter((entry) => /^(?:QWEN_HOME|QWEN_DISABLED_SLASH_COMMANDS|QWEN_CODE_SYSTEM_SETTINGS_PATH|QWEN_CODE_SYSTEM_DEFAULTS_PATH)=/u.test(entry)) ?? null;
  const disabled = disabledCommandFlags(argv);
  if (disabled.length === 0) return settings;
  const prefix = `${DISABLED_COMMANDS_ENV}=`;
  const fromEnv = environValue(settings, DISABLED_COMMANDS_ENV);
  return [...(settings ?? []).filter((entry) => !entry.startsWith(prefix)), prefix + [fromEnv, ...disabled].filter(Boolean).join(",")];
}

function systemSettingsPath(): string {
  if (process.platform === "darwin") return "/Library/Application Support/QwenCode/settings.json";
  if (process.platform === "win32") return "C:\\ProgramData\\qwen-code\\settings.json";
  return "/etc/qwen-code/settings.json";
}

function disabledCommandsInConfig(path: string): string[] {
  try {
    const config = plainObject(parseJsonc(readConfigText(path)));
    const disabled = plainObject(config.slashCommands).disabled;
    return Array.isArray(disabled) ? disabled.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export const source: AgentCommandSource = {
  builtins: [],
  discover({ home, cwd, env, serverEnv = process.env, version }) {
    const envValue = (name: string) => environValue(env, name) ?? serverEnv[name];
    const config = (name: string, fallback: string) => {
      const path = envValue(name)?.trim();
      if (!path) return fallback;
      const expanded = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
      return isAbsolute(expanded) ? expanded : cwd ? resolve(cwd, expanded) : fallback;
    };
    const user = config("QWEN_HOME", join(home, ".qwen"));
    const system = config("QWEN_CODE_SYSTEM_SETTINGS_PATH", systemSettingsPath());
    const paths = [system, config("QWEN_CODE_SYSTEM_DEFAULTS_PATH", join(dirname(system), "system-defaults.json")), join(user, "settings.json")];
    if (cwd) paths.push(join(cwd, ".qwen", "settings.json"));

    const disabled = new Set([
      ...(envValue(DISABLED_COMMANDS_ENV) ?? "").split(","),
      ...paths.flatMap(disabledCommandsInConfig),
    ].map((name) => name.trim().toLowerCase()));

    return Object.entries(commands).filter(([name]) => !disabled.has(name)).map(([name, command]) => ({
      ...command,
      name,
      source: "builtin",
      provenance: { transport: "static", verified: /^0\.32(?:\.|$)/.test(version ?? "") },
    }));
  },
};
