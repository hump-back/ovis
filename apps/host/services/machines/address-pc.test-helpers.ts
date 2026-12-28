import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

/** The device token a PC saved by `saveAddressPc` is reached with: its server is sent `Device <token>`. */
export const ADDRESS_PC_TOKEN = "fictional-device-token-0123456789";

/** Saves a PC added by its address in a state folder, as an earlier run of the app left it: its registration and its token. */
export function saveAddressPc(stateDir: string, pc: { id: string; name: string; address: string; enabled: boolean; snapshot?: SessionSnapshot | null }): void {
  writeFileSync(join(stateDir, "address-pcs.json"), JSON.stringify([{ ...pc, kind: "address" }]));
  mkdirSync(join(stateDir, "address-pcs"), { recursive: true });
  writeFileSync(join(stateDir, "address-pcs", `${pc.id}.json`), JSON.stringify({ v: 1, token: ADDRESS_PC_TOKEN }), { mode: 0o600 });
}
