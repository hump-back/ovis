/**
 * Another PC's own Ovis that this one reaches from any network (apps/host/routes/tunnel.ts), added with the code that PC
 * shows. It is kept among the PCs added by their address, under one that leads nowhere: an older Ovis reads that list too,
 * and does not start over a PC that it cannot place.
 */
import type { PcCode } from "../../../../next/server/pc-code.ts";
import type { AddressPcFailure } from "../../../../packages/protocol/machines.ts";

export interface PcWays {
  /** Where the PC `id` is asked, whether the way to it stands or not. Undefined where there is none, or not yet. */
  door(id: string): string | undefined;
  /** Which PC is to be found at one of these addresses: this one itself (null), or one that is reached. Undefined for a new one. */
  at(addresses: readonly string[]): string | null | undefined;
  /** Whether the way to the PC `id` stands now: it lets this one in then. */
  stands(id: string): boolean;
  /** Whether what this PC gets in with at the PC `id` is still kept. */
  has(id: string): boolean;
  /** Gets in at the PC of this code under `label`, which is reached as `id` from then on, whatever that was before; or why not. */
  join(id: string, code: PcCode, label: string): Promise<AddressPcFailure | null>;
  leave(id: string): void;
}

const NOWHERE = ".tunnel.invalid";
export const wayAddress = (id: string): string => `https://${id}${NOWHERE}`;
export const isWay = (address: string | undefined): boolean => address?.endsWith(NOWHERE) === true;
