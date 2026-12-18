import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_BUNDLE_ID, NOTIFICATIONS_BUNDLE_ID, isEditable, isLive, marketingVersion, nextBuildNumber, openSubmission, otherItems, pickProfile, type Profile, shippedSince, type VersionState, versionRecord, whatsNew } from "./app-store-connect.ts";
import { exportOptions, manualSigning } from "./ios-manual-signing.ts";
import { root } from "./shell-workflow-rules.ts";

const profile = (overrides: Partial<Profile>): Profile => ({ name: "Ovis", uuid: "u", content: "", expires: "2027-01-01T00:00:00.000+00:00", bundleId: APP_BUNDLE_ID, serials: ["5A1B"], ...overrides });

describe("app-store-connect.ts", () => {
  test("picks the newest App Store profile of the bundle that holds the certificate, whatever the serial's leading zeros or case", () => {
    const profiles = [
      profile({ name: "old", expires: "2026-12-31T00:00:00.000+00:00" }),
      profile({ name: "new", expires: "2027-06-01T00:00:00.000+00:00" }),
      profile({ name: "other certificate", expires: "2028-01-01T00:00:00.000+00:00", serials: ["99"] }),
      profile({ name: "extension", bundleId: NOTIFICATIONS_BUNDLE_ID }),
    ];
    expect(pickProfile(profiles, APP_BUNDLE_ID, "005a1b").name).toBe("new");
    expect(pickProfile(profiles, NOTIFICATIONS_BUNDLE_ID, "5A1B").name).toBe("extension");
    expect(() => pickProfile(profiles, NOTIFICATIONS_BUNDLE_ID, "77")).toThrow("No active IOS_APP_STORE profile for sh.ovis.app.notifications");
  });

  test("numbers the build one above the highest numeric build uploaded", () => {
    expect(nextBuildNumber(["9", "17", "16", "1.0"])).toBe(18);
    expect(nextBuildNumber([])).toBe(1);
  });

  test("tells a live version, and the versions that can still take a build", () => {
    expect([{ appStoreState: "READY_FOR_SALE" }, { appVersionState: "READY_FOR_DISTRIBUTION" }, { appVersionState: "PREPARE_FOR_SUBMISSION" }].map((state) => isLive({ id: "1", versionString: "1.0.8", ...state }))).toEqual([true, true, false]);
    expect(["PREPARE_FOR_SUBMISSION", "REJECTED", "READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "READY_FOR_DISTRIBUTION"].map((appVersionState) => isEditable({ id: "1", versionString: "1.0.8", appVersionState }))).toEqual([true, true, true, false, false, false]);
  });

  const state = (versionString: string, appVersionState: string, id = versionString): VersionState => ({ id, versionString, appVersionState });
  const LIVE = state("1.0.8", "READY_FOR_DISTRIBUTION");
  const OLD = [state("1.0.7", "REPLACED_WITH_NEW_VERSION"), state("1.0", "REPLACED_WITH_NEW_VERSION")];

  test("raises the project's version past every version of its X.Y that can no longer take a build", () => {
    expect(marketingVersion("", "1.0.8", [LIVE, ...OLD])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.12", [LIVE, ...OLD])).toBe("1.0.12");
    expect(marketingVersion("", "1.0.8", [])).toBe("1.0.8");
    // a version still being prepared takes the build; one in review or waiting for release does not
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "REJECTED")])).toBe("1.0.9");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "WAITING_FOR_REVIEW")])).toBe("1.0.10");
    expect(marketingVersion("", "1.0.8", [LIVE, state("1.0.9", "PENDING_DEVELOPER_RELEASE")])).toBe("1.0.10");
    // another X.Y moves nothing, and a live version above it stops the run
    expect(marketingVersion("", "1.1.0", [LIVE])).toBe("1.1.0");
    expect(() => marketingVersion("", "1.0.8", [state("1.1.0", "READY_FOR_DISTRIBUTION")])).toThrow("Version 1.0.8 (the project's 1.0.8, raised) is not above 1.1.0, the version on the App Store");
  });

  test("takes a version input only above the live version", () => {
    expect(marketingVersion("1.0.10", "1.0.8", [LIVE, ...OLD])).toBe("1.0.10");
    expect(marketingVersion("1.0.9", "1.0.8", [LIVE, state("1.0.9", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.9");
    expect(() => marketingVersion("1.0.8", "1.0.8", [LIVE])).toThrow("Version 1.0.8 is not above 1.0.8, the version on the App Store: pass a higher version input, or none");
    expect(() => marketingVersion("1.0.7", "1.0.8", [LIVE, ...OLD])).toThrow("is not above 1.0.8");
    expect(marketingVersion("1.0.7", "1.0.8", [state("1.0.7", "PREPARE_FOR_SUBMISSION")])).toBe("1.0.7");
  });

  test("ships into the version's own record while it takes a build, never into another version's", () => {
    const draft = state("1.0.9", "PREPARE_FOR_SUBMISSION", "draft");
    expect(versionRecord([LIVE, ...OLD], "1.0.9")).toBeUndefined();
    expect(versionRecord([LIVE, draft], "1.0.9")).toBe(draft);
    expect(() => versionRecord([LIVE, state("1.0.9", "WAITING_FOR_REVIEW")], "1.0.9")).toThrow("Version 1.0.9 is WAITING_FOR_REVIEW on App Store Connect, so it takes no new build");
    expect(() => versionRecord([LIVE, state("1.1.0", "PREPARE_FOR_SUBMISSION")], "1.0.9")).toThrow("App Store Connect holds version 1.1.0 (PREPARE_FOR_SUBMISSION), so it cannot add 1.0.9");
    // Apple adds no version while another is on its way to release: refused before anything is built
    for (const flying of ["WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_DISTRIBUTION"]) {
      expect(() => versionRecord([LIVE, state("1.0.9", flying)], marketingVersion("", "1.0.8", [LIVE, state("1.0.9", flying)]))).toThrow(`Version 1.0.9 is ${flying} on App Store Connect, and Apple adds 1.0.10 only once it is released`);
    }
    expect(versionRecord([LIVE, state("1.0.7", "REPLACED_WITH_NEW_VERSION")], "1.0.9")).toBeUndefined();
  });

  test("tells a tag that has shipped: a version out or on its way holds a build uploaded after the tag's release", () => {
    const published = "2026-12-18T10:00:00Z";
    const built = (versionString: string, appVersionState: string, buildUploaded: string): VersionState => ({ ...state(versionString, appVersionState), buildUploaded });
    expect(shippedSince([built("1.0.8", "READY_FOR_DISTRIBUTION", "2026-12-17T09:00:00-08:00")], published)).toBeUndefined();
    expect(shippedSince([built("1.0.9", "READY_FOR_DISTRIBUTION", "2026-12-18T03:30:00-08:00")], published)?.versionString).toBe("1.0.9");
    expect(shippedSince([built("1.0.9", "WAITING_FOR_REVIEW", "2026-12-18T10:40:00Z")], published)?.versionString).toBe("1.0.9");
    // a build still being prepared, or one with no version, has not shipped
    expect(shippedSince([built("1.0.9", "PREPARE_FOR_SUBMISSION", "2026-12-18T10:40:00Z"), state("1.0.8", "READY_FOR_DISTRIBUTION")], published)).toBeUndefined();
    expect(shippedSince([built("1.0.9", "READY_FOR_DISTRIBUTION", "2026-12-18T10:40:00Z")], "")).toBeUndefined();
  });

  test("goes into an open review submission only while it is a draft holding nothing but this version", () => {
    const draft = (items: (string | undefined)[]) => ({ id: "s1", state: "READY_FOR_REVIEW", items });
    expect(openSubmission([], "v9", "1.0.9")).toBeUndefined();
    expect(openSubmission([draft([])], undefined, "1.0.9")?.id).toBe("s1");
    expect(openSubmission([draft(["v9"])], "v9", "1.0.9")?.id).toBe("s1");
    expect(() => openSubmission([draft(["v9", undefined])], "v9", "1.0.9")).toThrow("The open review submission s1 on App Store Connect holds 1 item(s) besides version 1.0.9");
    // a rejected version's submission waits for a person; one in review waits for App Review
    expect(() => openSubmission([draft([]), { id: "s0", state: "UNRESOLVED_ISSUES", items: [] }], "v9", "1.0.9")).toThrow("App Review left issues on review submission s0: answer them and resubmit, or cancel that submission, in App Store Connect, then re-run");
    expect(() => openSubmission([{ id: "s0", state: "WAITING_FOR_REVIEW", items: [] }], undefined, "1.0.9")).toThrow("Review submission s0 is WAITING_FOR_REVIEW on App Store Connect: wait for App Review to finish it, then re-run");
  });

  test("submits an open review submission only when it holds nothing but this version", () => {
    expect(otherItems([], "v9")).toBe(0);
    expect(otherItems(["v9"], "v9")).toBe(0);
    expect(otherItems(["v9", undefined], "v9")).toBe(1);
    expect(otherItems(["v8"], "v9")).toBe(1);
    // a version not created yet is in no submission, so every item there is another one
    expect(otherItems(["v8", undefined], undefined)).toBe(2);
  });

  test("gives Korean localizations the Korean notes and every other one the English notes", () => {
    const notes = { en: "Fixes.", ko: "수정." };
    expect(["en-US", "ko", "ko-KR", "ja"].map((locale) => whatsNew(locale, notes))).toEqual(["Fixes.", "수정.", "수정.", "Fixes."]);
  });
});

describe("ios-manual-signing.ts", () => {
  const signing = { teamId: "5987KT43TJ", profiles: { [APP_BUNDLE_ID]: "Ovis App Store", [NOTIFICATIONS_BUNDLE_ID]: "Ovis \"Push\" Store" } };
  const project = readFileSync(join(root, "apps/mobile/ios/App/App.xcodeproj/project.pbxproj"), "utf8");

  test("signs by hand only the Release configurations of App and OvisNotifications in the real project", () => {
    const { pbxproj, configs } = manualSigning(project, signing);
    expect(configs).toEqual({ [APP_BUNDLE_ID]: "504EC3181FED79650016851F", [NOTIFICATIONS_BUNDLE_ID]: "A67F098E31CE4D459B240019" });
    expect(pbxproj.match(/CODE_SIGN_STYLE = Manual;/g)).toHaveLength(2);
    expect(pbxproj.match(/CODE_SIGN_STYLE = Automatic;/g)).toHaveLength(2);
    expect(pbxproj).toContain('\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "Ovis \\"Push\\" Store";\n');
    expect(pbxproj).toContain('\t\t\t\tCODE_SIGN_IDENTITY = "Apple Distribution";\n\t\t\t\tDEVELOPMENT_TEAM = 5987KT43TJ;\n');
    expect(manualSigning(pbxproj, signing).pbxproj).toBe(pbxproj);
  });

  test("refuses a project without exactly one Release configuration for a bundle", () => {
    expect(() => manualSigning(project, { teamId: "5987KT43TJ", profiles: { "sh.ovis.other": "x" } })).toThrow("Expected one Release build configuration for sh.ovis.other, found 0");
  });

  test("exports for an App Store Connect upload, signed by hand with each bundle's profile", () => {
    const plist = exportOptions(signing);
    const unescape = (value: string): string => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    const [before, profiles, after] = plist.split(/<key>provisioningProfiles<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
    const entries = (xml: string) => Object.fromEntries([...xml.matchAll(/<key>([^<]*)<\/key>\s*(?:<string>([^<]*)<\/string>|<(true|false)\/>)/g)].map((match) => [unescape(match[1]!), match[3] ? match[3] === "true" : unescape(match[2]!)]));
    expect(entries(`${before}${after}`)).toEqual({
      destination: "upload",
      manageAppVersionAndBuildNumber: false,
      method: "app-store-connect",
      signingCertificate: "Apple Distribution",
      signingStyle: "manual",
      teamID: "5987KT43TJ",
    });
    expect(entries(profiles!)).toEqual(signing.profiles);
  });
});
