/**
 * Formal TLA-ts model of `RestartWait` (`packages/sdk/restart.ts`).
 *
 * Imports and drives the production `RestartWait` class directly, between one client whose calls share it and one
 * address at which an Ovis takes calls, answers them, goes away and comes back. A call reaches an Ovis that is there or
 * is refused by an address where nothing listens; the Ovis takes it, answers it, or goes away before or after it took it.
 * It writes the keys it took down, and forgets everything else.
 *
 * Verifies:
 * - `nothingHappensTwice`: a write is done at most once, and one without a kept key is sent at most once.
 * - `whatIsToldIsTrue`, judged as each call ends: an answered write was done once; a write that is told to be unsent was
 *   not done; a call gives up on an Ovis only at the end of the wait, unless it may not be repeated, its caller stopped it,
 *   or the caller's side refused; it never gives up on an Ovis that its last look found; a stopped call is not sent again;
 *   and while calls wait, that is said once.
 * - `everyWaitEnds`: once the wait is over and nothing is under way, no call is left.
 *
 * Bounds: a wait of 2 pauses; 1 call that is a read, a write with a kept key or a write without one, with 2 outages, a
 * caller that stops it and a side that refuses; or such a write with a kept key or a read, and a read beside it, with 1
 * outage. With `--full` the call beside it is of any kind, and one of them is stopped. Left out: what the host promises of each key
 * (`apps/host/core/restart-keys.contract.test.ts`), which call is of which kind (`packages/sdk/calls.ts`), how a lost
 * request is told from a refusal (`packages/sdk/restart.test.ts`), and another Ovis that takes the same address. Another
 * program that takes it ends a wait as the caller's own side does (`callerSideShuts`).
 *
 * Traceability: `packages/sdk/restart.ts`, `packages/sdk/transport.ts`
 */
import { RestartWait, type GaveUp, type Tried } from "../packages/sdk/restart.ts";
import { FULL } from "./bounds.ts";

type Kind = "read" | "keyed" | "never";
interface Call { readonly id: number; readonly kind: Kind; sent: number; done: number; stopped: boolean; began: number | null; waits: boolean; found: boolean; over: boolean }
interface Request { readonly call: Call; readonly answer: (tried: Tried<"ok">) => void; readonly refuse: () => void; taken: boolean }
interface Pause { readonly until: number; readonly call: Call; readonly end: () => void }

/** the pauses of a wait of 600 ms: 250, and the 350 that are left of the next */
const WAIT_MS = 600;

const calls: Call[] = [];
const requests: Request[] = [];
const looks: { readonly call: Call; readonly answer: (back: boolean) => void; readonly refuse: () => void }[] = [];
const pauses: Pause[] = [];
/** the keys the Ovis wrote down: an outage leaves them */
const kept: number[] = [];
let up = true;
let outages = 0;
/** it was said that a call waits, and one still does */
let told = false;
let now = 0;
/** the caller's own side refuses from now on, as a command does where nothing answers as an Ovis (host_unverified) */
let shut = false;
let violation: string | null = null;

const wait = new RestartWait(WAIT_MS, () => now, () => {
  if (told) violation ??= "the same wait was told twice";
  told = true;
});

function over(call: Call, ended: { readonly answer: "ok" } | { readonly gaveUp: GaveUp }): void {
  call.over = true;
  call.waits = false;
  if (!calls.some((one) => one.waits)) told = false;
  if ("answer" in ended) {
    if (call.kind !== "read" && call.done !== 1) violation ??= "an answered write was not done once";
    return;
  }
  const { sent, waited } = ended.gaveUp;
  if (!sent && call.done > 0) violation ??= "a write that was done is told to be unsent";
  if (sent && call.sent === 0) violation ??= "a call that never left is told to be sent";
  if (waited && call.found) violation ??= "a call gave up on an Ovis that it had found";
  if (waited && (call.began === null || now - call.began < WAIT_MS)) violation ??= "a call gave up before the wait ended";
  if (!waited && call.kind !== "never" && !call.stopped && !shut) violation ??= "a call that may be repeated gave up at once";
}

/** A call of the client begins. */
export const callBegins = (kind: Kind): void => {
  const [first] = calls;
  if (calls.length >= 2 || (first && ((first.over && up) || outages > 1 || shut || first.stopped || (!FULL && (kind !== "read" || first.kind === "never"))))) return;
  const call: Call = { id: calls.length + 1, kind, sent: 0, done: 0, stopped: false, began: null, waits: false, found: false, over: false };
  calls.push(call);
  void wait.through<"ok">({
    repeat: kind !== "never",
    send: () => new Promise<Tried<"ok">>((answer, reject) => {
      call.found = false;
      if (shut) { reject(new Error("refused here")); return; }
      if (call.stopped) violation ??= "a stopped call was sent";
      if (!up) {
        call.began ??= now;
        answer({ lost: { error: null, unsent: true } });
        return;
      }
      call.sent += 1;
      requests.push({ call, answer, refuse: () => { reject(new Error("refused here")); }, taken: false });
    }),
    back: () => new Promise<boolean>((answer, reject) => { looks.push({ call, answer, refuse: () => { reject(new Error("refused here")); } }); }),
    pause: (ms) => new Promise<void>((end) => {
      call.waits = true;
      if (!told) violation ??= "a call waits and does not say so";
      pauses.push({ until: now + ms, call, end });
    }),
    stopped: () => call.stopped,
  }).then((ended) => { over(call, ended); }, () => {
    call.over = true;
    if (!shut) violation ??= "a call threw where nothing refused it";
  });
};

/** The Ovis takes a call that reached it: it does it, unless it wrote its key down already. */
export const ovisTakes = (): void => {
  const request = requests.find(({ taken }) => !taken);
  if (!up || !request) return;
  request.taken = true;
  const { call } = request;
  if (call.kind === "read" || (call.kind === "keyed" && kept.includes(call.id))) return;
  call.done += 1;
  if (call.kind === "keyed") kept.push(call.id);
};

export const ovisAnswers = (): void => {
  const at = requests.findIndex(({ taken }) => taken);
  if (!up || at < 0) return;
  requests.splice(at, 1)[0]!.answer({ answer: "ok" });
};

/** It goes away: every call it holds is lost, whether it was taken or not. */
export const ovisGoes = (): void => {
  if (!up || outages >= (calls.length > 1 ? 1 : 2) || (calls.length > 0 && calls.every((call) => call.over))) return;
  up = false;
  outages += 1;
  for (const { call, answer } of requests.splice(0)) {
    call.began ??= now;
    answer({ lost: { error: null, unsent: false } });
  }
};
export const ovisReturns = (): void => { up ||= calls.length === 0 || calls.some((call) => !call.over); };

/** A look at the address is answered as things are. */
export const lookAnswered = (): void => {
  const look = looks.shift();
  if (!look) return;
  if (shut) { look.refuse(); return; }
  look.call.found = up;
  look.answer(up);
};

/** Time passes to the end of the next pause. */
export const pauseEnds = (): void => {
  const next = [...pauses].sort((one, other) => one.until - other.until)[0];
  if (!next) return;
  pauses.splice(pauses.indexOf(next), 1);
  now = Math.max(now, next.until);
  next.end();
};

/** The caller stops its first call that still runs: its pause ends early. */
export const callerStops = (): void => {
  const call = calls.find((one) => !one.over && !one.stopped);
  if (!call || (!FULL && calls.length > 1)) return;
  call.stopped = true;
  for (const pause of pauses.filter((one) => one.call === call)) {
    pauses.splice(pauses.indexOf(pause), 1);
    pause.end();
  }
};

export const callerSideShuts = (): void => {
  if (calls.length !== 1 || calls[0]!.over) return;
  shut = true;
};

export const nothingHappensTwice = (): boolean => calls.every((call) => call.done <= 1 && (call.kind !== "never" || call.sent <= 1));
export const whatIsToldIsTrue = (): boolean => violation === null;
/** A pause past the wait's end would keep its call for ever. */
export const everyWaitEnds = (): boolean =>
  pauses.every(({ call, until }) => call.began !== null && until <= call.began + WAIT_MS)
  && (requests.length > 0 || looks.length > 0 || pauses.length > 0 || calls.every((call) => call.over));
