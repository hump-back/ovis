/**
 * Two other PCs added by their addresses, on the real client: what is typed, attached and queued for one never reaches
 * the other, though both have a pane of the same ID; then a PC's own New workspace and Add a connection's Address tab at
 * a desktop's and a phone's size, light and dark. This PC and the two others are three servers of this process, on a
 * herdr session of the script's own.
 * Usage: bun scripts/machines-browser-qa.ts   (screenshots in evidence/machines)
 */
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { herdrRpc, workspaceCreate } from "../apps/host/herdr/client.ts";
import { createServer, type ServerInstance } from "../apps/host/index.ts";
import { systemUsageContext } from "../apps/host/services/usage/usage-system.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import { type Machine, paneStorageId } from "../packages/protocol/machines.ts";
import { ensureBuiltClient, runClientDir } from "./built-client.ts";
import { openPcMenu, pcHeaderOf } from "./pc-menu.ts";
import { openSettingsPage } from "./settings-page.ts";
import { gotoFirstLoad } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";
import { drawsNoDroplet } from "./draws-no-droplet.ts";
import { privateTestHerdr } from "./test-herdr.ts";

await ensureBuiltClient("machines-browser-qa");
const evidence = join(process.cwd(), "evidence/machines"); mkdirSync(evidence, { recursive: true });
const root = mkdtempSync(join(tmpdir(), "ovis-machines-qa-"));
const servers: ServerInstance[] = [];
let herdr: Awaited<ReturnType<typeof privateTestHerdr>> | undefined;
let browser: Browser | undefined;
let releaseUpload = () => {};
let endPendingProgram = async () => {};
function serve(name: string, token: string): ServerInstance {
  const server = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", stateDir: join(root, name), token, tailscaleOwner: null, registerBridge: false,
    // no provider is asked with the test machine's own sign-ins
    usage: new UsageService({ ...systemUsageContext(), home: root, env: {} }, []) });
  servers.push(server);
  return server;
}
const addressOf = (server: ServerInstance): string => `http://127.0.0.1:${server.port}`;
async function addPc(origin: string, pc: ServerInstance, name: string): Promise<string> {
  const response = await fetch(`${origin}/api/machines/address`, {
    method: "POST", headers: { origin, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    body: JSON.stringify({ address: addressOf(pc), code: pc.context.services.devices.startPairing().code, name }),
  });
  assert.equal(response.status, 201, `${name} was added by its address`);
  return ((await response.json()) as { machine: Machine }).machine.id;
}
try {
  herdr = await privateTestHerdr(join(root, "h"));
  const { socket } = herdr;
  process.env["HERDR_SOCKET"] = socket;
  const paneId = (await workspaceCreate({ cwd: root, label: "ovis-test-machines" }, socket)).root_pane.pane_id;
  const origin = addressOf(serve("this-pc", ""));
  const a = await addPc(origin, serve("pc-a", "qa-token-a"), "QA remote");
  const b = await addPc(origin, serve("pc-b", "qa-token-b"), "QA second PC");
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await drawsNoDroplet(context);
  const page = await context.newPage(); page.setDefaultTimeout(15_000);
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  const inputs: { machine: string; pane: string }[] = [];
  const pendingActions: { machine: string; pane: string; action: string }[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    const message = JSON.parse(String(payload));
    const machine = new URL(socket.url()).searchParams.get("machine_id")!;
    if (message.type === "input" || message.type === "submit") inputs.push({ machine, pane: message.pane_id });
    if (message.type === "pending-action") pendingActions.push({ machine, pane: message.pane_id, action: message.action });
  }));
  async function until(check: () => boolean | Promise<boolean>, label: string) {
    const deadline = Date.now() + 15_000;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  async function select(name: string) {
    const group = page.getByRole("region", { name: `PC ${name}`, exact: true });
    await group.locator(`.pane-select[title^="${paneId} —"]`).click();
    await page.locator(".context .machine-context-name").filter({ hasText: name }).waitFor();
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  }
  async function openAddressForm() {
    await page.getByRole("dialog", { name: "Settings", exact: true }).getByRole("button", { name: "Add a connection", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Add a connection", exact: true });
    await sheet.locator('.connect-tabs [data-tab="address"]').click();
    await sheet.locator(".connect-address-form").getByLabel("PC address", { exact: true }).fill("https://pc.invalid");
    return sheet;
  }
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await gotoFirstLoad(page, `${origin}/?machine=${a}&pane=${encodeURIComponent(paneId)}`, { waitFor: ".conn-live" });
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await composer.fill("PC A draft");
  await select("QA second PC");
  assert.equal(await composer.inputValue(), "");
  await composer.fill("PC B draft");
  await select("QA remote");
  assert.equal(await composer.inputValue(), "PC A draft");
  console.log("PASS same pane ID on two PCs retains separate drafts and header identity");

  const gate = new Promise<void>((resolve) => { releaseUpload = resolve; });
  const uploads: string[] = [];
  await page.route(`**/api/machines/${a}/pane/image`, async (route) => { uploads.push(route.request().url()); await gate; await route.continue(); });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1kAAAAASUVORK5CYII=", "base64");
  await page.locator('input[type="file"]').setInputFiles([{ name: "first.png", mimeType: "image/png", buffer: png }, { name: "second.png", mimeType: "image/png", buffer: png }]);
  for (let i = 0; i < 100 && uploads.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(uploads.length, 2);
  await select("QA second PC");
  const uploaded = page.waitForResponse((r) => r.url().endsWith(`${a}/pane/image`));
  releaseUpload(); assert.equal((await uploaded).status(), 200);
  assert.equal(await composer.inputValue(), "PC B draft");
  assert.equal(uploads.length, 2, "both late uploads went to PC A, none to PC B");
  console.log("PASS late image response and upload batch stay on their original PC");

  await composer.fill("printf 'browser_pc_b_ok\\n'");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  assert.deepEqual(inputs.at(-1), { machine: b, pane: paneId });
  await select("QA remote");
  const program = join(root, "claude"); copyFileSync(process.execPath, program); chmodSync(program, 0o755);
  const log = join(root, "browser-pending.jsonl");
  const script = join(root, "browser-pending.cjs");
  writeFileSync(script, `const fs=require("node:fs");const log=process.argv[2];process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("\\x1b[?2004h\\n› Message\\n",()=>fs.writeFileSync(log,""));process.stdin.on("data",c=>{if(c.includes(3))process.exit(0);fs.appendFileSync(log,JSON.stringify(c.toString("utf8"))+"\\n");});`);
  await herdrRpc("pane.send_text", { pane_id: paneId, text: `'${program}' '${script}' '${log}'\n` }, socket);
  endPendingProgram = async () => {
    endPendingProgram = async () => {};
    await herdrRpc("pane.send_text", { pane_id: paneId, text: "\u0003" }, socket);
  };
  await until(() => existsSync(log), "remote pending recorder");
  const bytes = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string).join("");
  await herdrRpc("pane.report_agent", { pane_id: paneId, source: "manual", agent: "claude", state: "working" }, socket);
  await page.locator('.composer-status[data-status="working"]').waitFor();
  await until(async () => await page.locator(".composer-agent-label").innerText() === "Claude", "remote foreground agent identity");
  const pendingRows = page.locator(".pending-message");
  for (const [index, text] of ["PENDING_A_SEND_NOW", "PENDING_A_MUST_NOT_REPLAY"].entries()) {
    await composer.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await until(async () => await pendingRows.count() === index + 1 && await composer.inputValue() === "", "remote pending accepted");
    assert.deepEqual(inputs.at(-1), { machine: a, pane: paneId });
  }
  assert.equal(bytes(), "", "working Send retains text at that PC's Ovis");
  await pendingRows.first().getByRole("button", { name: /^Send now:/ }).click();
  await until(async () => await pendingRows.count() === 1 && bytes().endsWith("\r"), "remote explicit Send now");
  const delivered = "\u001b[200~PENDING_A_SEND_NOW\u001b[201~\r";
  assert.equal(bytes(), delivered);
  assert.deepEqual(pendingActions.at(-1), { machine: a, pane: paneId, action: "steer" });
  const count = inputs.length;
  await page.reload();
  await page.locator('.pending-message[data-state="uncertain"]').waitFor();
  assert.equal(await page.locator(".pending-message-bubble").innerText(), "PENDING_A_MUST_NOT_REPLAY");
  assert.equal(await page.locator(".pending-message-send").count(), 0, "unknown delivery cannot retry");
  await herdrRpc("pane.report_agent", { pane_id: paneId, source: "manual", agent: "claude", state: "idle" }, socket);
  await page.locator('.composer-status:not([data-status="working"])').waitFor();
  await page.waitForTimeout(400); // fixed wait: no saved input may be sent after the reload
  assert.equal(inputs.length, count, "reload and status changes never dispatch saved pending input");
  assert.equal(bytes(), delivered, "no automatic replay reaches the remote pty");
  await select("QA second PC");
  assert.equal(await pendingRows.count(), 0);
  await select("QA remote");
  assert.equal(await page.locator(".pending-message-bubble").innerText(), "PENDING_A_MUST_NOT_REPLAY");
  await page.getByRole("button", { name: "Discard saved copy", exact: true }).click();
  await pendingRows.waitFor({ state: "hidden" });
  // Older versions' held messages remain editable, manual and scoped to their PC.
  await page.evaluate(({ owner }) => localStorage.setItem(`ovis:queue:${owner}`, JSON.stringify({ version: 1, messages: [{ id: "legacy-machine-browser", text: "HELD_A_MUST_NOT_SEND" }] })), { owner: paneStorageId(a, paneId) });
  await page.reload(); await page.locator(".composer-queue-text").waitFor();
  await herdrRpc("pane.report_agent", { pane_id: paneId, source: "manual", agent: "claude", state: "blocked" }, socket);
  await page.locator('.composer-status[data-status="blocked"]').waitFor();
  await page.waitForTimeout(400); // fixed wait: no held input may be sent while blocked
  assert.equal(bytes(), delivered, "legacy held input does not advance through blocked status");
  await select("QA second PC");
  assert.equal(await page.locator(".composer-queue-text").count(), 0);
  await select("QA remote");
  assert.equal(await page.locator(".composer-queue-text").inputValue(), "HELD_A_MUST_NOT_SEND");
  const heldToggle = page.locator(".composer-queue-toggle");
  if (await heldToggle.count() && await heldToggle.getAttribute("aria-expanded") !== "true") await heldToggle.click();
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await endPendingProgram();
  console.log("PASS remote Send/Send now targets its PC once; saved pending and legacy held input never replay or cross PCs");

  await (await openPcMenu(pcHeaderOf(page, "QA second PC"))).locator('[data-item="new"]').click();
  const create = page.getByRole("dialog", { name: "New workspace · QA second PC", exact: true });
  await create.waitFor(); await create.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.locator(".sidebar-footer").getByRole("button", { name: "Settings", exact: true }).click();
  await openSettingsPage(page, "PCs & devices");
  const sheet = await openAddressForm();
  await page.screenshot({ path: join(evidence, "desktop-add-pc-dark.png") });
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.screenshot({ path: join(evidence, "desktop-dark.png") });
  await page.locator(".sidebar-footer").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("dialog", { name: "Settings", exact: true }).getByRole("button", { name: "Light", exact: true }).click();
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.screenshot({ path: join(evidence, "desktop-light.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector(".sidebar.is-open")!.getBoundingClientRect().x) < 1);
  await page.screenshot({ path: join(evidence, "mobile-light.png") });
  await page.locator(".sidebar-footer").getByRole("button", { name: "Settings", exact: true }).click();
  await openSettingsPage(page, "PCs & devices");
  const phoneSheet = await openAddressForm();
  await page.screenshot({ path: join(evidence, "mobile-add-pc-light.png") });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  await phoneSheet.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
  await page.locator(".sidebar-footer").getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await openSettingsPage(page, "Appearance");
  await settings.getByRole("button", { name: "Dark", exact: true }).click();
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
  await page.waitForFunction(() => Math.abs(document.querySelector(".sidebar.is-open")!.getBoundingClientRect().x) < 1);
  await page.screenshot({ path: join(evidence, "mobile-dark.png") });
  assert.deepEqual(errors, []);
  console.log("PASS desktop/mobile, light/dark, PC creation target and the address form; no browser errors");
} finally {
  releaseUpload();
  await endPendingProgram().catch(() => {});
  await browser?.close();
  for (const server of servers) await server.stop();
  await herdr?.stop();
  rmSync(root, { recursive: true, force: true });
}
