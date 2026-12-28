/**
 * What a call does that lost its Ovis. Ovis restarts with every update and is away for some seconds, so a call that may
 * be repeated waits for it at the same address and is sent again; any other call fails at once. `RestartWait` decides:
 * it sends again only what `repeat` allows, and only after the address answered as an Ovis. It looks for the last time as
 * the wait ends, not before: a call goes once more when that look finds an Ovis, so a short wait is of use too.
 *
 * This file imports nothing: formal/restart-wait.tla.ts drives the class.
 */

/** A try that got no answer. `unsent`: it reached nothing that could have taken it. */
export interface Lost { readonly error: unknown; readonly unsent: boolean }
export type Tried<T> = { readonly answer: T } | { readonly lost: Lost };

/** `sent`: one of the tries may have been taken. `waited`: it was tried again until the wait ended. */
export interface GaveUp { readonly error: unknown; readonly sent: boolean; readonly waited: boolean }

export interface RestartCall<T> {
  /** A second try cannot do a thing twice: a read, or a write whose key the host takes once, also after a restart. */
  readonly repeat: boolean;
  /** Throws only what the caller's own side refused: nothing was sent, and no later try can go. */
  send(): Promise<Tried<T>>;
  /** Whether an Ovis answers at the address again. Ends by itself. Throws as `send` does, and when another program answers there. */
  back(): Promise<boolean>;
  /** Ends early once the call is stopped. */
  pause(ms: number): Promise<void>;
  /** The caller gave up on its call. */
  stopped(): boolean;
}

/**
 * How long a call waits for its Ovis. A restart on the PC this was measured on (918 of them in 21 days) took 2.6 s in the
 * middle, 3.3 s for 95 of 100, and 15.5 s at the longest.
 */
export const RESTART_WAIT_MS = 30_000;
const FIRST_PAUSE_MS = 250;
const LONGEST_PAUSE_MS = 1_000;

/** The wait of one client. Its calls share it, so that calls which wait at the same time tell of it once. */
export class RestartWait {
  private waiting = 0;

  constructor(readonly waitMs: number, private readonly now: () => number, private readonly tell: () => void) {}

  async through<T>(call: RestartCall<T>): Promise<{ readonly answer: T } | { readonly gaveUp: GaveUp }> {
    const first = await call.send();
    if ("answer" in first) return first;
    const { error } = first.lost;
    const sent = !first.lost.unsent;
    if (!call.repeat || this.waitMs <= 0 || call.stopped()) return { gaveUp: { error, sent, waited: false } };
    if (this.waiting === 0) this.tell();
    this.waiting += 1;
    try {
      return await this.again(call, error, sent);
    } finally {
      this.waiting -= 1;
    }
  }

  private async again<T>(call: RestartCall<T>, error: unknown, sentBefore: boolean): Promise<{ readonly answer: T } | { readonly gaveUp: GaveUp }> {
    const end = this.now() + this.waitMs;
    let sent = sentBefore;
    for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
      const left = end - this.now();
      if (left <= 0) return { gaveUp: { error, sent, waited: true } };
      await call.pause(Math.min(pause, left));
      if (call.stopped()) return { gaveUp: { error, sent, waited: false } };
      try {
        if (!await call.back()) continue;
        if (call.stopped()) return { gaveUp: { error, sent, waited: false } };
        const tried = await call.send();
        if ("answer" in tried) return tried;
        sent ||= !tried.lost.unsent;
      } catch {
        // the caller's side refuses to go on, or the address is another program's: what is known of the call is still that it was lost
        return { gaveUp: { error, sent, waited: false } };
      }
    }
  }
}
