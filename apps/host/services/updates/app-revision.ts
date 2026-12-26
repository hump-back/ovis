import { version as packaged } from "../../../../package.json";
import { REVISION } from "../../../../packages/protocol/update.ts";
import { stampedVersion } from "../../platform/build-version.ts";
import { ASSETS } from "../../platform/entries.ts";

/**
 * The commit this app's own server build is, where that can be told: OVIS_REVISION where a supervisor runs a release of
 * it. Undefined anywhere else (a checkout run by hand may have rebuilt dist/ apart from the server it runs).
 */
export function buildRevision(env: Record<string, string | undefined> = process.env): string | undefined {
  const named = env["OVIS_REVISION"];
  return named && REVISION.test(named) ? named : undefined;
}

/**
 * This server's own version, as the page it serves says it (Settings > About): the version its build stamped (a beta
 * tag's, where package.json still names the release before it), else package.json's (embedded in the compiled binary).
 */
export function buildVersion(root = ASSETS): string {
  return stampedVersion(root) ?? packaged;
}

/** what they were when this server started: a dist/ rebuilt since is not the server that runs */
const atStart = buildRevision();
const versionAtStart = buildVersion();
export const appBuild = { revision: (): string | undefined => atStart, version: (): string => versionAtStart };
