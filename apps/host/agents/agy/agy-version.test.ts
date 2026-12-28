import { afterEach, expect, it, spyOn } from "bun:test";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { AgentController } from "../../core/agent-controller.ts";
import { SessionManager } from "../../core/session-manager.ts";
import * as herdr from "../../herdr/client.ts";
import { agentDriver } from "../agent-driver.ts";
import { agyRunningVersion } from "./agy-version.ts";

const temp = tempFolders("agy-version-");
const running: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of running.splice(0)) { child.kill(); await child.exited; }
  temp.removeAll();
});

/** the head of a log agy 1.6.2 wrote at its start */
const head = (version: string): string => `I1223 02:45:03.415698       1 resolver.go:115] Model resolved via default
I1223 02:45:03.416053     210 server.go:4028] Starting language server process with pid 114811
I1223 02:45:03.435841     210 server.go:4104] Language server version: ${version}
I1223 02:45:03.435866     210 server.go:1814] Language server will attempt to listen on host localhost
`;

/** A process that writes its standard error to `<folder>/<file>`, as agy does to its log. */
function agy(text: string, file = "log/cli-20261223_024503.log", name = "agy"): { pid: number; name: string } {
  const path = join(temp(), file);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  const log = openSync(path, "a");
  try {
    const child = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: log });
    running.push(child);
    return { pid: child.pid, name };
  } finally { closeSync(log); }
}

const linux = it.skipIf(process.platform !== "linux");

linux("reads the version of the agy in front from the log that process writes", () => {
  const older = agy(head("1.5.32")), newer = agy(head("1.6.2"), undefined, "antigravity");
  expect(agyRunningVersion([older])).toBe("1.5.32");
  expect(agyRunningVersion([{ pid: process.pid, name: "bash" }, newer])).toBe("1.6.2");
});

linux("names no version it was not told", () => {
  expect(agyRunningVersion(undefined)).toBeNull();
  expect(agyRunningVersion([])).toBeNull();
  expect(agyRunningVersion([{ ...agy(head("1.6.2")), name: "vim" }])).toBeNull();
  expect(agyRunningVersion([agy(head("1.6.2")), agy(head("1.6.2"))])).toBeNull();
  expect(agyRunningVersion([agy("I1223 02:45:03.415698       1 resolver.go:115] Model resolved via default\n")])).toBeNull();
  // what a conversation or a tool prints is no line of the log
  expect(agyRunningVersion([agy("the page says: Language server version: 1.6.2\n")])).toBeNull();
  // a standard error of another kind (a terminal, someone's own file) is never opened
  expect(agyRunningVersion([agy(head("1.6.2"), "notes/errors.txt")])).toBeNull();
  expect(agyRunningVersion([{ pid: 2 ** 22 + 1, name: "agy" }])).toBeNull();
});

linux.each([["1.6.2", true], ["1.5.32", true], ["1.7.0", false], [null, false]] as const)("marks a pane's builtins as checked for agy %s: %p", async (version, checked) => {
  const cwd = temp();
  const front = agy(version === null ? "" : head(version));
  using _pane = spyOn(herdr, "paneGet").mockResolvedValue({ pane_id: "p", cwd, agent: "agy" } as Awaited<ReturnType<typeof herdr.paneGet>>);
  using _front = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "p", foreground_processes: [{ ...front, argv: ["agy"], cwd }] } as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  const rows = await new AgentController({}, new SessionManager(() => "one")).paneCommands("p", new AbortController().signal, performance.now());
  const builtins = rows.filter((row) => row.source === "builtin");
  expect(builtins).toHaveLength(31);
  expect(builtins.filter((row) => row.provenance?.verified)).toHaveLength(checked ? 31 : 0);
});

// docs/guide.md names the agents whose versions the usage counts send, and agy is none of them
it("leaves agy's version out of what the usage counts read", () => {
  expect(agentDriver("agy").readVersion).toBeUndefined();
});
