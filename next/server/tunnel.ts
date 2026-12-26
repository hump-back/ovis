import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import * as z from "zod/mini";
import { MOST_ADDRESSES } from "./pc-code.ts";
import { writePrivate } from "./private.ts";

/** Who comes with a key: the device that brought it, and what that device was known by then. A key stays its device's also once that is gone or has another key: whoever held it then may hold it still. */
const Bound = z.object({ device: z.string(), proof: z.string() });
type Bound = z.infer<typeof Bound>;
/** A PC that this one reaches: the secret of the key that it knows this one by, and where it is to be found. */
const Reached = z.object({ secret: z.string(), addresses: z.array(z.string()) });
export type Reached = z.infer<typeof Reached>;
/** What outlives a restart. `secret` and `shared` make the PC's address, so with others no phone finds it. `relays`: what the program chose, where nobody named one. */
const Kept = z.object({ secret: z.string(), shared: z.string(), relays: z.array(z.string()), keys: z.record(z.string(), Bound), pcs: z.optional(z.record(z.string(), Reached)) });

const Said = z.object({ lines: z.array(z.object({ relay: z.string(), address: z.string(), up: z.boolean() })) });
/** `door`: where that PC is asked, whether the way to it stands or not (next/connection/phone). */
const SaidOfPc = z.object({ pc: z.string(), state: z.object({ phase: z.string(), door: z.optional(z.string()) }), addresses: z.array(z.string()) });

/** Of a key whose device has another one now: no device is known by that. */
const REPLACED = "replaced";
/** So many keys one device may bring: a phone brings one, and another where it was signed out meanwhile or lost what it kept. */
const MOST_KEYS = 200;
/** What became of a key that a device brought: it is that device now, it is another one that still is, was another one, or this device has brought too many. */
export type Brought = "bound" | "taken" | "gone" | "many";

/** So long the program has to run until its next end counts as the first one. */
const WELL_MS = 60_000;
const MOST_WAIT_MS = 60_000;

const secret = (): string => randomBytes(32).toString("base64url");

/** What one end proves itself with, and the key that the other knows it by. */
export function newKey(): { secret: string; key: string } {
  const { d, x } = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
  return { secret: d!, key: x! };
}

/**
 * The way to this PC from any network: runs the program of next/connection, which holds the lines to the relays, and
 * keeps which key is whose. The program passes what comes on to `to`, with `pass` and the key that asks (`whose`). It
 * holds the ways from this PC to others too (`reach`).
 */
export class Tunnel {
  /** What the program shows where it brings a request, new at every start of Ovis. */
  readonly pass = secret();
  #kept: z.infer<typeof Kept>;
  #lines: z.infer<typeof Said>["lines"] = [];
  #program: Bun.Subprocess<"pipe", "pipe", "inherit"> | undefined;
  #waits: Timer | undefined;
  #ends = 0;
  #stopped = false;
  /** Whom the program lets in, and which PCs it reaches, as it was told last. */
  #told = "";
  #toldPcs = "[]";
  /** The key of a PC that comes with a code (`letIn`): nobody yet. */
  #guest: string | undefined;
  /** PCs that are reached until Ovis ends at the most. */
  readonly #passing = new Map<string, Reached>();
  readonly #ways = new Map<string, z.infer<typeof SaidOfPc>["state"]>();
  readonly #waiting = new Set<() => void>();

  /** `named`: the relays somebody named, none for the nearest free one. `stands`: whether that device is still one, and known by the same; asking leaves no trace. */
  constructor(private readonly file: string, private readonly command: readonly string[], private readonly named: readonly string[], private readonly stands: (bound: Bound) => boolean, private readonly onBack: (pc: string) => void = () => {}) {
    this.#kept = read(file) ?? { secret: secret(), shared: secret(), relays: [], keys: {} };
  }

  start(to: string): void {
    if (this.#stopped) return;
    const began = Date.now(), { OVIS_TOKEN: _, ...env } = process.env;
    const ended = (why: unknown): void => {
      this.#lines = [];
      this.#ways.clear();
      if (this.#stopped) return;
      this.#ends = Date.now() - began > WELL_MS ? 0 : this.#ends + 1;
      const wait = Math.min(MOST_WAIT_MS, 500 * 2 ** this.#ends);
      console.warn(`tunnel: the program ended (${String(why)}), started again in ${wait / 1000} s`);
      this.#waits = setTimeout(() => { this.start(to); }, wait);
    };
    let program: Bun.Subprocess<"pipe", "pipe", "inherit">;
    try { program = Bun.spawn([...this.command], { env, stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true }); }
    catch (error) { ended(error); return; }
    this.#program = program;
    this.#told = "";
    this.#toldPcs = "[]";
    this.#tell({ secret: this.#kept.secret, shared: this.#kept.shared, relays: this.named.length ? this.named : this.#kept.relays.length ? this.#kept.relays : ["free"], to, pass: this.pass });
    void this.#hear(program.stdout).catch((error: unknown) => { console.warn(`tunnel: ${String(error)}`); program.kill(); });
    void program.exited.then(ended);
  }

  /** Where this PC is to be found now, best first. */
  get addresses(): string[] {
    // two names may be of one relay
    return [...new Set(this.#lines.filter(({ address }) => address).sort((a, b) => Number(b.up) - Number(a.up)).map(({ address }) => address))].slice(0, MOST_ADDRESSES);
  }

  get devices(): string[] { return Object.values(this.#kept.keys).map(({ device }) => device); }

  /** From now on `key` is this device, and no other key is, unless it is or ever was another device's. */
  bind(key: string, bound: Bound): Brought {
    const { keys } = this.#kept, has = keys[key], own = Object.keys(keys).filter((old) => keys[old]!.device === bound.device);
    if (has && has.device !== bound.device) return this.stands(has) ? "taken" : "gone";
    if (!has && own.length >= MOST_KEYS) return "many";
    this.#keep({ keys: { ...keys, ...Object.fromEntries(own.map((old) => [old, { ...bound, proof: REPLACED }])), [key]: bound } });
    this.recheck();
    return "bound";
  }

  whose(key: string): Bound | undefined {
    const bound = Object.hasOwn(this.#kept.keys, key) ? this.#kept.keys[key] : undefined;
    return bound && this.stands(bound) ? bound : undefined;
  }

  /** Lets in who comes with this key, and is still nobody (`whose`); without one the last such key is out again. */
  letIn(key?: string): void { this.#guest = key; this.recheck(); }

  /** From now on there is this way to that PC, kept unless it is a `passing` one. */
  reach(pc: string, reached: Reached, passing = false): void {
    if (passing) this.#passing.set(pc, reached);
    else this.#keep({ pcs: { ...this.#kept.pcs, [pc]: reached } });
    this.#ways.delete(pc);
    this.recheck();
  }

  leave(pc: string): void {
    this.#ways.delete(pc);
    const { [pc]: kept, ...pcs } = this.#kept.pcs ?? {};
    if (!this.#passing.delete(pc) && kept) {
      // it is over also where that cannot be written down now: the next Ovis asks again who is in the list
      this.#kept = { ...this.#kept, pcs };
      try { this.#keep({}); } catch (error) { console.warn(`tunnel: what a PC was reached with is on the disk still: ${String(error)}`); }
    }
    this.recheck();
  }

  get pcs(): string[] { return Object.keys(this.#kept.pcs ?? {}); }

  /** Which PC is to be found at one of these addresses: this one itself (null), or one that it reaches. Undefined for a new one. */
  at(addresses: readonly string[]): string | null | undefined {
    const is = (known: readonly string[]): boolean => known.some((address) => addresses.includes(address));
    return is(this.addresses) ? null : Object.entries(this.#kept.pcs ?? {}).find(([, { addresses: known }]) => is(known))?.[0];
  }

  /** Where that PC is asked, whether the way to it stands now or not. */
  door(pc: string): string | undefined { return this.#ways.get(pc)?.door; }

  /** Whether the way to that PC stands now. */
  reaches(pc: string): boolean { return this.#ways.get(pc)?.phase === "connected"; }

  /** The same, for which it waits so long. */
  async arrives(pc: string, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (!this.reaches(pc) && Date.now() < until && !this.#stopped) await new Promise<void>((resolve) => {
      const look = (): void => { clearTimeout(late); this.#waiting.delete(look); resolve(); }, late = setTimeout(look, until - Date.now());
      this.#waiting.add(look);
    });
    return this.reaches(pc);
  }

  /** Whether a key is this device now. */
  knows(device: string): boolean { return Object.keys(this.#kept.keys).some((key) => this.whose(key)?.device === device); }

  /** The devices are others now: who is none any more is out at once. */
  recheck(): void { this.#tell({}); }

  stop(): Promise<unknown> {
    this.#stopped = true;
    clearTimeout(this.#waits);
    // it ends by itself then, and says goodbye to the phones first
    void this.#program?.stdin.end();
    return Promise.race([this.#program?.exited, Bun.sleep(2_000).then(() => this.#program?.kill())]);
  }

  #tell(more: object): void {
    const program = this.#program, keys = [...Object.keys(this.#kept.keys).filter((key) => this.whose(key)), ...this.#guest === undefined ? [] : [this.#guest]], told = String(keys);
    const pcs = { ...this.#kept.pcs, ...Object.fromEntries(this.#passing) }, toldPcs = JSON.stringify(Object.keys(pcs).map((pc) => [pc, pcs[pc]!.secret]));
    if (!program || program.exitCode !== null || this.#stopped || (told === this.#told && toldPcs === this.#toldPcs && !("secret" in more))) return;
    try {
      void program.stdin.write(`${JSON.stringify({ ...more, keys, ...toldPcs === this.#toldPcs ? {} : { pcs } })}\n`);
      void program.stdin.flush();
      this.#told = told;
      this.#toldPcs = toldPcs;
    } catch { /* it has just ended, and hears all of it at its next start */ }
  }

  async #hear(said: ReadableStream<Uint8Array>): Promise<void> {
    const letters = new TextDecoder();
    let text = "";
    for await (const bytes of said) {
      text += letters.decode(bytes, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        const said: unknown = JSON.parse(line), ofPc = SaidOfPc.safeParse(said);
        if (ofPc.success) { this.#hearOfPc(ofPc.data); continue; }
        this.#lines = Said.parse(said).lines;
        // it stays where its phones look for it
        const relays = this.#lines.map(({ relay }) => relay);
        if (!this.named.length && this.addresses.length && String(relays) !== String(this.#kept.relays)) this.#keep({ relays });
      }
    }
  }

  #hearOfPc({ pc, state, addresses }: z.infer<typeof SaidOfPc>): void {
    const kept = this.#kept.pcs?.[pc];
    if (!kept && !this.#passing.has(pc)) return;
    const stood = this.reaches(pc);
    this.#ways.set(pc, state);
    if (kept && addresses.length && String(addresses) !== String(kept.addresses)) this.#keep({ pcs: { ...this.#kept.pcs, [pc]: { ...kept, addresses } } });
    for (const look of [...this.#waiting]) look();
    if (!stood && state.phase === "connected") this.onBack(pc);
  }

  #keep(change: Partial<z.infer<typeof Kept>>): void {
    const next = { ...this.#kept, ...change };
    writePrivate(this.file, JSON.stringify(next), true);
    this.#kept = next;
  }
}

/** Null where there is none yet. One that cannot be read is not written over: with other secrets every phone would lose this PC. */
function read(file: string): z.infer<typeof Kept> | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return Kept.parse(JSON.parse(text));
}
