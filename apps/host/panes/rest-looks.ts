/**
 * The rests of an agent the runtime calls at rest while it asks its person something (`asksAtRest`, Pi on herdr). What such
 * a rest means is on the screen: so each one is told only once a read of the screen begun after it said something, a card or
 * none (card-waits.ts), or LOOK_MS later where none did and none is under way. A rest looked at is not read again: one read for each, no matter
 * how long the pane rests. One nobody told is looked at too, as a pane at rest when the server started, or one herdr moved.
 *
 * The rest told over a card can come after the card was answered: herdr takes half a second to tell it. So one told soon
 * after an answer (`answered`) waits RESUME_MS from it, as a wait does (card-waits.ts), for the agent to be told at work, and
 * only a look begun after that counts: the next question may have opened since an earlier one, with no work told between.
 */
import { FAILED_READS_END, RESUME_MS } from "./card-waits.ts";

/** how long a rest waits for its look: past the next sweep of every pane, for a read that failed */
export const LOOK_MS = 5_000;

/** `looked`: when the last read that said something of it began. `looking`: one began in the sweep under way. `late`: LOOK_MS passed meanwhile */
interface Rest { looked?: number; looking?: boolean; late?: boolean; tell?: (() => void) | undefined; cancel?: () => void }

const later = (ms: number, run: () => void): () => void => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => { clearTimeout(timer); };
};

export class RestLooks {
  private readonly rests = new Map<string, Rest>();
  /** when a card of the pane was last answered, until its agent is told at work */
  private readonly answers = new Map<string, number>();
  /** how many reads of the pane in a row said nothing, however often the runtime told of its rest since */
  private readonly failures = new Map<string, number>();

  constructor(private readonly schedule: (ms: number, run: () => void) => () => void = later, private readonly now: () => number = () => performance.now()) {}

  /** A card of the pane is being answered, or was just now. */
  answered(paneId: string): void {
    this.answers.set(paneId, this.now());
  }

  /** The runtime called the pane at rest: `tell` is run once, after its look, or now where none is to come. */
  told(paneId: string, tell: () => void): void {
    const before = this.rests.get(paneId);
    before?.cancel?.();
    // a read under way is still waited for, though it began before this
    const rest: Rest = { looking: before?.looking === true, tell };
    this.rests.set(paneId, rest);
    if (this.owes(paneId)) rest.cancel = this.schedule(LOOK_MS, () => { if (rest.looking) rest.late = true; else this.tell(rest); });
    else this.tell(rest);
  }

  /** The pane has another address. What nobody was told of its rest is told there by `tell`, after a look by the next sweep that lists it, and as late after an answer. */
  moved(from: string, to: string, tell: () => void): void {
    const answered = this.answers.get(from);
    if (answered !== undefined) this.answers.set(to, answered);
    if (this.waits(from)) this.told(to, tell);
  }

  /** Whether the pane, at rest now, has still to be looked at: until a read says something, or so many said nothing that none will. */
  owes(paneId: string): boolean {
    return this.rests.get(paneId)?.looked === undefined && (this.failures.get(paneId) ?? 0) < FAILED_READS_END;
  }

  /** A read of the resting pane begins. What is returned takes whether it said anything, and counts for this rest only. */
  begin(paneId: string): (said: boolean) => void {
    const rest: Rest = this.rests.get(paneId) ?? {};
    const began = this.now();
    rest.looking = true;
    this.rests.set(paneId, rest);
    return (said) => {
      if (!said) { this.failures.set(paneId, (this.failures.get(paneId) ?? 0) + 1); return; }
      rest.looked = began;
      this.failures.delete(paneId);
    };
  }

  /** Reads the screen of the resting pane. */
  async look<Found>(paneId: string, read: () => Promise<Found | undefined>): Promise<Found | undefined> {
    const said = this.begin(paneId);
    const found = await read();
    said(found !== undefined);
    return found;
  }

  /** Whether a rest told of the pane waits for its look. */
  waits(paneId: string): boolean {
    return this.rests.get(paneId)?.tell !== undefined;
  }

  /** Tells the pane's rest now, looked at or not. */
  tellNow(paneId: string): void {
    const rest = this.rests.get(paneId);
    if (rest) this.tell(rest);
  }

  /** A sweep is over, and what its reads found is known everywhere: tells the rests they looked at, and the late ones. One looked at too soon after an answer is owed another look, once that time is over. */
  settle(): void {
    for (const [paneId, rest] of [...this.rests]) {
      rest.looking = false;
      if (!rest.tell) continue;
      if (rest.looked === undefined) { if (rest.late) this.tell(rest); continue; }
      const resumes = (this.answers.get(paneId) ?? -Infinity) + RESUME_MS;
      if (rest.looked >= resumes) { this.tell(rest); continue; }
      const again = (): void => { if (rest.tell) this.told(paneId, rest.tell); };
      const left = resumes - this.now();
      if (left <= 0) { again(); continue; }
      rest.cancel?.();
      rest.cancel = this.schedule(left, again);
    }
  }

  private tell(rest: Rest): void {
    const { tell } = rest;
    rest.cancel?.();
    rest.tell = undefined;
    tell?.();
  }

  /** The pane is at rest no longer, or gone: what was not told of that rest is told to nobody. */
  forget(paneId: string): void {
    this.rests.get(paneId)?.cancel?.();
    this.rests.delete(paneId);
    this.answers.delete(paneId);
    this.failures.delete(paneId);
  }

  clear(): void {
    for (const paneId of [...this.rests.keys(), ...this.answers.keys(), ...this.failures.keys()]) this.forget(paneId);
  }
}
