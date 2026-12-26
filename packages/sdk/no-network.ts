/**
 * A shell that may not open network connections at all, as an agent's sandbox makes it. A connection fails there before
 * it leaves this PC, so nothing was sent, no wait helps, and whether Ovis runs is not known.
 *
 * This file imports nothing: `ovis status` reads it before packages are installed.
 */

/** Whether an error, or what caused it, has one of these codes. Bun names the code on the error, Node on its cause. */
export function failedWith(error: unknown, codes: ReadonlySet<unknown>): boolean {
  for (let at = error, depth = 0; typeof at === "object" && at !== null && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    if (codes.has((at as { code?: unknown }).code)) return true;
  }
  return false;
}

/** EPERM: seccomp on Linux and seatbelt on macOS. EACCES: Landlock, and a Windows firewall rule. An address where nothing listens gives ECONNREFUSED. */
const BARRED: ReadonlySet<unknown> = new Set(["EPERM", "EACCES"]);
export const connectionBarred = (error: unknown): boolean => failedWith(error, BARRED);

export const NO_NETWORK = "this shell may not open network connections, as in an agent's sandbox";
export const NO_NETWORK_HINT = "Ovis may be running all the same. Run this one command again with approval, outside the sandbox.";
