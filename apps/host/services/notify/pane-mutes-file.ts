import { join } from "node:path";

import { LOCAL_MACHINE, type MachineEvent } from "../../../../packages/protocol/machines.ts";
import { isJsonObject } from "../../platform/http.ts";
import { readStateDocument, writeStateDocument } from "../../platform/state-document.ts";
import type { PreferenceStore } from "../preferences.ts";
import { type HerdrLife, PaneMutes, type MuteRow } from "./pane-mutes.ts";

const isLife = (value: unknown): value is HerdrLife => isJsonObject(value) && typeof value["place"] === "string" && typeof value["life"] === "string";

/**
 * The mutes of `preferences` kept on their panes (pane-mutes.ts). The terminals are in a file of their own beside
 * muted-panes.json, which a release from before them leaves alone; without it the next roster names them anew.
 * `herdr`: this PC's as its roster was just read.
 */
export function keepPaneMutes(stateDir: string, preferences: PreferenceStore, herdr: () => HerdrLife | undefined = () => undefined) {
  const path = join(stateDir, "muted-terminals.json");
  const mutes = new PaneMutes({
    muted: () => preferences.get().muted_panes ?? [],
    mute: (keys) => { preferences.set({ settings: {}, muted_panes: keys }); },
    kept: () => {
      try {
        const read = readStateDocument(path);
        const { terminals, herdrs } = read.kind === "json" && isJsonObject(read.value) ? read.value : {};
        return {
          terminals: isJsonObject(terminals) ? Object.fromEntries(Object.entries(terminals).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")) : {},
          herdrs: isJsonObject(herdrs) ? Object.fromEntries(Object.entries(herdrs).filter((entry): entry is [string, HerdrLife] => isLife(entry[1]))) : {},
        };
      } catch (error) { console.warn(`Cannot read ${path}:`, error); return { terminals: {}, herdrs: {} }; }
    },
    keep: (kept) => {
      try { writeStateDocument(path, `${JSON.stringify(kept, null, 2)}\n`, false); return true; }
      catch (error) { console.warn(`Cannot save ${path}:`, error); return false; }
    },
  });
  return {
    roster: (machineId: string, panes: readonly MuteRow[], askedAt?: number) => { mutes.roster(machineId, panes, askedAt, machineId === LOCAL_MACHINE ? herdr() : undefined); },
    resetLocal: () => { mutes.resetLocal(); },
    heard: (event: MachineEvent) => { mutes.heard(event); },
    stop: preferences.subscribe(() => { mutes.changed(Date.now()); }),
  };
}
