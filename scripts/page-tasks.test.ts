import { expect, it } from "bun:test";
import { chromium, type Page } from "playwright-core";
import { appContext } from "./app-context.ts";
import { chromePath } from "./chrome-path.ts";
import { tracePageTasks } from "./page-tasks.ts";

/** Works for about `ms`, however busy the machine is: the pace is the best of many short looks. */
const WORK = `function work(ms) {
  const rounds = (count) => { let x = 0; for (let i = 0; i < count; i++) x = (x * 31 + i) % 1000003; return x; };
  let best = Infinity;
  for (let i = 0; i < 20; i++) { const at = performance.now(); rounds(200000); best = Math.min(best, performance.now() - at); }
  rounds(200000 * ms / best);
}`;

it("tells a task that worked from one that only waited, in the step each ran in", async () => {
  let other: Page;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    if (new URL(request.url).pathname === "/when-the-other-page-has-worked") {
      await other.evaluate(`(() => { ${WORK} work(200); })()`);
      return new Response("");
    }
    return new Response(`<!doctype html><title>page</title><script>${WORK} work(200);</script>`, { headers: { "content-type": "text/html" } });
  } });
  const browser = await chromium.launch({ executablePath: chromePath(), args: ["--no-sandbox"] });
  try {
    // each in a context, and so a process, of its own: the other one runs while this one is held
    const page = await (await appContext(browser)).newPage();
    other = await (await appContext(browser)).newPage();
    const tasks = await tracePageTasks(browser);
    await page.goto(server.url.href);
    await tasks.endStep(page, "load");
    await page.evaluate(`new Promise((done) => {
      setTimeout(() => work(200));
      setTimeout(() => {
        const wait = new XMLHttpRequest();
        wait.open("GET", "/when-the-other-page-has-worked", false);
        wait.send();
        done();
      });
    })`);
    await tasks.endStep(page, "one works, one waits");
    await tasks.endStep(page, "nothing");
    const steps = await tasks.stop();
    expect([...steps.keys()]).toEqual(["load", "one works, one waits", "nothing"]);
    expect([...steps.values()].map((step) => step.filter(({ workedMs }) => workedMs >= 100).length)).toEqual([1, 1, 0]);
    expect(steps.get("one works, one waits")!.some(({ lastedMs, workedMs }) => lastedMs >= 100 && workedMs < 100)).toBe(true);
  } finally {
    await browser.close();
    await server.stop(true);
  }
}, 60_000);
