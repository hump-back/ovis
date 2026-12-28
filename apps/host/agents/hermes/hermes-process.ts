import { isHermesInstalledLauncher, pythonScript } from "../../../../packages/hc/agent-identity.ts";

/**
 * The foreground process is Hermes itself: its own executable, Python running its entry script,
 * or the installer's inline CLI launcher. Other Python code must not take an approval's keys
 * or a Chat message even when its arguments contain a path named Hermes.
 */
export function isHermesForeground(entry: { name?: string | null; argv0?: string | null; argv?: readonly string[] | null }): boolean {
  const named = (value: string) => /(?:^|[\\/])hermes(?:\.exe)?$/u.test(value.toLowerCase());
  const argv = entry.argv ?? [];
  return isHermesInstalledLauncher(argv) || named(argv[0] ?? entry.argv0 ?? entry.name ?? "") || named(pythonScript(argv) ?? "");
}
