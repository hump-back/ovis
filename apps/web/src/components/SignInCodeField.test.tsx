import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { CLIProxyAccountLogin } from "./CLIProxyLogin.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";

let page: Page;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
/** What was sent with the code in it, and the answer to it, which the test gives. */
let sent: string[], answer: PromiseWithResolvers<Response>;

/** Answers each address with what `answers` has for its end; `codeAt` waits for `answer`. */
function serve(codeAt: string, answers: Record<string, unknown>): void {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(input instanceof Request ? input.url : input, "http://localhost:7317/").pathname;
    if (path === codeAt) { sent.push(typeof init?.body === "string" ? init.body : ""); return answer.promise; }
    return Promise.resolve(Response.json(answers[`${init?.method ?? "GET"} ${path}`] ?? {}));
  }, { preconnect: () => {} }));
}
async function drawn<E extends Element>(selector: string): Promise<E> {
  const found = (): E | null => document.querySelector<E>(selector), deadline = Date.now() + 5_000;
  while (found() === null && Date.now() < deadline) await act(async () => { await Bun.sleep(5); });
  return found()!;
}
const submit = (input: HTMLInputElement): Promise<void> => act(async () => { input.form!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  page.setGlobals({ FormData: page.window.FormData });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  sent = []; answer = Promise.withResolvers();
});
afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
});

it("empties the field of a sign-in's code before it is known whether the code came, and leaves it empty when it did not", async () => {
  serve("/api/usage/login/code", {
    "GET /api/usage/login": { accounts: [] }, "POST /api/usage/login": { login_id: "one" },
    "GET /api/usage/login/prompt": { provider: "claude", url: "https://claude.ai/oauth", user_code: null, wants_code: true, ended: false },
  });
  await page.render(<SettingsProvider><UsageSignInDialog request={{ provider: "claude", default: true }} onOpenTerminal={() => {}} onClose={() => {}} /></SettingsProvider>);
  const code = await drawn<HTMLInputElement>("#usage-sign-in-code");
  code.value = "abc#state";
  await submit(code);
  expect(sent).toEqual([JSON.stringify({ login: "one", code: "abc#state" })]);
  expect(code.value).toBe("");
  answer.resolve(Response.json({ error: { code: "failed", message: "It did not come" } }, { status: 502 }));
  expect(await drawn("[role=alert]")).not.toBeNull();
  expect((await drawn<HTMLInputElement>("#usage-sign-in-code")).value).toBe("");
});

it("empties the field of the address of a hub sign-in in the same way", async () => {
  serve("/api/cliproxy/callback", { "POST /api/cliproxy/login": { url: "https://claude.ai/oauth", state: "s1" }, "GET /api/cliproxy/login": { status: "wait" } });
  Object.defineProperty(page.window, "open", { configurable: true, value: () => ({ opener: null, location: { href: "" }, close() {} }) });
  await page.render(<SettingsProvider><CLIProxyAccountLogin provider="claude" active onStarted={() => {}} onAccountsChanged={() => {}} /></SettingsProvider>);
  await act(async () => { page.one("button.account-choice").click(); });
  const address = await drawn<HTMLInputElement>("input[name=redirect_url]");
  address.value = "http://localhost:54545/callback?code=abc&state=s1";
  await submit(address);
  expect(sent).toEqual([JSON.stringify({ provider: "claude", state: "s1", redirect_url: "http://localhost:54545/callback?code=abc&state=s1" })]);
  expect(address.value).toBe("");
  answer.resolve(Response.json({ error: { code: "failed", message: "It did not come" } }, { status: 502 }));
  expect(await drawn("[role=alert]")).not.toBeNull();
  expect(address.value).toBe("");
});
