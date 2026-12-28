import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";

interface TraceEvent { name: string; ts: number; pid: number; tid: number; dur?: number; tdur?: number }
export interface PageTask { lastedMs: number; workedMs: number }

const TASK = "ThreadControllerImpl::RunTask";
const STEP_END = "page-tasks step: ";

/**
 * Traces every task of a page's own thread until `stop`, which gives them by step. A task lasts by the clock, also while a
 * loaded machine gives its thread no processor; what it worked is the CPU time that thread used in it, and no other task's.
 * Start it before the page is opened, so that the first step has the load. A browser takes one trace at a time.
 */
export async function tracePageTasks(browser: Browser) {
  await browser.startTracing(undefined, { categories: ["toplevel", "blink.user_timing"] });
  const names: string[] = [];
  return {
    async endStep(page: Page, name: string): Promise<void> {
      names.push(name);
      await page.evaluate((mark) => new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(() => { performance.mark(mark); resolve(); }, 0));
      }), STEP_END + name);
    },
    async stop(): Promise<Map<string, PageTask[]>> {
      const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: TraceEvent[] };
      const ends = traceEvents.filter(({ name }) => name.startsWith(STEP_END)).sort((a, b) => a.ts - b.ts);
      assert.deepEqual(ends.map(({ name }) => name.slice(STEP_END.length)), names, "the trace holds every step to its end");
      assert.equal(new Set(ends.map(({ pid, tid }) => `${pid}/${tid}`)).size, 1, "the steps ran on one page thread");
      const { pid, tid } = ends[0]!;
      const tasks = traceEvents.filter((event) => event.name === TASK && event.pid === pid && event.tid === tid);
      return new Map(ends.map((end, at) => {
        const since = at === 0 ? -Infinity : ends[at - 1]!.ts;
        const own = tasks.filter(({ ts }) => ts > since && ts <= end.ts).flatMap(({ dur, tdur }): PageTask[] => {
          // still running as the trace stopped: the step had ended by then
          if (dur === undefined) return [];
          // now and then a task of a few microseconds comes without its CPU time: no task works for longer than it lasts
          return [{ lastedMs: dur / 1_000, workedMs: (tdur ?? dur) / 1_000 }];
        });
        assert.ok(own.length > 0, `${names[at]}: the page's thread ran at least one task`);
        return [names[at]!, own];
      }));
    },
  };
}
