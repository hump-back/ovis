/**
 * One press (docs/account.md#adding-a-pc): this PC, in no account, takes the account service's word that `account` admitted
 * it, and binds itself to that account (POST /api/account/one-press, from the PC's own window or CLI).
 */
import type { DeviceStore } from "../services/access/devices.ts";
import type { OnePressRelay } from "./relay-port.ts";
import { AccountServiceRefusal, type AccountMailbox } from "./mailbox.ts";

export interface PressServices {
  readonly devices: DeviceStore;
  readonly relay: OnePressRelay;
  readonly accountMailbox: AccountMailbox;
}

export interface PressRefusal { readonly code: string; readonly message: string; readonly status: number }

export type PressOutcome = { readonly account: string } | { readonly refused: PressRefusal };

const refuse = (code: string, message: string, status: number): { readonly refused: PressRefusal } => ({ refused: { code, message, status } });
/** Said where the account service refuses a one-press add because the account keeps a signed list, which this Ovis no longer follows. */
export const LIST_ADD_ONLY = "This account keeps a signed list of its devices, which this Ovis no longer follows, so it cannot add this PC.";
const SET_UP_FOR_ANOTHER = "This PC was set up for another account. Sign in to that one, or add this PC again.";

export async function pressOnce(services: PressServices, account: string): Promise<PressOutcome> {
  const { devices, relay, accountMailbox } = services;
  // the account the owner's browser is signed in to must be the one named for this PC, which a press never sets
  if (relay.savedRelayAccount() !== account) return refuse("account_mismatch", SET_UP_FOR_ANOTHER, 409);
  if (devices.account() !== null) return refuse("in_account", "This PC is already in an account", 409);
  // a Revoke all, a reset or a denial while the service answers raises this: the press then binds nothing (PADD-1).
  // Read before the first thing this press asks of the account service, so one that ends while any of it is out counts
  const generation = devices.gen();
  // a relay identity reset meanwhile makes this another PC to the account service: its answer was for the old one
  const identity = relay.currentIdentity()?.server_id ?? null;
  let admitted: Awaited<ReturnType<AccountMailbox["admission"]>>;
  try { admitted = await accountMailbox.admission(account); }
  catch (error) {
    // an account with a signed list: the account service takes no admission for it
    if (error instanceof AccountServiceRefusal && error.status === 409 && error.code === "list_add") return refuse("list_add", LIST_ADD_ONLY, 409);
    // a listing an invite made is offered Add for ten minutes: asking again past them waits for nothing
    if (error instanceof AccountServiceRefusal && error.code === "listing_expired") return refuse("listing_expired", "Your devices no longer offer Add for this PC: its card ran out 10 minutes after it was listed", 409);
    return refuse("account_unavailable", error instanceof Error ? error.message : String(error), 503);
  }
  if (admitted === null) return refuse("no_admission", "The account service did not admit this PC in one press", 404);
  // the service's word counts only for the account named here (G1)
  if (admitted.account !== account) return refuse("account_mismatch", "The account service answered for another account", 502);
  // the listing is what this PC's place in the account is checked by from now on: an add that names none gives it no standing
  const listing = admitted.listing_id;
  if (listing === undefined) return refuse("listing_unnamed", "The account service named no listing for this add", 502);
  // what the PC was named for, or its account, may have changed while the service answered: decided again now
  if (relay.savedRelayAccount() !== account) return refuse("account_mismatch", SET_UP_FOR_ANOTHER, 409);
  if (devices.account() !== null) return refuse("in_account", "This PC is already in an account", 409);
  if ((relay.currentIdentity()?.server_id ?? null) !== identity) return refuse("identity_changed", "This PC's relay identity was reset while it was being added. Add it again.", 409);
  if (devices.gen() !== generation) return refuse("revoked", "Every device was revoked on this PC while it was being added. Add it again.", 409);
  // the owner adds this PC: where its list is gone, it keeps a new one from here (its gate stays closed)
  devices.startOver();
  devices.bindByService(account, listing);
  const binding = devices.serviceBinding();
  await accountMailbox.readSnapshot();
  // the account may have stopped listing this PC during that first read: then it is in no account, and says so
  if (devices.serviceBinding() !== binding) return refuse("not_listed", "The account removed this PC while it was being added", 409);
  // bound: the add is complete, on this PC's own scoped word (account#57), so the account never shows it only listed
  await accountMailbox.complete(account, listing);
  if (devices.serviceBinding() !== binding) return refuse("not_listed", "The account removed this PC while it was being added", 409);
  return { account };
}

/** How long after a one-press ask that found no admission yet this PC counts as waiting for an Add. */
export const WAITING_FOR_ADD_MS = 30_000;

/** When this PC's own window or CLI last asked for its one-press admission and was told to wait, by its device store. */
const lastWaits = new WeakMap<DeviceStore, number>();

/**
 * Notes what a one-press ask from this PC's window or CLI (`ovis add`, `ovis join`) got: no admission yet, or the
 * account service not answering, means it is still waiting for Add on a device of the account (they ask every 6 to 15
 * seconds); anything else ends that.
 */
export function notePressAsk(devices: DeviceStore, outcome: PressOutcome, now = Date.now()): void {
  if ("refused" in outcome && (outcome.refused.code === "no_admission" || outcome.refused.code === "account_unavailable")) lastWaits.set(devices, now);
  else lastWaits.delete(devices);
}

/** Whether something on this PC is waiting for Add on a device of its account right now (GET /api/account/status). */
export function waitingForAdd(devices: DeviceStore, now = Date.now()): boolean {
  const at = lastWaits.get(devices);
  return at !== undefined && now - at < WAITING_FOR_ADD_MS && devices.account() === null;
}
