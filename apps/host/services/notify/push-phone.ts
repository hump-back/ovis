/** One phone app at several addresses of this PC: which of its records are the same phone, which may change each other, and which one rings. */
import { type PushServiceOptions, type PushSubscriptionRecord, RELAY_ENDPOINT_PATH } from "./push-payload.ts";

/** Two endpoints of one phone app: it has one key pair for all it registers at the push relay. A browser makes one for each subscription. */
export function samePhoneApp(a: PushSubscriptionRecord, b: PushSubscriptionRecord): boolean {
  return a.keys.p256dh === b.keys.p256dh && a.keys.auth === b.keys.auth
    && [a, b].every(({ endpoint }) => RELAY_ENDPOINT_PATH.test(new URL(endpoint).pathname));
}

type Owner = PushSubscriptionRecord["device_id"];

export function phoneAddresses(options: Pick<PushServiceOptions, "canAnswer" | "canDeliver">) {
  const delivers = ({ device_id }: PushSubscriptionRecord): boolean => options.canDeliver?.(device_id) !== false;
  /**
   * Whether the sign-in `by` may change what another address of its phone holds. A pairing's alerts are its own: no other
   * pairing changes them. The PC's own sign-in (null) is one person with each of them, as is a pairing that drives with it;
   * one that only watches changes nothing but its own.
   */
  const reaches = (by: Owner, { device_id: holder }: PushSubscriptionRecord): boolean =>
    holder === by || typeof by !== "string" || (typeof holder !== "string" && (options.canAnswer?.(by) ?? true));
  return {
    /** What else `by` ends of the phone with `named`, the record it turns alerts off by. */
    endsWith: (named: PushSubscriptionRecord, held: PushSubscriptionRecord): boolean => samePhoneApp(held, named) && reaches(named.device_id, held),

    /**
     * What else `by` changes of the phone as it registers `subscription`. Paired again at an address, it is there in place
     * of the pairing before (`previous`), whose others it takes over: nobody on the phone could turn them off any more.
     */
    changedWith(by: Owner, subscription: PushSubscriptionRecord, previous: PushSubscriptionRecord | undefined) {
      const former = typeof by === "string" && previous && samePhoneApp(previous, subscription) ? previous.device_id : undefined;
      const takenOver = (held: PushSubscriptionRecord): boolean => typeof former === "string" && held.device_id === former;
      return { takenOver, changes: (held: PushSubscriptionRecord): boolean => samePhoneApp(held, subscription) && (reaches(by, held) || takenOver(held)) };
    },

    /** Whether `is` holds for `held` itself or for any other address of its phone. */
    anyOfPhone: (all: Iterable<PushSubscriptionRecord>, held: PushSubscriptionRecord, is: (one: PushSubscriptionRecord) => boolean): boolean =>
      [...all].some((one) => (one.endpoint === held.endpoint || samePhoneApp(one, held)) && is(one)),

    /**
     * For one alert: of the addresses it is to be sent to, every browser and one of each phone, as each of them rings the
     * same phone. Decided as it is sent, since they may want another kind of it or wait another time, and one may be turned
     * off meanwhile: the first to be sent rings the phone, the last registered where several are, and only that one is
     * tried again. One whose sign-in lost its access leaves that to another.
     */
    oncePerPhone(phoneOf: (held: PushSubscriptionRecord) => string) {
      const rungBy = new Map<string, string>();
      return (to: readonly PushSubscriptionRecord[]): PushSubscriptionRecord[] => {
        for (const one of [...to].reverse()) if (delivers(one) && !rungBy.has(phoneOf(one))) rungBy.set(phoneOf(one), one.endpoint);
        return to.filter((one) => rungBy.get(phoneOf(one)) === one.endpoint);
      };
    },
  };
}
