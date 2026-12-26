/**
 * Add a connection on a window shorter than its tabs (#24): on every tab the header and the tab bar stay put, the dialog
 * stays inside the window and its body scrolls to the tab's last part. The Address tab is at its longest: this PC's
 * Tailscale step, and the address form, with no QR code. What Tailscale says of the PC is a fixture.
 * Imported by ui-regression.ts; runs alone too.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { createServer } from "../apps/host/index.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import type { RemoteAccess } from "../packages/protocol/protocol.ts";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";
import { openPhoneSettings } from "./relay-panel-regression.ts";
import { ensureBuiltClient, runClientDir } from "./built-client.ts";

const WINDOW_H = 380;
const NO_TAILSCALE: RemoteAccess = { port: 0, platform: "darwin", tailscale: { state: "missing", dns_name: null, serving_url: null, serve_command: null, serve_url: null } };

export async function checkConnectDialogScroll(browser: Browser): Promise<void> {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-connect-scroll-"));
  const server = createServer({ distDir: runClientDir(),
    port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, usage: new UsageService(undefined, []), registerBridge: false,
  });
  const context = await appContext(browser, { viewport: { width: 1280, height: WINDOW_H } });
  try {
    await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
    await context.route("**/api/access", (route) => route.fulfill({ json: NO_TAILSCALE }));
    // the relay tab's sign-in asks the account service which providers it offers: a fixture, not account.ovis.sh
    await context.route("https://account.ovis.sh/v1/providers", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { providers: ["github", "google", "apple"], device: ["github"] } }));
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await openPhoneSettings(page, `http://127.0.0.1:${server.port}`);
    await page.locator('.settings-dialog [data-section="devices"]').getByRole("button", { name: "Add a connection", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Add a connection", exact: true });
    const addressTab = sheet.locator('[data-tab-panel="address"]');
    for (const name of ["address", "relay"] as const) {
      await sheet.locator(`.connect-tabs [data-tab="${name}"]`).click();
      const panel = sheet.locator(`[data-tab-panel="${name}"]`);
      await panel.waitFor();
      if (name === "address") {
        await addressTab.locator('[data-tailscale="missing"]').waitFor();
        await addressTab.getByLabel("PC address", { exact: true }).waitFor();
      }
      // the sign-in is a disabled placeholder until the providers come, then their buttons: a taller dialog, centred
      // again, whose tab bar moves up (#4026)
      if (name === "relay") await panel.locator(".account-providers").getByRole("button", { name: "Continue with GitHub", exact: true }).waitFor();
      const measure = () => page.evaluate((name) => {
        const dialog = document.querySelector(".connect-phone-dialog")!;
        const body = dialog.querySelector<HTMLElement>(".connect-phone-body")!;
        const parts = [...dialog.querySelector(`[data-tab-panel="${name}"]`)!.children];
        return {
          dialog: dialog.getBoundingClientRect().toJSON() as DOMRect,
          tabs: dialog.querySelector(".connect-tabs")!.getBoundingClientRect().top,
          body: { bottom: body.getBoundingClientRect().bottom, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight },
          last: parts.at(-1)!.getBoundingClientRect().bottom,
        };
      }, name);
      const top = await measure();
      assert.ok(top.dialog.top >= 0 && top.dialog.bottom <= WINDOW_H, `${name}: the dialog stays inside the window (${top.dialog.top}..${top.dialog.bottom})`);
      // the relay tab of this signed-out fixture is short: it only has to stay inside the window and reach its end
      if (name !== "relay") assert.ok(top.body.scrollHeight > top.body.clientHeight, `${name}: this short window holds less than the tab, so its body scrolls`);
      await sheet.locator(".connect-phone-body").evaluate((body) => { body.scrollTop = body.scrollHeight; });
      const end = await measure();
      assert.equal(end.tabs, top.tabs, `${name}: the tab bar stays put while the body scrolls`);
      assert.ok(end.last <= end.body.bottom + 1, `${name}: scrolled to its end, the tab's last part is in view (${end.last} > ${end.body.bottom})`);
      await sheet.locator(".connect-phone-body").evaluate((body) => { body.scrollTop = 0; });
    }
    assert.equal(await addressTab.locator(".connect-phone-scan, .compact-pair, [role='img']").count(), 0, "the Address tab holds no phone QR code and no code");
    console.log("PASS Add a connection on a short window: header and tabs stay, the body scrolls to each tab's end, and the Address tab holds no QR code");
  } finally {
    await context.close();
    await server.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await ensureBuiltClient("connect-dialog-scroll-regression");
  await import("./test-herdr.ts");
  const browser = await chromium.launch({ executablePath: chromePath() });
  try { await checkConnectDialogScroll(browser); } finally { await browser.close(); }
}
