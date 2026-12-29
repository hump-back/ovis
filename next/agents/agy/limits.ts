import { realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import * as z from "zod/mini";
import type { Limit } from "../../protocol/v1.ts";
import type { Account, Limits } from "../agent.ts";
import { homedir, placeOf, readJson, run } from "../homes.ts";
import { momentOf, Num, numberOf, shareOf } from "../numbers.ts";

// Google lets others run this program as it is, but not use its sign-in (https://antigravity.google/docs/faq): what it
// keeps is never read, and nobody but the program itself is asked.

const Bucket = z.object({ bucketId: z.nullish(z.string()), id: z.nullish(z.string()), window: z.nullish(z.string()), displayName: z.nullish(z.string()), display_name: z.nullish(z.string()), remainingFraction: Num, remaining_fraction: Num, resetTime: Num, reset_time: Num });
const Group = z.object({ displayName: z.nullish(z.string()), display_name: z.nullish(z.string()), buckets: z.nullish(z.array(Bucket)) });
const Usage = z.object({ status: z.string(), command: z.nullish(z.object({ data: z.nullish(z.object({ groups: z.nullish(z.array(Group)) })) })) });

type Span = Limit["windows"][number]["span"];
/** What a bucket is about, by its id; one that is not here says it by its own name. */
const BUCKETS: Readonly<Record<string, readonly [Span, string | null]>> = { "gemini-5h": ["session", null], "gemini-weekly": ["week", null], "3p-5h": ["session", "Other models"], "3p-weekly": ["week", "Other models"] };
const SPANS: Readonly<Record<string, Span>> = { "5h": "session", daily: "day", day: "day", weekly: "week", week: "week", monthly: "month", month: "month" };
const spanIn = (name: string | null | undefined): Span | undefined => SPANS[/(?:^|[-_ ])(5h|daily|day|weekly|week|monthly|month)$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? ""];

const folder = (): string => process.env["ANTIGRAVITY_APP_DATA_DIR"] || join(homedir(), ".gemini", "antigravity-cli");
/** With a key of the Gemini API it has no allowance to tell of. */
const hasOwnKey = async (dir: string): Promise<boolean> => (await readJson(join(dir, "settings.json"), z.object({ modelProvider: z.string() })))?.modelProvider === "gemini";

const primary = placeOf("antigravity", "cli");
async function profiles(): Promise<{ path: string; home: string | null; id: string; usual: boolean }[]> {
  const configured = (process.env["OVIS_AGY_PROFILE_DIRS"] ?? "").split(delimiter).filter(isAbsolute).slice(0, 16);
  const dirs = await Promise.all([folder(), ...configured].map(async (path, i) => {
    const home = i === 0 ? null : dirname(dirname(resolve(path)));
    if (home && resolve(path) !== join(home, ".gemini", "antigravity-cli")) return null;
    const canonical = await realpath(path).catch(() => null);
    return canonical && await stat(canonical).then((info) => info.isDirectory(), () => false) ? { path: canonical, home } : null;
  }));
  const seen = new Set<string>();
  return dirs.flatMap((dir, i) => {
    if (!dir || seen.has(dir.path)) return [];
    const { path, home } = dir;
    seen.add(path);
    return [{ path, home, id: i === 0 ? primary : placeOf("antigravity", path), usual: i === 0 }];
  });
}

/** Keep a transient error in one profile from making another one look signed out. */
const misses = new Map<string, number>();

export const limits: Limits = {
  async accounts() {
    const all = await profiles();
    const current = new Set(all.map(({ path }) => path));
    for (const path of misses.keys()) if (!current.has(path)) misses.delete(path);
    return (await Promise.all(all.map(async ({ path, id, usual }): Promise<Account | null> => await hasOwnKey(path) ? null : {
      ids: usual ? [id, "antigravity:cli"] : [id], name: "Antigravity", workspace: usual ? null : id, here: true,
      key: () => Promise.resolve({ none: "signed_out" }),
    }))).filter((account) => account !== null);
  },

  async read(_ask, account, check) {
    const profile = (await profiles()).find(({ id }) => account.ids.includes(id));
    if (!profile || await hasOwnKey(profile.path)) return null;
    // The CLI can still use the login under HOME when only the data directory
    // changes. Match the launcher for extra profiles in the standard layout.
    const env = { ANTIGRAVITY_APP_DATA_DIR: profile.path, ...profile.home && { [process.platform === "win32" ? "USERPROFILE" : "HOME"]: profile.home } };
    const version = await run(["agy", "--version"], 2_000, { env }).then((text) => /\d+\.\d+\.\d+/.exec(text ?? "")?.[0] ?? "0.0.0"), since = (first: string): boolean => Bun.semver.order(version, first) >= 0;
    check?.();
    const text = await run(since("1.5.22") ? ["agy", "usage", "--json"] : ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"], 23_000, { env });
    // somebody may have turned to a key meanwhile
    if (await hasOwnKey(profile.path)) return null;
    check?.();
    let told: unknown;
    try { told = JSON.parse(text ?? ""); } catch {
      const missed = (misses.get(profile.path) ?? Infinity) + 1;
      misses.set(profile.path, missed);
      if (missed > 3) return null;
      throw new Error("The program did not answer");
    }
    const { data } = Usage.safeParse(told), windows = data?.status !== "SUCCESS" ? [] : (data.command?.data?.groups ?? []).flatMap((group) => (group.buckets ?? []).flatMap((bucket): Limit["windows"] => {
      const id = bucket.bucketId ?? bucket.id ?? "", span = BUCKETS[id]?.[0] ?? spanIn(bucket.window) ?? spanIn(id), left = numberOf(bucket.remainingFraction ?? bucket.remaining_fraction);
      const of = BUCKETS[id] ? BUCKETS[id][1] : bucket.displayName ?? bucket.display_name ?? group.displayName ?? group.display_name ?? id;
      return span && left !== null ? [{ span, of, used: shareOf(100 - left * 100), resets: momentOf(bucket.resetTime ?? bucket.reset_time) }] : [];
    }));
    if (windows.length > 0) misses.set(profile.path, 0);
    else misses.delete(profile.path);
    if (windows.length === 0) return null;
    const name = since("1.6.1") ? /^Signed in as (\S{1,250}@\S+) \(Google OAuth\)\.$/.exec(await run(["agy", "login", "--status"], 2_000, { env }) ?? "")?.[1] : undefined;
    return { plan: null, windows, extra: null, ...name ? { name } : {} };
  },
};
