import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";

import { TODAYS_ROWS } from "../../../../next/ways/settings-rows.ts";
import type { AppActions } from "../lib/actions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { SettingsDialog } from "./SettingsDialog.tsx";

let page: Page;
let fetch: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
beforeEach(() => {
  page = openPage();
  page.setGlobals({
    ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
    CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.9",
  });
  fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
});
afterEach(async () => {
  try {
    await page.close();
  } finally {
    fetch.mockRestore();
  }
});

// The settings of next/ keep every row where it is here: a row that comes, goes or moves does so in both, and in that list.
for (const [name, rows] of Object.entries(TODAYS_ROWS)) it(`${name} has the rows that the new settings follow`, async () => {
  const noop = () => {};
  await page.render(<SettingsProvider>
    <SettingsDialog open linkPage={name as keyof typeof TODAYS_ROWS} onClose={noop} onUsageLogin={noop} onOpenPane={noop}
      actions={{} as AppActions} updates={{} as UpdatesModel} auth={null} herdrVersion={null} security={{} as SecurityFacts}
      onEnableNotifications={async () => ({ ok: true }) as never} saveError={null} savePaused={false} saveRetrying={false} onRetrySave={noop} />
  </SettingsProvider>);
  const drawn = [...document.querySelectorAll(".settings-body:not([hidden]) [data-setting]")].map((row) => `${row.closest("details") ? "> " : ""}${row.querySelector(".settings-label")?.textContent?.trim()}`);
  expect(drawn).toEqual([...rows]);
});
