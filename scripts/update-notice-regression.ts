import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import type { Machine } from "../packages/protocol/machines.ts";
import type { UpdateStatus } from "../packages/protocol/update.ts";
import { appContext } from "./app-context.ts";
import { openSettingsPage } from "./settings-page.ts";
import { rosterRead, rosterStream } from "./drained-route.ts";

/** The update status and another PC are answered here; nothing is installed. */
export async function checkUpdateNotice(browser: Browser, origin: string, shots?: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
  try {
    await context.addInitScript(() => {
      if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

    let status: UpdateStatus = {
      managed: true, auto_update: false, phase: "idle", current_revision: null, latest_revision: "b".repeat(40),
      current_version: "0.0.1", latest_version: "9.9.9", available: true, checked_at: new Date().toISOString(), blocked_reason: null, error: null, step: null,
      revision_bound_install: true,
    };
    let installs = 0;
    let checks = 0;
    await page.route("**/api/updates", (route) => route.fulfill({ json: status }));
    await page.route("**/api/updates/install", async (route) => {
      installs += 1;
      status = { ...status, phase: "checking", available: false };
      await route.fulfill({ status: 202, json: { accepted: true } });
    });
    await page.route("**/api/updates/check", async (route) => {
      checks += 1;
      status = { ...status, phase: "idle", available: true, error: null };
      await route.fulfill({ status: 202, json: { accepted: true } });
    });
    const pc: Machine = { id: "qa-pc", name: "QA PC", kind: "address", address: "https://qa.example.invalid", enabled: true, state: "connected", error: null, snapshot: null };
    let remote: Machine | null = null;
    // The real SSE roster would remove the synthetic PC between these polled snapshots.
    await context.route(rosterStream, (route) => route.abort());
    await page.route(rosterRead, async (route) => {
      const body = await (await route.fetch()).json() as { machines: Machine[] };
      await route.fulfill({ json: { ...body, machines: remote ? [...body.machines, remote] : body.machines } });
    });

    await page.goto(origin);
    const notice = page.locator(".update-notice").filter({ hasText: /Ovis|update|Step|Starting/i }).first();
    const fits = async (label: string) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${label}: nothing overflows sideways`);
    const oneLine = async (label: string) => assert.equal(await page.evaluate(() => {
      const line = document.querySelector(".update-notice.is-line");
      if (!line) return "no line";
      const rows = new Set([...line.querySelectorAll(":scope > *, .bridge-progress-step, .bridge-progress-bar")].map((item) => Math.round(item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2)));
      const text = line.querySelector(":scope > span, .bridge-progress-step > span");
      const wrapped = text ? text.getBoundingClientRect().height > parseFloat(getComputedStyle(text).fontSize) * 2 : false;
      return rows.size === 1 && !wrapped ? "one" : `rows ${[...rows].join(",")}${wrapped ? ", wrapped" : ""}`;
    }), "one", `${label}: the line is one row`);

    await page.getByText("Ovis v9.9.9 is available.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "View update", exact: true }).count(), 0, "the line has no View update button");
    assert.ok(await page.locator(".pane-column .update-notice").count() > 0, "the notice is drawn in the pane column");
    assert.equal(await page.locator(".update-notice").count(), await page.locator(".pane-column .update-notice").count(), "and nowhere else");
    await fits("available");
    await oneLine("available");
    await shot("1-available");
    const installAnswered = () => page.waitForResponse((response) => new URL(response.url()).pathname === "/api/updates/install");
    const firstInstall = installAnswered();
    await page.getByRole("button", { name: "Update", exact: true }).click();
    await page.getByText("Starting the update…", { exact: true }).waitFor();
    await firstInstall;
    assert.equal(installs, 1, "one tap asks for the install");
    assert.equal(await page.getByRole("dialog", { name: "Settings" }).count(), 0, "Settings stays closed");

    status = { ...status, phase: "building", step: "build" };
    await page.getByText("Building the app", { exact: true }).waitFor();
    await page.getByText("Step 4 of 5", { exact: true }).waitFor();
    assert.equal(await notice.getByRole("progressbar").getAttribute("aria-valuenow"), "70");
    await fits("installing");
    await oneLine("installing");
    await shot("2-installing");
    status = { ...status, phase: "restarting", step: "restart" };
    await page.getByText("Step 5 of 5", { exact: true }).waitFor();

    status = { ...status, phase: "error", step: null, available: true, error: "bun run build failed: fixture" };
    await page.getByText("The update could not be installed.", { exact: true }).waitFor();
    await fits("failed");
    await oneLine("failed");
    await shot("3-failed");
    await page.getByRole("button", { name: "Details", exact: true }).click();
    await page.getByRole("dialog", { name: "Settings" }).getByText("bun run build failed: fixture").waitFor();
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    const secondInstall = installAnswered();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await page.getByText("Starting the update…", { exact: true }).waitFor();
    await secondInstall;
    assert.equal(installs, 2, "Try again asks for the install again");
    status = { ...status, phase: "error", available: false, error: "git fetch failed: fixture" };
    await page.getByText("The update could not be installed.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Details", exact: true }).waitFor();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await page.getByText("Ovis v9.9.9 is available.", { exact: true }).waitFor();
    assert.deepEqual([checks, installs], [1, 2], "Try again after a failed check asks for a check, not an install");
    status = { ...status, phase: "idle", available: false, error: null };
    await page.getByText("Ovis v9.9.9 is available.", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await page.locator(".update-notice").count(), 0, "an installed update leaves no line");
    console.log("PASS a release installs from its line with one button and shows its steps");

    const line = page.locator(".update-notice").getByText("Updating QA PC's own Ovis…", { exact: true });
    remote = { ...pc, updating: { job_id: "qa-update", step: "Installing the update" } };
    await line.waitFor();
    await fits("another PC updating");
    await shot("4-pc-updating");
    remote = pc;
    await line.waitFor({ state: "detached" });
    console.log("PASS the line for a PC that updates its Ovis shows while it does, and goes with it");

    remote = null;
    await page.reload();
    await page.locator(".conn-live").waitFor();
    const tabRevision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(import.meta.dir, ".."), encoding: "utf8" }).trim();
    const restart = "Ovis was updated on this PC. Restart it there to load the update.";
    const howTo = (scope: typeof page | ReturnType<typeof page.locator>) => scope.getByRole("link", { name: "How to restart", exact: true });
    const updated = "App updated. Save unsent drafts before reloading.";
    const reloadButton = page.getByRole("button", { name: "Reload app", exact: true });
    status = { ...status, available: false, latest_revision: null, current_revision: "d".repeat(40), served_revision: tabRevision,
      blocked_reason: "The source checkout changed. Restart the app before updating." };
    await page.reload();
    await page.getByText(restart, { exact: true }).waitFor();
    assert.equal(await reloadButton.count(), 0, "the restart line offers no reload");
    assert.equal(await page.getByText(updated, { exact: true }).count(), 0, "and does not say the app updated");
    assert.match(await howTo(page).getAttribute("href") ?? "", /docs\/guide\.md#updates$/, "the line links to the restart commands");
    await fits("restart");
    await shot("6-restart-line");
    await page.reload();
    await page.getByText(restart, { exact: true }).waitFor();
    assert.equal(await reloadButton.count(), 0, "a reload leaves the restart line, without a reload button");
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "About");
    const settings = page.locator(".settings-dialog");
    await settings.getByText(restart, { exact: true }).waitFor();
    assert.equal(await settings.getByText(/until it is reloaded/).count(), 0, "Settings does not tell to reload either");
    assert.equal(await settings.getByRole("button", { name: "Reload app", exact: true }).count(), 0, "and has no reload button");
    assert.equal(await settings.getByText(status.blocked_reason!, { exact: true }).count(), 0, "one restart line: the check's own restart reason gives way to it");
    await howTo(settings).waitFor();
    await shot("7-restart-settings");
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    const changed = status.blocked_reason;
    const dirty = "The source checkout has local changes. Commit or move them before updating.";
    status = { ...status, blocked_reason: dirty };
    await page.reload();
    await page.getByText(restart, { exact: true }).waitFor();
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "About");
    await settings.getByText(restart, { exact: true }).waitFor();
    await settings.getByText(dirty, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    status = { ...status, blocked_reason: changed };
    status = { ...status, served_revision: null };
    await page.reload();
    await page.getByText(updated, { exact: true }).waitFor();
    await reloadButton.waitFor();
    assert.equal(await page.getByText(restart, { exact: true }).count(), 0, "a checkout the tab was not built from keeps the reload line");
    status = { ...status, current_revision: tabRevision, served_revision: null, blocked_reason: null };
    await page.reload();
    await page.locator(".conn-live").waitFor();
    await page.getByText(updated, { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await page.getByText(restart, { exact: true }).count(), 0, "a restarted server ends the restart line");
    assert.deepEqual(errors, []);
    console.log("PASS a replaced checkout asks for a restart on the line and in Settings, and a reload does not clear it");
  } finally {
    await context.close();
  }
}

/**
 * A page open across an update: the server has no file of its build that is fetched when first needed. Its dialogs say
 * that the app was updated, only once the server says so, and their Reload app keeps an unsent text.
 */
export async function checkOldPageDialogs(browser: Browser, origin: string, paneId: string, shots = process.env["EVIDENCE_DIR"]): Promise<void> {
  const context = await appContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en-US" });
  try {
    await context.addInitScript((pane) => {
      if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      localStorage.setItem(`ovis:view:${pane}`, "chat");
    }, paneId);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const shot = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
    let status: UpdateStatus = {
      managed: true, auto_update: false, phase: "idle", current_revision: null, latest_revision: null,
      current_version: "0.0.1", latest_version: "0.0.1", available: false, checked_at: new Date().toISOString(), blocked_reason: null, error: null, step: null,
    };
    await page.route("**/api/updates", (route) => route.fulfill({ json: status }));
    let missing = 0;
    await page.route(/\/assets\/NewSessionDialog-[^/]*\.js/, (route) => { missing += 1; return route.fulfill({ status: 404, body: "" }); });
    await page.goto(`${origin}/?pane=${encodeURIComponent(paneId)}`);
    await page.locator(".conn-live").waitFor();
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill("not sent yet");

    const dialog = page.getByRole("dialog");
    const noConnection = dialog.getByText("Ovis could not load. Check your connection, then try again.", { exact: true });
    const updated = dialog.getByText("App updated. Save unsent drafts before reloading.", { exact: true });
    await page.getByRole("button", { name: "New workspace", exact: true }).first().click();
    await noConnection.waitFor();
    assert.ok(missing > 0, "the dialog's file is the one that is missing");
    assert.equal(await updated.count(), 0, "a file that does not come from the same release is told as today");
    await shot("old-page-1-same-release");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    // a fresh page: a part asks for the server's release when it first fails, and later only the 30 s poll does
    await page.reload();
    await page.locator(".conn-live").waitFor();
    assert.equal(await composer.inputValue(), "not sent yet");
    status = { ...status, current_revision: "d".repeat(40), served_revision: null };
    await page.getByRole("button", { name: "New workspace", exact: true }).first().click();
    await updated.waitFor({ timeout: 10_000 });
    assert.equal(await noConnection.count(), 0, "one reason, the right one");
    await shot("old-page-2-updated");
    const loaded = page.waitForEvent("load");
    await dialog.getByRole("button", { name: "Reload app", exact: true }).click();
    await loaded;
    await page.locator(".conn-live").waitFor();
    assert.equal(await composer.inputValue(), "not sent yet", "the reload keeps the unsent text");
    await composer.fill("");
    assert.deepEqual(errors, []);
    console.log("PASS a dialog of a page older than the server says the app was updated, and its reload keeps an unsent text");
  } finally {
    await context.close();
  }
}
