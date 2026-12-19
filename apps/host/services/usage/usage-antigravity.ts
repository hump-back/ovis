import { statSync } from "node:fs";
import { join } from "node:path";
import { meetsMinVersion, parseVersion } from "../../../../packages/protocol/agent-catalog.ts";
import { antigravityAuthMode } from "../../panes/agent-catalog-detect.ts";
import type { UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { type UsageContext, type UsageProvider, UsageFailed, record, text, number, percent, parseJson, readText, isoTime } from "./usage-read.ts";

// ---- Antigravity (Google's Gemini and third-party model quota): its own CLI's `/usage` ----
// Antigravity's terms let other software run its unmodified CLI, not use its sign-in outside it
// (https://antigravity.google/docs/faq): its token file and keyring item are never read, nor its quota service asked.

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

export async function antigravityUsesApiKey(ctx: UsageContext): Promise<boolean> {
  return await antigravityAuthMode(ctx.home, ctx.env["ANTIGRAVITY_APP_DATA_DIR"]) === "gemini-api-key";
}

const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";
const ANTIGRAVITY_VERSION_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_USAGE_TIMEOUT_MS = 23_000;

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
  if (record(parsed)["status"] !== "SUCCESS" || version === null || !meetsMinVersion(version, "1.6.1")
    || await antigravityUsesApiKey(ctx)) return { parsed, email: null };
  const status = await ctx.run(["agy", "login", "--status"], 2_000).catch(() => null);
  const email = /^Signed in as ([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+) \(Google OAuth\)\.$/.exec(status?.trim() ?? "")?.[1];
  return { parsed, email: email && email.length <= 254 ? email : null };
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

// Keep each CLI profile's in-flight read and failure history separate. Only
// recognize the explicit local wrapper, never paths supplied by a client.
const proContexts = new WeakMap<UsageContext, UsageContext>();
function proContext(ctx: UsageContext): UsageContext {
  const existing = proContexts.get(ctx);
  if (existing) return existing;
  const pro: UsageContext = {
    ...ctx,
    home: join(ctx.home, ".agy-homes", "pro"),
    env: { ...ctx.env, ANTIGRAVITY_APP_DATA_DIR: undefined },
    run: (args, timeout, signal) => ctx.run(["agy-pro", ...args.slice(1)], timeout, signal),
  };
  proContexts.set(ctx, pro);
  return pro;
}

export const antigravity: UsageProvider = {
  id: "antigravity",
  // the CLI holds its sign-in: one place stands for it where the CLI keeps its data (only that the folder exists is
  // looked at), named by no account, its token a constant and never a credential. One set to a Gemini API key never
  // asks (UsageService.collect)
  async signIns(ctx) {
    const exists = (path: string) => {
      try { return statSync(path).isDirectory(); } catch { return false; }
    };
    const custom = ctx.env["ANTIGRAVITY_APP_DATA_DIR"];
    const pro = !custom && ctx.platform === "linux" && exists(join(ctx.home, ".agy-homes", "pro", ".gemini", "antigravity-cli"))
      && ctx.has("agy-pro") && !(await antigravityUsesApiKey(proContext(ctx)));
    const found = [];
    if (exists(custom || join(ctx.home, ".gemini", "antigravity-cli"))) {
      found.push({ source: "cli", token: "agy-cli", expiresAt: null,
        ...(pro ? { account: { id: "cli", label: "agy", localOnly: true as const } } : {}) });
    }
    if (pro) found.push({ source: "cli-pro", token: "agy-cli-pro", expiresAt: null,
      account: { id: "cli-pro", label: "agy-pro", localOnly: true as const } });
    return found;
  },
  async read(parent, signIn) {
    const ctx = signIn.token === "agy-cli-pro" ? proContext(parent) : parent;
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
    // Quota groups do not identify a subscription. Only use host-confirmed email mappings.
    const dir = parent.env["OVIS_STATE_DIR"] || join(parent.home, ".config", "ovis");
    const tier = record(parseJson(readText(join(dir, "antigravity-plans.json"))))[email.toLowerCase()];
    const plan = typeof tier === "string" && ["ultra", "pro", "plus", "free", "enterprise"].includes(tier) ? tier : null;
    return { plan, windows, account: { id: signIn.account?.id ?? "cli", label: email, localOnly: true as const } };
  },
  forget(ctx) {
    proContexts.delete(ctx);
    antigravityMisses.delete(ctx);
  },
};
