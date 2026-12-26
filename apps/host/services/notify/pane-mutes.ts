/**
 * Keeps each mute (`muted_panes`, packages/protocol/preferences.ts) on the pane it was made for. The list names panes by
 * their ID, which a move changes and which is given out again once its pane is gone; a terminal's ID does neither. So the
 * terminal behind each muted pane is kept beside the list: a mute goes where its terminal goes, leaves with it, and
 * never passes to another terminal under the same pane ID. A herdr that starts again gives each pane back under its ID
 * in a new terminal: there, and only there, a mute stays with the ID. The file is `pane-mutes-file.ts`'s.
 */
import { LOCAL_MACHINE, paneStorageId, type MachineEvent } from "../../../../packages/protocol/machines.ts";

export interface MuteRow { readonly pane_id: string; readonly terminal_id?: string | undefined }

/** The herdr a roster was read from: where it listens, and which of its lives this is (`herdr_lifetime`). */
export interface HerdrLife { readonly place: string; readonly life: string }

export interface KeptTerminals {
  /** by the muted pane's key */
  readonly terminals: Readonly<Record<string, string>>;
  /** the herdr each PC's were read from, by the PC's ID */
  readonly herdrs: Readonly<Record<string, HerdrLife>>;
}

export interface PaneMutesPorts {
  /** the shared list as it is saved now */
  muted(): readonly string[];
  /** saves a changed list for every browser; `changed` may be told of it before this returns */
  mute(keys: string[]): void;
  /** the terminals kept by an earlier start */
  kept(): KeptTerminals;
  /** whether they were saved */
  keep(kept: KeptTerminals): boolean;
}

const same = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((key, index) => key === right[index]);
const onPc = (key: string, machineId: string): boolean => machineId === LOCAL_MACHINE ? !key.startsWith("remote:") : key.startsWith(paneStorageId(machineId, ""));

/** the terminal under each pane, by the pane's key: "" where it has none */
const terminalsOf = (machineId: string, panes: readonly MuteRow[]): Map<string, string> => new Map(panes.map((pane) => [paneStorageId(machineId, pane.pane_id), pane.terminal_id ?? ""]));

/** the name of a terminal that is not there any more, and none's: herdr-core counts them from t1 on every PC */
const GONE = "gone";

const NO_PAGES = { panes: new Map<string, string>(), life: undefined };

const sameLife = (left: HerdrLife | undefined, right: HerdrLife | undefined): boolean => left?.place === right?.place && left?.life === right?.life;

export class PaneMutes {
  private listed: readonly string[];
  private terminals: ReadonlyMap<string, string>;
  /** the herdr each PC's last roster was read from */
  private herdrs: ReadonlyMap<string, HerdrLife>;
  /** the last save of them failed: the next roster tries again */
  private unsaved = false;
  /** when each pane no roster has shown yet was muted, and the life of herdr its terminal was told from: a roster asked for before then says nothing of it */
  private readonly unseen = new Map<string, { readonly at: number; readonly life: string | undefined }>();
  /** the terminal under each pane as last told, by the pane's key */
  private readonly shown = new Map<string, ReadonlyMap<string, string>>();
  /** where each terminal was in the last roster that counted, by the PC's ID: a herdr that starts again gives the panes back there */
  private readonly last = new Map<string, ReadonlyMap<string, string>>();
  /** the terminal under each pane of this PC as its pages were last shown it: they read it on their own, and can be ahead of the collector's roster */
  private onPages: { readonly panes: ReadonlyMap<string, string>; readonly life: string | undefined } = NO_PAGES;

  constructor(private readonly ports: PaneMutesPorts) {
    this.listed = [...ports.muted()];
    const kept = ports.kept();
    this.terminals = new Map(Object.entries(kept.terminals).filter(([key]) => this.listed.includes(key)));
    this.herdrs = new Map(Object.entries(kept.herdrs));
  }

  /** The saved list may have changed: a browser muted or unmuted a pane. */
  changed(at: number): void {
    const next = this.ports.muted();
    if (same(next, this.listed)) return;
    const terminals = new Map([...this.terminals].filter(([key]) => next.includes(key)));
    for (const key of next) {
      if (this.listed.includes(key)) continue;
      const rostered = [...this.shown.values()].find((panes) => panes.has(key))?.get(key);
      const paged = this.onPages.panes.get(key), terminal = paged ?? rostered;
      if (rostered === undefined || terminal !== rostered) this.unseen.set(key, { at, life: paged === undefined ? undefined : this.onPages.life });
      if (terminal !== undefined && terminal !== "") terminals.set(key, terminal);
    }
    this.listed = [...next];
    this.bind(terminals);
  }

  /**
   * Every pane of a PC as just read, asked for at `askedAt`: one muted since then is left as it is. A move needs no word of
   * its own: each brings a roster, which has the terminal under its new pane ID, and a move heard after that roster is old
   * news. `herdr` is absent where nothing proves which one it is, and then a roster with no pane at all changes nothing. A
   * proven one has none left: both runtimes list every pane in their first answer after a start.
   */
  roster(machineId: string, panes: readonly MuteRow[], askedAt = Infinity, herdr?: HerdrLife): void {
    const at = terminalsOf(machineId, panes), where = new Map<string, string>();
    for (const [key, terminal] of at) if (terminal !== "" && !where.has(terminal)) where.set(terminal, key);
    this.shown.set(machineId, at);
    if (panes.length === 0 && herdr === undefined) return;
    const before = this.herdrs.get(machineId);
    if (herdr !== undefined && !sameLife(before, herdr)) {
      if (before !== undefined && before.life !== herdr.life) this.rename(machineId, before.place === herdr.place ? at : undefined, where, herdr.life);
      this.herdrs = new Map([...this.herdrs, [machineId, herdr]]);
      if ([...this.terminals.keys()].some((key) => onPc(key, machineId))) this.unsaved = true;
    }
    this.last.set(machineId, where);
    const next = new Set<string>(), terminals = new Map(this.terminals), gone = new Map(this.terminals);
    const newer = (key: string): boolean => (this.unseen.get(key)?.at ?? -Infinity) >= askedAt;
    for (const key of this.listed) {
      if (!onPc(key, machineId) || newer(key)) { next.add(key); continue; }
      this.unseen.delete(key);
      const now = at.get(key), terminal = this.terminals.get(key);
      if (now !== undefined && (now === "" || terminal === undefined || now === terminal)) {
        next.add(key);
        if (now !== "") terminals.set(key, now);
        continue;
      }
      const moved = terminal === undefined ? undefined : where.get(terminal);
      if (terminal === undefined || moved === undefined) { gone.set(key, GONE); continue; }
      // that number is another terminal's by now: the next roster has where this one went
      if (newer(moved)) { next.add(key); continue; }
      next.add(moved);
      terminals.set(moved, terminal);
    }
    this.save([...next], terminals, gone);
  }

  /**
   * Another life of herdr. The same herdr started again: each muted terminal has the name now of the one under the number
   * where it was last, and one that the last roster did not have was gone before. An update of herdr that hands its
   * terminals on keeps their names, and then one that is not there has closed. Another herdr (`at` undefined) has none of
   * them, though a terminal of its own can have the same name.
   */
  private rename(machineId: string, at: ReadonlyMap<string, string> | undefined, where: ReadonlyMap<string, string>, life: string): void {
    const last = this.last.get(machineId), terminals = new Map(this.terminals);
    const former = [...this.terminals].filter(([key, terminal]) => terminal !== GONE && onPc(key, machineId) && this.unseen.get(key)?.life !== life);
    if (at !== undefined && [...last?.keys() ?? former.map(([, terminal]) => terminal)].some((terminal) => where.has(terminal))) return;
    for (const [key, terminal] of former) {
      const back = last === undefined || this.unseen.has(key) ? key : last.get(terminal);
      terminals.set(key, (back === undefined ? undefined : at?.get(back)) || GONE);
    }
    this.terminals = terminals;
  }

  /** The PCs this server reaches: its list also holds the mutes of their panes, whose terminals are known before the first mute. One that is away keeps its own. */
  heard(event: MachineEvent): void {
    if (event.type !== "machines") return;
    for (const { id, state, snapshot, address, relay } of event.machines) {
      if (state !== "connected" || snapshot === null) continue;
      const life = typeof snapshot.herdr_lifetime === "string" && snapshot.herdr_lifetime !== "" ? snapshot.herdr_lifetime : undefined;
      if (id === LOCAL_MACHINE) this.onPages = { panes: terminalsOf(id, snapshot.panes), life };
      // compared with the saved one, so its form stays: a changed one would read as another herdr
      else this.roster(id, snapshot.panes, undefined, life === undefined ? undefined
        : { place: JSON.stringify([null, null, null, null, null, address, relay?.server_id]), life });
    }
  }

  /** Another herdr runs here now: the terminals told of were the former one's, and none is known until its first roster. */
  resetLocal(): void { this.shown.delete(LOCAL_MACHINE); this.onPages = NO_PAGES; }

  /** `gone`: the terminals as they were, but for those that are not there any more: what is known of them where the list cannot be saved */
  private save(next: string[], terminals: ReadonlyMap<string, string>, gone: ReadonlyMap<string, string>): void {
    const before = this.listed;
    if (!same(next, before)) {
      this.listed = next;
      try { this.ports.mute(next); }
      catch (error) { console.warn(`alerts: could not keep a mute with its pane: ${error instanceof Error ? error.message : String(error)}`); }
      // not saved: the next roster finds the same difference again, also after a new start of Ovis
      if (!same(this.ports.muted(), next)) { this.listed = before; this.bind(gone); return; }
    }
    this.bind(new Map([...terminals].filter(([key]) => next.includes(key))));
  }

  private bind(terminals: ReadonlyMap<string, string>): void {
    for (const key of this.unseen.keys()) if (!this.listed.includes(key)) this.unseen.delete(key);
    const before = this.terminals;
    if (!this.unsaved && before.size === terminals.size && [...terminals].every(([key, terminal]) => before.get(key) === terminal)) return;
    this.terminals = terminals;
    const herdrs = [...this.herdrs].filter(([machineId]) => [...terminals.keys()].some((key) => onPc(key, machineId)));
    this.unsaved = !this.ports.keep({ terminals: Object.fromEntries(terminals), herdrs: Object.fromEntries(herdrs) });
  }
}
