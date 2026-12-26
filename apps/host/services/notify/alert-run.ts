/**
 * One alert on its way out: the wait before it goes, the wait while a window of the app is in use, and the further tries
 * for a device whose push service did not take it. What it says, and to whom, is read anew for each try by `send` (push.ts).
 * Checked by formal/alert-run.tla.ts.
 */

export interface AlertClock {
  now(): number;
  /** Runs `run` in `ms`; what it returns calls that off. */
  after(ms: number, run: () => void): () => void;
}

export const ALERT_CLOCK: AlertClock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => { clearTimeout(timer); };
  },
};

/** While it is held: how often it looks whether a window is still in use, and how long none has to be before the person counts as gone. */
export const HELD_LOOK_MS = 2_000;
export const LEFT_MS = 10_000;

/** How long after its first failure an alert is still tried again, whatever its push service asks for: later it would be old news. */
export const RETRY_AFTER_MAX_MS = 60 * 60_000;

/** `held`: a window came into use before anything was sent. Else the devices a later try may reach, and the wait each one's push service asks for. */
export type AlertTry<T> = "held" | readonly { readonly to: T; readonly after: number }[];

export interface AlertTryNow {
  /** the first try, not one after a push that failed */
  readonly first: boolean;
  /** it was held for as long as an alert is: it goes out though a window is in use */
  readonly overtime: boolean;
  /** called off since it began */
  readonly stopped: () => boolean;
}

export interface AlertRunOptions<T> {
  clock: AlertClock;
  retries: readonly number[];
  /** The clock's time until which a window in use holds it: past that it goes out in overtime. */
  heldUntil: number;
  inUse: () => boolean;
  /** Whether something else has to end before it may go out, however long that takes. It is held then, and goes out as if it came as that ended. */
  waits?: () => boolean;
  /** Whether it may still be told at all: not muted, not of a session that was replaced. */
  standing: () => boolean;
  /** What it tells of, as it is now. Once the alert was due, it is over as soon as this is another. */
  about: () => unknown;
  send: (to: readonly T[], now: AlertTryNow) => Promise<AlertTry<T>>;
  /** A further try is under way, until this settles. */
  track: (work: Promise<void>) => void;
  /** Nothing of it is left to do. */
  over: () => void;
}

interface Wait {
  readonly late: boolean;
  readonly cancel: () => void;
}

export class AlertRun<T> {
  private readonly waits = new Set<Wait>();
  private open = 0;
  private cancelled = false;
  /** how often a roster said that what it tells of is over (`dropLate`) */
  private refuted = 0;
  private due: { readonly about: unknown } | null = null;
  private giveUpAt: number | null = null;
  /** `shown`: a page says that somebody saw what it tells of; `yes`: and a window was in use with that */
  private seen: "no" | "shown" | "yes" = "no";
  private heldUntil: number;
  private readonly holds: number;

  constructor(private readonly options: AlertRunOptions<T>) {
    this.heldUntil = options.heldUntil;
    this.holds = options.heldUntil - options.clock.now();
  }

  /** Tells `to`, after `delay` or at once. Resolves when that was tried, held or not, or called off: not for the tries after a failed one. */
  start(to: readonly T[], delay?: number): Promise<void> {
    return this.part(delay === undefined ? this.attempt(to, 0, false) : this.wait(delay, false, () => this.attempt(to, 0, false)));
  }

  /** Called off: nothing waits any longer. A try under way still ends (`stopped` tells it whether it may speak), and no other follows. */
  cancel(): void {
    this.cancelled = true;
    for (const wait of [...this.waits]) wait.cancel();
  }

  /** A roster says that what it tells of is over: what waits beyond its first due time is dropped, the first wait goes on. */
  dropLate(): void {
    this.refuted += 1;
    for (const wait of [...this.waits]) if (wait.late) wait.cancel();
  }

  /**
   * A page says that somebody saw what it tells of (packages/protocol/seen.ts, `new`), which ends the alert. An older page
   * says so too where its pane came into view in front of nobody, so a window has to be in use: the word of that travels on
   * another connection and may come later, so each look asks again.
   */
  read(): void {
    if (this.seen === "no") this.seen = "shown";
    if (this.wasSeen()) this.cancel();
  }

  private wasSeen(): boolean {
    if (this.seen === "shown" && this.options.inUse()) this.seen = "yes";
    return this.seen === "yes";
  }

  /** Whether there is still something to tell. */
  private stands(): boolean {
    return this.options.standing() && !this.wasSeen() && (this.due === null || this.options.about() === this.due.about);
  }

  /** Whether it waits for something else, which its time of being held begins after. */
  private waitsOn(): boolean {
    if (this.options.waits?.() !== true) return false;
    this.heldUntil = this.options.clock.now() + this.holds;
    return true;
  }

  private async part(work: Promise<void>): Promise<void> {
    this.open += 1;
    try {
      await work;
    } catch (error) {
      console.error(`web push failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.open -= 1;
    if (this.open === 0) this.options.over();
  }

  /** `due` runs in `ms`, or `off` once it is called off. What is `late` waits past the alert's first due time. */
  private pause(ms: number, late: boolean, due: () => void, off: () => void): void {
    const stop = this.options.clock.after(ms, () => { this.waits.delete(wait); due(); });
    const wait: Wait = { late, cancel: () => { stop(); this.waits.delete(wait); off(); } };
    this.waits.add(wait);
  }

  private wait(ms: number, late: boolean, then: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => { this.pause(ms, late, () => { then().then(resolve, reject); }, resolve); });
  }

  private async attempt(to: readonly T[], tries: number, overtime: boolean): Promise<void> {
    const { standing, about, inUse, send } = this.options;
    if (!this.stands()) return;
    this.due ??= { about: about() };
    if (!overtime && (this.waitsOn() || inUse())) return this.hold(to, tries);
    const refuted = this.refuted;
    const left = await send(to, {
      first: tries === 0, overtime,
      stopped: () => !standing() || this.wasSeen() || ((overtime || tries > 0) && this.refuted !== refuted),
    });
    if (left === "held") return this.hold(to, tries);
    if (this.refuted !== refuted) return;
    for (const { to: one, after } of left) this.again(one, after, tries);
  }

  private hold(to: readonly T[], tries: number): Promise<void> {
    const { clock, inUse } = this.options;
    if (this.cancelled || this.refuted > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      /** since when no window is in use, as far as it was looked */
      let away: number | null = null;
      const next = (): void => { this.pause(Math.min(Math.max(0, Math.ceil(this.heldUntil - clock.now())), HELD_LOOK_MS), true, look, resolve); };
      const look = (): void => {
        const now = clock.now();
        if (!this.stands()) { resolve(); return; }
        const waits = this.waitsOn();
        const overtime = now >= this.heldUntil;
        if (waits || inUse()) away = null;
        else away ??= now;
        if (overtime || (away !== null && now - away >= LEFT_MS)) this.attempt(to, tries, overtime).then(resolve, reject);
        else next();
      };
      next();
    });
  }

  /** Each device on its own: one push service that asks for ten minutes does not keep another's phone waiting. */
  private again(to: T, after: number, tries: number): void {
    const { retries, clock, track } = this.options;
    const least = retries[tries];
    this.giveUpAt ??= clock.now() + RETRY_AFTER_MAX_MS;
    if (this.cancelled || least === undefined) return;
    const wait = Math.max(least, after);
    if (clock.now() + wait > this.giveUpAt) return;
    void this.part(this.wait(wait, true, () => {
      const work = this.attempt([to], tries + 1, clock.now() >= this.heldUntil);
      track(work);
      return work;
    }));
  }
}
