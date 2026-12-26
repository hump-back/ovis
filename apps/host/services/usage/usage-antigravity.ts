import { realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { meetsMinVersion, parseVersion } from "../../../../packages/protocol/agent-catalog.ts";
import { antigravityAuthMode } from "../../panes/agent-catalog-detect.ts";
import type { UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { type UsageContext, type UsageProvider, UsageFailed, siblingDirs, record, text, number, percent, parseJson, readText, isoTime } from "./usage-read.ts";

// ---- Antigravity (Google's Gemini and third-party model quota): its own CLI's `/usage` ----
// Antigravity's terms let other software run its unmodified CLI, not use its sign-in outside it
// (https://antigravity.google/docs/faq): its token file and keyring item are never read, nor its quota service asked.
// The account's email is what the same CLI prints for `agy login --status`.

const ANTIGRAVITY_BUCKETS: Record<string, { kind: UsageWindow["kind"]; scope: string | null }> = {
  "gemini-5h": { kind: "session", scope: null },
  "gemini-weekly": { kind: "week", scope: null },
  "3p-5h": { kind: "session", scope: "Other models" },
  "3p-weekly": { kind: "week", scope: "Other models" },
};

/** The span a bucket the table does not list names at the end of its id or in its window (`claude-opus-weekly`, `5h`). */
function antigravitySpan(named: string | null): UsageWindow["kind"] | null {
  const span = /(?:^|[-_ ])(5h|daily|day|weekly|week|monthly|month)$/i.exec(named ?? "")?.[1]?.toLowerCase();
  return span === "5h" ? "session" : span === "daily" || span === "day" ? "day" : span === "weekly" || span === "week" ? "week" : span ? "month" : null;
}

function antigravityWindows(groups: unknown): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const buckets = record(group)["buckets"];
    for (const bucket of Array.isArray(buckets) ? buckets : []) {
      const value = record(bucket);
      const id = text(value["bucketId"] ?? value["id"]);
      // a bucket of its own (a model's quota): its span from its id or window, its name as the CLI shows it
      const kind = ANTIGRAVITY_BUCKETS[id ?? ""] ? null : antigravitySpan(text(value["window"])) ?? antigravitySpan(id);
      const shape = ANTIGRAVITY_BUCKETS[id ?? ""]
        ?? (kind === null ? undefined : { kind, scope: text(value["displayName"] ?? value["display_name"]) ?? text(record(group)["displayName"] ?? record(group)["display_name"]) ?? id });
      const remaining = number(value["remainingFraction"] ?? value["remaining_fraction"]);
      // Missing fractions are unknown, not exhausted; bucket names do not state a start time.
      if (shape && remaining !== null) windows.push({ ...shape, used_percent: percent((1 - remaining) * 100), resets_at: isoTime(value["resetTime"] ?? value["reset_time"]), starts_at: null });
    }
  }
  return windows;
}

async function antigravityUsesApiKey(ctx: UsageContext): Promise<boolean> {
  return await antigravityAuthMode(ctx.home, ctx.env["ANTIGRAVITY_APP_DATA_DIR"]) === "gemini-api-key";
}

const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";
const ANTIGRAVITY_VERSION_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_USAGE_TIMEOUT_MS = 23_000;
const ANTIGRAVITY_STATUS_MIN_VERSION = "1.6.1";
const ANTIGRAVITY_STATUS_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_SIGNED_IN = /^Signed in as ([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+) \(Google OAuth\)\.$/;
const EMAIL_MAX_LENGTH = 254;

async function runAntigravityUsage(ctx: UsageContext) {
  const reported = await ctx.run(["agy", "--version"], ANTIGRAVITY_VERSION_TIMEOUT_MS);
  // switched to a Gemini API key while the version was read: no quota to ask for
  if (await antigravityUsesApiKey(ctx)) return null;
  const version = reported === null ? null : parseVersion(reported);
  // Choose before asking for quota: either version gets one read, even when signed out or timed out.
  const argv = version !== null && meetsMinVersion(version, ANTIGRAVITY_USAGE_MIN_VERSION)
    ? ["agy", "usage", "--json"]
    : ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"];
  const parsed = parseJson(await ctx.run(argv, ANTIGRAVITY_USAGE_TIMEOUT_MS));
  // Only ask a CLI known to support non-interactive status, after a successful quota read.
  if (record(parsed)["status"] !== "SUCCESS" || version === null || !meetsMinVersion(version, ANTIGRAVITY_STATUS_MIN_VERSION)
    || await antigravityUsesApiKey(ctx)) return { parsed, email: null };
  const status = await ctx.run(["agy", "login", "--status"], ANTIGRAVITY_STATUS_TIMEOUT_MS).catch(() => null);
  const email = ANTIGRAVITY_SIGNED_IN.exec(status?.trim() ?? "")?.[1];
  return { parsed, email: email && email.length <= EMAIL_MAX_LENGTH ? email : null };
}

/** The usage read in flight for a context, including the version check, is shared between reports. */
const antigravityRuns = new WeakMap<UsageContext, ReturnType<typeof runAntigravityUsage>>();
/**
 * Per context, the `/usage` runs in a row that gave no answer since the last that gave numbers; absent until one does,
 * and again after a signed-out answer, a lookup anew (UsageService.invalidate) or too many such runs. Only while it is
 * present is a run with no answer a failure that keeps the last numbers, rather than nothing to show.
 */
const antigravityMisses = new WeakMap<UsageContext, number>();
const ANTIGRAVITY_MISSES_KEPT = 3;

const profileContexts = new WeakMap<UsageContext, Map<string, UsageContext>>();

function profileContext(parent: UsageContext, home: string): UsageContext {
  let profiles = profileContexts.get(parent);
  if (!profiles) profileContexts.set(parent, profiles = new Map());
  const existing = profiles.get(home);
  if (existing) return existing;
  const env = {
    HOME: home,
    ...(parent.platform === "win32" ? { USERPROFILE: home } : {}),
    ANTIGRAVITY_APP_DATA_DIR: join(home, ".gemini", "antigravity-cli"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
  const profile: UsageContext = {
    ...parent,
    home,
    env: { ...parent.env, ...env },
    run: (argv, timeoutMs, signal) => parent.run(argv, timeoutMs, signal, env),
  };
  profiles.set(home, profile);
  return profile;
}

export const antigravity: UsageProvider = {
  id: "antigravity",
  async signIns(ctx) {
    const homes = siblingDirs(join(ctx.home, ".agy-homes"), "");
    const profiles = [ctx, ...homes.map((home) => profileContext(ctx, home))];
    const seen = new Set<string>();
    const signIns = await Promise.all(profiles.map(async (profile) => {
      const dataDir = profile.env["ANTIGRAVITY_APP_DATA_DIR"] || join(profile.home, ".gemini", "antigravity-cli");
      try {
        const directory = realpathSync(dataDir);
        if (!statSync(directory).isDirectory() || seen.has(directory)) return null;
        seen.add(directory);
      } catch { return null; }
      if (await antigravityUsesApiKey(profile)) {
        antigravityMisses.delete(profile);
        return null;
      }
      const alternate = profile !== ctx;
      const source = alternate ? `cli-profile:${basename(profile.home)}` : "cli";
      // Synthetic holder for a CLI-owned sign-in. The account label comes from login --status.
      return { source, token: `agy-${source}`, expiresAt: null, ...(alternate ? { antigravityHome: profile.home } : {}) };
    }));
    const cached = profileContexts.get(ctx);
    if (cached) {
      const present = new Set(homes);
      for (const home of cached.keys()) if (!present.has(home)) cached.delete(home);
    }
    return signIns.filter((signIn) => signIn !== null);
  },
  async read(parent, signIn) {
    const ctx = signIn.antigravityHome === undefined ? parent : profileContext(parent, signIn.antigravityHome);
    let run = antigravityRuns.get(ctx);
    if (!run) {
      run = runAntigravityUsage(ctx);
      antigravityRuns.set(ctx, run);
      run.then(() => antigravityRuns.delete(ctx), () => antigravityRuns.delete(ctx));
    }
    const result = await run;
    const parsed = result?.parsed ?? null;
    // a mode switched to a Gemini API key meanwhile: whatever the run gave is no longer its
    if (await antigravityUsesApiKey(ctx)) return null;
    // no JSON answer (a CLI that is gone, timed out, signed out with an error exit, or failed): where it gave numbers
    // before, a failed read, which keeps them; elsewhere nothing to show
    if (parsed === null || typeof parsed !== "object") {
      const misses = antigravityMisses.get(ctx);
      if (misses === undefined || misses >= ANTIGRAVITY_MISSES_KEPT) { antigravityMisses.delete(ctx); return null; }
      antigravityMisses.set(ctx, misses + 1);
      throw new UsageFailed("bad_response", "Antigravity CLI usage gave no JSON answer");
    }
    const cli = record(parsed);
    // signed out, or a CLI with no /usage: nothing to show
    const windows = cli["status"] === "SUCCESS" ? antigravityWindows(record(record(cli["command"])["data"])["groups"]) : [];
    if (windows.length === 0) { antigravityMisses.delete(ctx); return null; }
    antigravityMisses.set(ctx, 0);
    const email = result?.email;
    if (!email) return { plan: null, windows };
    // Quota buckets do not identify a subscription. Use the host's confirmed email mapping.
    const dir = parent.env["OVIS_STATE_DIR"] || join(parent.home, ".config", "ovis");
    const tier = record(parseJson(readText(join(dir, "antigravity-plans.json"))))[email.toLowerCase()];
    const plan = typeof tier === "string" && ["ultra", "pro", "plus", "free", "enterprise"].includes(tier) ? tier : null;
    return { plan, windows, account: { id: "cli", label: email, localOnly: true } };
  },
  forget(ctx) {
    antigravityMisses.delete(ctx);
    for (const profile of profileContexts.get(ctx)?.values() ?? []) antigravityMisses.delete(profile);
  },
};
