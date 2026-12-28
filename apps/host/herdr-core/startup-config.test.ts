import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { type RuntimeAgents, startCoreConfig, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const noLogin = async () => ({});

const NAMES = ["OVIS_RUNTIME", "HERDR_SOCKET", "HC_SOCKET", "HC_SESSION", "OVIS_HC_ENV"] as const;
const previous = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

/**
 * A server started against a core that says it is hc 0.1.23 (which takes `restore_screen`), the person's saved choice
 * being to keep the last screen. `config` is hc's settings file before the start. Gives the file once the start's own
 * writes are done.
 */
async function afterStart(config: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "ovis-hc-startup-config-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const socket = join(dir, "hc.sock");
  const core = await new FakeHcCore({ version: "0.1.23" }).listen(socket);
  cleanups.push(() => core.close());
  // an hc whose `connect` is a line to the fake core's socket, wherever the environment would name one
  writeFileSync(join(dir, "bridge.ts"), `const socket = await Bun.connect({ unix: ${JSON.stringify(socket)}, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n`);
  const bin = join(dir, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${join(dir, "bridge.ts")}'\n`, { mode: 0o755 });
  const file = join(dir, "config", "herdr-core", "config.toml");
  mkdirSync(join(dir, "config", "herdr-core"), { recursive: true });
  writeFileSync(file, config);
  process.env["OVIS_RUNTIME"] = "herdr-core";
  delete process.env["HC_SOCKET"];
  process.env["HC_SESSION"] = "ovis";
  process.env["OVIS_HC_ENV"] = JSON.stringify({ XDG_CONFIG_HOME: join(dir, "config"), XDG_RUNTIME_DIR: join(dir, "run"), HC_SESSION: "ovis", HC_SOCKET: socket });
  const adapter = await startRuntime(join(dir, "state"), noAgents, async () => ({ bin, version: "0.1.23" }), noLogin);
  if (!adapter) throw new Error("runtime did not start");
  try {
    await startCoreConfig(true);
    return readFileSync(file, "utf8");
  } finally {
    await adapter.stop();
  }
}

it.skipIf(process.platform === "win32")("writes history_mb and the saved restore_screen into hc's settings file", async () => {
  const after = await afterStart("restore_screen = false\n");
  expect(after).toContain("history_mb = 10");
  expect(after).toContain("restore_screen = true");
});
