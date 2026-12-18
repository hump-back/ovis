import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkVersionCode, commitRefusal, gradleVersionName, javaProperties, MAX_VERSION_CODE, nextVersionCode, playVersions, releasedTag, setGradleVersion, trackRelease } from "./google-play.ts";
import { root } from "./shell-workflow-rules.ts";
import { type GitHubRelease, newestRelease, nextPatch, requireNewestRelease, StoreApiError } from "./store-api.ts";

const GRADLE = readFileSync(join(root, "apps/mobile/android/app/build.gradle"), "utf8");

describe("google-play.ts", () => {
  test("takes every version code on any track or among the uploaded bundles, and the names release names carry", () => {
    const tracks = [
      { track: "production", releases: [{ name: "13 (1.0.5)", versionCodes: ["13"] }] },
      { track: "internal", releases: [{ name: "21 (1.0.13)", versionCodes: ["21"] }, { versionCodes: ["20"] }, { name: "19 (1.0.12) v0.5.17", versionCodes: ["19"] }] },
      { track: "beta" },
    ];
    const found = playVersions(tracks, [22]);
    expect(found.codes.sort((a, b) => a - b)).toEqual([13, 19, 20, 21, 22]);
    expect(found.names).toEqual(["1.0.5", "1.0.13", "1.0.12"]);
    expect(nextVersionCode(found.codes)).toBe(23);
    expect(nextVersionCode([])).toBe(1);
  });

  test("raises the patch of the tag's versionName past the highest patch of its X.Y that Play has, never into a gap", () => {
    expect(nextPatch("1.0.13", [])).toBe("1.0.13");
    expect(nextPatch("1.0.13", ["1.0.13", "1.0.14", "1.0.16"])).toBe("1.0.17");
    expect(nextPatch("1.0.20", ["1.0.13", "1.0.16"])).toBe("1.0.20");
    expect(nextPatch("1.0.13", ["1.1.0", "2.0.4", "0.9.30"])).toBe("1.0.13");
    expect(nextPatch("1.0.13", ["1.0", "1.0.12"])).toBe("1.0.13");
    expect(nextPatch("1.0", ["1.0.3"])).toBe("1.0.4");
    expect(() => nextPatch("1.0.x", [])).toThrow("is not an X.Y.Z version");
  });

  test("takes a versionCode only up to Play's cap, unused, and above every code on the target track", () => {
    const tracks = [
      { track: "production", releases: [{ name: "13 (1.0.5)", versionCodes: ["13"] }] },
      { track: "internal", releases: [{ name: "21 (1.0.13)", versionCodes: ["21"] }] },
    ];
    const codes = playVersions(tracks, [22]).codes;
    expect(() => checkVersionCode(23, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(MAX_VERSION_CODE, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(MAX_VERSION_CODE + 1, codes, tracks, "production")).toThrow("is not between 1 and 2100000000");
    expect(() => checkVersionCode(0, codes, tracks, "production")).toThrow("is not between 1 and 2100000000");
    expect(() => checkVersionCode(21, codes, tracks, "production")).toThrow("versionCode 21 is already on Google Play");
    expect(() => checkVersionCode(12, codes, tracks, "production")).toThrow("versionCode 12 is not above 13, the highest on the production track");
    expect(() => checkVersionCode(14, codes, tracks, "production")).not.toThrow();
    expect(() => checkVersionCode(14, codes, tracks, "internal")).toThrow("versionCode 14 is not above 21, the highest on the internal track");
    expect(() => checkVersionCode(1, [], [], "internal")).not.toThrow();
  });

  test("writes upload properties that java.util.Properties reads back exactly, leading space and all", () => {
    const values = { storeFile: "/tmp/a b/upload.jks", storePassword: " p\\a=s:s#!\tword ", keyAlias: "ключ", keyPassword: "x\ny😀" };
    const text = javaProperties(values);
    expect(text).toBe("storeFile=/tmp/a b/upload.jks\nstorePassword=\\ p\\\\a\\=s\\:s\\#\\!\\tword \nkeyAlias=\\u043A\\u043B\\u044E\\u0447\nkeyPassword=x\\ny\\uD83D\\uDE00\n");
    expect(/^[\x20-\x7e\n]*$/.test(text)).toBe(true);
    // java.util.Properties.load: the value starts after "=" and any whitespace, and a backslash escapes the next character
    const load = (file: string): Record<string, string> => Object.fromEntries(file.split("\n").filter(Boolean).map((line) => {
      const [key, raw] = [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).replace(/^[ \t\f]+/, "")];
      const value = raw.replace(/\\(u[0-9A-Fa-f]{4}|.)/g, (_, escaped: string) => escaped.length === 5 ? String.fromCharCode(parseInt(escaped.slice(1), 16)) : ({ t: "\t", n: "\n", r: "\r", f: "\f" } as Record<string, string>)[escaped] ?? escaped);
      return [key, value];
    }));
    expect(load(text)).toEqual(values);
  });

  test("ships a tag only while it is the newest published release, asked again by each job that changes a store", async () => {
    const release = (tag_name: string, more: Partial<GitHubRelease> = {}): GitHubRelease => ({ tag_name, draft: false, prerelease: false, published_at: "2026-12-18T10:00:00Z", ...more });
    const list = [release("remote-v62"), release("v0.6.0", { draft: true }), release("v0.5.20", { prerelease: true }), release("v0.5.19"), release("v0.5.9"), release("v0.5.18")];
    expect(newestRelease(list)?.tag_name).toBe("v0.5.19");
    expect(newestRelease([])).toBeUndefined();

    const [fetch, repository, token] = [globalThis.fetch, process.env["GITHUB_REPOSITORY"], process.env["GH_TOKEN"]];
    const asked: { url: string; auth: string | null }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      return new Response(JSON.stringify(list));
    }) as typeof globalThis.fetch;
    process.env["GITHUB_REPOSITORY"] = "ovis-sh/ovis";
    process.env["GH_TOKEN"] = "job-token";
    try {
      expect((await requireNewestRelease("v0.5.19")).tag_name).toBe("v0.5.19");
      // a failed job of v0.5.18 re-run after v0.5.19 came out
      await expect(requireNewestRelease("v0.5.18")).rejects.toThrow("v0.5.18 is not the newest release (v0.5.19): its store build would replace that one's");
      expect(asked[0]).toEqual({ url: "https://api.github.com/repos/ovis-sh/ovis/releases?per_page=100", auth: "Bearer job-token" });
    } finally {
      globalThis.fetch = fetch;
      for (const [name, value] of [["GITHUB_REPOSITORY", repository], ["GH_TOKEN", token]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("names Play's refusal to send a release for review while the Console holds changes to send by hand", () => {
    const refused = new StoreApiError(400, "POST /androidpublisher/v3/applications/sh.ovis.app/edits/1:commit", '{"error":{"code":400,"message":"Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.","status":"INVALID_ARGUMENT"}}');
    expect(commitRefusal(refused)).toContain("send those changes for review or save them for later, then re-run this job");
    expect(commitRefusal(new StoreApiError(400, "POST /edits/1:commit", '{"error":{"message":"APK specifies a version code that has already been used."}}'))).toBeUndefined();
    expect(commitRefusal(new StoreApiError(500, "POST /edits/1:commit", "changesNotSentForReview"))).toBeUndefined();
    expect(commitRefusal(new Error("changesNotSentForReview"))).toBeUndefined();
  });

  test("rewrites only defaultConfig's versionCode and versionName of the app's build.gradle", () => {
    const edited = setGradleVersion(GRADLE, 42, "1.2.3");
    expect(edited).toContain("        versionCode 42\n        versionName \"1.2.3\"\n");
    expect(gradleVersionName(edited)).toBe("1.2.3");
    expect(edited.split("\n").filter((line, at) => line !== GRADLE.split("\n")[at])).toEqual(["        versionCode 42", "        versionName \"1.2.3\""]);
    expect(() => setGradleVersion(GRADLE.replace(/^\s*versionCode \d+$/m, ""), 42, "1.2.3")).toThrow("0 versionCode lines");
  });

  test("refuses a release tag already released on the target track, which the release name carries last", () => {
    const tracks = [
      { track: "production", releases: [{ name: "22 (1.0.14) v0.5.18", versionCodes: ["22"] }, { name: "21 (1.0.13)" }] },
      { track: "internal", releases: [{ name: "23 (1.0.15) v0.5.19", versionCodes: ["23"] }] },
    ];
    expect(releasedTag(tracks, "production", "v0.5.18")).toBe("22 (1.0.14) v0.5.18");
    expect(releasedTag(tracks, "production", "v0.5.19")).toBeUndefined();
    expect(releasedTag(tracks, "internal", "v0.5.19")).toBe("23 (1.0.15) v0.5.19");
    expect(releasedTag(tracks, "production", "v0.5.1")).toBeUndefined();
    expect(releasedTag([], "production", "v0.5.18")).toBeUndefined();
  });

  test("releases one completed version code with English and Korean notes, named as Play Console names it plus the tag", () => {
    expect(trackRelease(42, "1.2.3", "v0.5.18", { en: "Fixes.", ko: "수정." })).toEqual({
      name: "42 (1.2.3) v0.5.18",
      versionCodes: ["42"],
      status: "completed",
      releaseNotes: [{ language: "en-US", text: "Fixes." }, { language: "ko-KR", text: "수정." }],
    });
  });
});
