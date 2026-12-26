import { createHash, type Hash } from "node:crypto";
import { open, lstat, type FileHandle } from "node:fs/promises";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from "node:fs";
import { agyInputMatches } from "../../../../packages/protocol/agy-input.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { agyUserText } from "./agy.ts";
import { agyVisit, resolveAgyStore, sameAgyStore, type AgyStore } from "./agy-store.ts";

const MAX_LINE_BYTES = 16 * 1024 * 1024; // same per-record limit as agy.ts
const PREFIX_CHUNK_BYTES = 512 * 1024;
const MAX_APPEND_BYTES = 512 * 1024;
const MAX_LINES = 2048;
const TAIL_BYTES = 64 * 1024;
const READ_MS = 250;
const MAX_WAITING = 64;
const MAX_UNREADABLE = 16;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
const utf8 = new TextDecoder("utf-8", { fatal: true });
/** Counts the captures, so a pane's dropped receipts can be told from the sends that began after the drop. */
let captures = 0;

export interface AgyDeliveryAnchor {
  store: AgyStore;
  visit: string;
  file: BigIntStats;
  size: number;
  prefix: string;
  step: number;
  observedSize: number;
  observedPrefix: string;
  rejected: boolean;
  /** Wall-clock time of the capture, before Enter: an input agy stamped earlier is not this send's. */
  at: number;
  /** Reads that could not be made, which prove nothing either way. */
  unreadable: number;
  /** When it was captured, among all captures: one taken before its pane's receipts were dropped is never tracked. */
  order: number;
  /** The ledger's size at the Enter's write guard, where agy's own steps had grown it: nothing before it is this send's. */
  enter?: number;
  /** The step of the input that proved this send. */
  matched?: number;
  /** An Enter left unconfirmed on idle needs a lone receipt, with no intervening Ovis input. */
  lateInputUnchanged?: () => boolean;
}

/** A read that could not be made, unlike a ledger that proves another input, process or file. */
class AgyReceiptUnreadable extends Error {}
class AgyReceiptDeadline extends AgyReceiptUnreadable {}
class AgyLineTooLong extends Error {}
// Opt-in, one reason per failed capture or first unreadable probe. Never include an exception,
// path, user text, pane or session identity. A diagnostic must not change the delivery outcome.
function unavailable(phase: "capture" | "probe", check: "owner" | "file" | "boundary" | "changed" | "line-size" | "deadline" | "read"): null {
  if (process.env.OVIS_AGY_DELIVERY_DIAGNOSTICS === "1") {
    try { console.info(JSON.stringify({ time: new Date().toISOString(), event: "agy.receipt.unavailable", phase, check })); } catch {}
  }
  return null;
}
const TRANSIENT_CODES = new Set(["EAGAIN", "EWOULDBLOCK", "EINTR", "EIO", "EBUSY", "EMFILE", "ENFILE", "ENOMEM", "ETIMEDOUT"]);
const unreadable = (error: unknown): boolean => error instanceof AgyReceiptUnreadable
  || (error instanceof Error && TRANSIENT_CODES.has(String((error as NodeJS.ErrnoException).code)));
const inTime = (deadline: number): void => { if (Date.now() >= deadline) throw new AgyReceiptDeadline("Agy receipt read expired"); };
const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino;
const unchanged = (a: BigIntStats, b: BigIntStats): boolean => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

async function bytesAt(file: FileHandle, start: number, length: number, deadline: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    inTime(deadline);
    const { bytesRead } = await file.read(bytes, offset, length - offset, start + offset);
    if (bytesRead === 0) throw new AgyReceiptUnreadable("Short Agy receipt read");
    offset += bytesRead;
  }
  inTime(deadline);
  return bytes;
}

async function prefixAt(file: FileHandle, size: number, deadline: number): Promise<Hash> {
  const hash = createHash("sha256");
  // An append can hide edits anywhere in the old bytes. Read them all, with a single
  // fixed-size buffer and the same deadline at capture and verification. Never sample.
  const buffer = Buffer.allocUnsafe(Math.min(size, PREFIX_CHUNK_BYTES));
  let trailing = 0;
  for (let offset = 0; offset < size;) {
    inTime(deadline);
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (bytesRead === 0) throw new AgyReceiptUnreadable("Short Agy receipt read");
    const bytes = buffer.subarray(0, bytesRead);
    // A chunk is smaller than one allowed row. Only a row spanning chunks can exceed it.
    const first = bytes.indexOf(10);
    if (trailing + (first < 0 ? bytesRead : first) > MAX_LINE_BYTES) throw new AgyLineTooLong();
    trailing = first < 0 ? trailing + bytesRead : bytesRead - bytes.lastIndexOf(10) - 1;
    hash.update(bytes);
    offset += bytesRead;
  }
  inTime(deadline);
  return hash;
}

function entry(line: string): Record<string, unknown> {
  const value: unknown = JSON.parse(line);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid Agy receipt record");
  const record = value as Record<string, unknown>;
  if (typeof record.step_index !== "number" || !Number.isSafeInteger(record.step_index) || record.step_index < 0 || typeof record.type !== "string") throw new Error("Invalid Agy receipt step");
  return record;
}

/** Check the first explicit request in a previously empty worker. Never search later turns for a match. */
export async function agyFirstRequest(store: AgyStore): Promise<string | null> {
  const deadline = Date.now() + READ_MS;
  const file = await open(store.path, READ_FLAGS);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || store.ledgerIdentity !== `${before.dev}:${before.ino}`) return null;
    const bytes = await bytesAt(file, 0, Math.min(Number(before.size), MAX_APPEND_BYTES), deadline);
    if (!unchanged(before, await file.stat({ bigint: true })) || !unchanged(before, await lstat(store.path, { bigint: true }))) return null;
    let start = 0;
    for (let i = 0; i < MAX_LINES; i++) {
      inTime(deadline);
      const end = bytes.indexOf(10, start);
      if (end < 0) return null;
      const value = entry(utf8.decode(bytes.subarray(start, end)));
      if (value.type === "USER_INPUT") {
        return value.source === "USER_EXPLICIT" && value.status === "DONE" && typeof value.content === "string"
          ? agyUserText(value.content) : null;
      }
      start = end + 1;
    }
    return null;
  } finally { await file.close(); }
}

/** Returning to the same process and log starts a new visit. Only the pre-Enter visit can acknowledge this send. */
export async function captureAgyDelivery(pane: HerdrPane): Promise<AgyDeliveryAnchor | null> {
  const order = ++captures;
  const at = Date.now();
  const deadline = at + READ_MS;
  let file: FileHandle | undefined;
  try {
    const store = await resolveAgyStore(pane);
    const visit = agyVisit(pane.pane_id);
    inTime(deadline);
    if (!store || visit === undefined) return unavailable("capture", "owner");
    file = await open(store.path, READ_FLAGS);
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(Number.MAX_SAFE_INTEGER - MAX_APPEND_BYTES)) return unavailable("capture", "file");
    const size = Number(before.size);
    const start = Math.max(0, size - TAIL_BYTES);
    const tail = await bytesAt(file, start, size - start, deadline);
    if (size > 0 && tail.at(-1) !== 10) return unavailable("capture", "boundary");
    const last = tail.subarray(0, Math.max(0, tail.length - 1));
    const newline = last.lastIndexOf(10);
    // A last record extending beyond the bounded tail has no known step boundary.
    if (start > 0 && newline < 0) return unavailable("capture", "boundary");
    const step = size === 0 ? -1 : entry(utf8.decode(last.subarray(newline + 1))).step_index as number;
    // Include the boundary tail in the full prefix digest.
    const prefix = (await prefixAt(file, size, deadline)).digest("hex");
    if (!sameAgyStore(store, await resolveAgyStore(pane))) return unavailable("capture", "owner");
    if (!unchanged(before, await file.stat({ bigint: true })) || !unchanged(before, await lstat(store.path, { bigint: true }))) return unavailable("capture", "changed");
    inTime(deadline);
    if (agyVisit(pane.pane_id) !== visit) return unavailable("capture", "owner");
    return { store: { ...store }, visit, file: before, size, prefix, step,
      observedSize: size, observedPrefix: prefix, rejected: false, at, unreadable: 0, order };
  } catch (error) {
    return unavailable("capture", error instanceof AgyReceiptDeadline ? "deadline" : error instanceof AgyLineTooLong ? "line-size" : "read");
  }
  finally { await file?.close().catch(() => {}); }
}

/**
 * The connection can open after another client's input reached the ledger. Drop that receipt at the write guard.
 * Agy appends its own steps while it works (#6898): only an input, or a record still being written, drops it then.
 */
export function checkAgyDeliveryStart(anchor: AgyDeliveryAnchor): void {
  let fd: number | undefined;
  try {
    const now = lstatSync(anchor.store.path, { bigint: true });
    if (unchanged(anchor.file, now)) return;
    if (!sameFile(anchor.file, now) || now.size <= anchor.file.size || now.size - anchor.file.size > BigInt(MAX_APPEND_BYTES)) throw new Error("Agy log replaced before Enter");
    fd = openSync(anchor.store.path, READ_FLAGS);
    const bytes = Buffer.alloc(Number(now.size) - anchor.size);
    if (!sameFile(anchor.file, fstatSync(fd, { bigint: true })) || readSync(fd, bytes, 0, bytes.length, anchor.size) !== bytes.length
      || bytes.at(-1) !== 10) throw new Error("Agy record before Enter incomplete");
    const lines = utf8.decode(bytes).split("\n").slice(0, -1);
    if (lines.length > MAX_LINES || lines.some((line) => entry(line).type === "USER_INPUT")) throw new Error("Agy input before Enter");
    anchor.enter = Number(now.size);
  } catch { anchor.rejected = true; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Synchronous pre-Alt+M check: withhold Alt+M if the ledger grew or changed after the last sampled probe (#6667). */
export function agyLogStillAtProbe(anchor: AgyDeliveryAnchor): boolean {
  try {
    const now = lstatSync(anchor.store.path, { bigint: true });
    return sameFile(anchor.file, now) && now.size === BigInt(anchor.observedSize);
  } catch { return false; }
}

/**
 * Match a single new completed input. While the append is in progress, neither acknowledge nor press Alt+M.
 * `claimed`: a later read (AgyDeliveries), where the inputs earlier sends took are skipped and those after this
 * send's own are later sends' or the person's.
 */
export async function agyDeliveryAccepted(pane: Pick<HerdrPane, "agent" | "pane_id">, anchor: AgyDeliveryAnchor, text: string, claimed?: ReadonlySet<number>): Promise<boolean | "retry"> {
  if (anchor.rejected) return false;
  const deadline = Date.now() + READ_MS;
  let file: FileHandle | undefined;
  try {
    if (!sameAgyStore(anchor.store, await resolveAgyStore(pane)) || agyVisit(pane.pane_id) !== anchor.visit) throw new Error("Agy visit changed");
    inTime(deadline);
    file = await open(anchor.store.path, READ_FLAGS);
    const before = await file.stat({ bigint: true });
    if (!sameFile(before, anchor.file)
      || before.size < BigInt(anchor.observedSize) || before.size - BigInt(anchor.size) > BigInt(MAX_APPEND_BYTES)) throw new Error("Agy log replaced or out of budget");
    const size = Number(before.size);
    // Only the pre-Enter size proves there is no receipt. An already observed append can still
    // prove acceptance on a repeated probe, provided its bytes and process remain unchanged.
    if (size === anchor.size) return false;
    const prefix = await prefixAt(file, anchor.size, deadline);
    if (prefix.copy().digest("hex") !== anchor.prefix) throw new Error("Agy log prefix changed");
    const suffix = await bytesAt(file, anchor.size, size - anchor.size, deadline);
    if (prefix.copy().update(suffix.subarray(0, anchor.observedSize - anchor.size)).digest("hex") !== anchor.observedPrefix) throw new Error("Agy log rewound");
    // The visit must still own this log after the suffix was read, too.
    if (!sameAgyStore(anchor.store, await resolveAgyStore(pane)) || agyVisit(pane.pane_id) !== anchor.visit) throw new Error("Agy visit changed");
    const after = await file.stat({ bigint: true });
    const named = await lstat(anchor.store.path, { bigint: true });
    if (!sameFile(before, after) || !sameFile(before, named) || after.size < before.size || named.size < before.size) throw new Error("Agy log replaced or truncated during read");
    // Even a racing append must preserve every byte we already sampled on the next read.
    anchor.observedSize = size;
    anchor.observedPrefix = prefix.update(suffix).digest("hex");
    if (!unchanged(before, after) || !unchanged(before, named)) return "retry";
    inTime(deadline);
    // Never acknowledge a complete prompt followed by an unknown partial record.
    if (suffix.at(-1) !== 10) return "retry";
    const lines = utf8.decode(suffix).split("\n");
    if (lines.length - 1 > MAX_LINES) throw new Error("Agy receipt line budget exceeded");
    let step = anchor.step;
    let users = 0;
    let matched: number | undefined;
    let end = anchor.size;
    for (const line of lines.slice(0, -1)) {
      inTime(deadline);
      const start = end;
      end += Buffer.byteLength(line) + 1;
      const value = entry(line);
      if ((value.step_index as number) <= step) throw new Error("Agy steps rewound");
      step = value.step_index as number;
      if (value.type !== "USER_INPUT") continue;
      if (claimed?.has(step)) {
        if (anchor.lateInputUnchanged) throw new Error("Agy input already claimed");
        continue;
      }
      if (++users > 1 && claimed && !anchor.lateInputUnchanged) continue;
      // An input written before the Enter is another client's, even after the write guard let agy's own steps pass.
      // So is one agy stamped before the capture, to the second (as Codex's and Pi's receipts compare their stamps).
      // agy stamps every step it records: an input whose stamp is missing or does not parse proves nothing.
      const stamped = typeof value.created_at === "string" ? Date.parse(value.created_at) : Number.NaN;
      if (users > 1 || start < (anchor.enter ?? anchor.size) || !(stamped >= Math.floor(anchor.at / 1000) * 1000)
        || value.source !== "USER_EXPLICIT" || value.status !== "DONE"
        || typeof value.content !== "string" || !agyInputMatches(text, agyUserText(value.content))) throw new Error("Ambiguous Agy user input");
      matched = step;
    }
    if (matched !== undefined) anchor.matched = matched;
    return matched !== undefined;
  } catch (error) {
    // A read that could not be made proves nothing: the receipt waits for the next one, a bounded number of times.
    // A store that could not be resolved is not one of them: agy-store has then ended the visit (resolveAgyStore).
    if (unreadable(error)) {
      if (++anchor.unreadable === 1) unavailable("probe", error instanceof AgyReceiptDeadline ? "deadline" : "read");
      if (anchor.unreadable <= MAX_UNREADABLE) return false;
    }
    anchor.rejected = true;
    return false;
  }
  finally { await file?.close().catch(() => {}); }
}

/**
 * Agy can record a queued input only after its tool call ends (#6898), or after the pane first appears idle.
 * Queued sends claim records in send order. A send left unconfirmed on idle requires one unambiguous input alone.
 */
export class AgyDeliveries<T> {
  private readonly panes = new Map<string, { waiting: { anchor: AgyDeliveryAnchor; text: string; value: T }[]; claimed: Set<number> }>();
  /** Per pane, the last capture made before its receipts were dropped. */
  private readonly dropped = new Map<string, number>();

  /** A send its steering window confirmed claims its record from those still waiting; an unconfirmed one waits for its own. */
  track(pane: string, anchor: AgyDeliveryAnchor, text: string, value: T): void {
    // Its steering window can outlast the drop: what it hands over then belongs to the pane as it was, and is not kept.
    if (anchor.order <= (this.dropped.get(pane) ?? 0)) return;
    let entry = this.panes.get(pane);
    const first = entry?.waiting[0]?.anchor;
    // A send to another visit or ledger cannot be confirmed by this one.
    if (first && (first.visit !== anchor.visit || !sameFile(first.file, anchor.file))) {
      this.panes.delete(pane);
      entry = undefined;
    }
    if (anchor.matched !== undefined) { entry?.claimed.add(anchor.matched); return; }
    // An earlier outstanding Enter can still be the source of a matching input.
    if (anchor.lateInputUnchanged && entry?.waiting.length) return;
    if (anchor.rejected || (entry?.waiting.length ?? 0) >= MAX_WAITING) return;
    if (!entry) this.panes.set(pane, entry = { waiting: [], claimed: new Set() });
    entry.waiting.push({ anchor, text, value });
  }

  has(pane: string): boolean { return this.panes.has(pane); }

  /** The pane ended, moved, or its terminal changed: what waited there is confirmed by nothing (as CodexDeliveries). */
  invalidate(pane: string): void {
    this.panes.delete(pane);
    this.dropped.set(pane, captures);
  }

  /**
   * The sends whose record the ledger shows now, of rows still `held` for them. One that can no longer be proven, or
   * whose row is gone, is dropped without claiming a record: its row (if any) stays for review.
   */
  async reconcile(pane: string, held: (value: T) => boolean): Promise<T[]> {
    const entry = this.panes.get(pane);
    if (!entry) return [];
    const confirmed: T[] = [];
    for (const receipt of [...entry.waiting]) {
      const eligible = () => held(receipt.value) && receipt.anchor.lateInputUnchanged?.() !== false;
      const accepted = eligible() && await agyDeliveryAccepted({ pane_id: pane, agent: "agy" }, receipt.anchor, receipt.text, entry.claimed);
      // The pane may end during the read: nothing is confirmed after that. Agy records inputs in order, so a send
      // whose record is not read yet (or could not be read) keeps the later ones waiting behind it.
      if (this.panes.get(pane) !== entry) return [];
      const live = eligible();
      if (live && accepted === true) {
        entry.claimed.add(receipt.anchor.matched!);
        confirmed.push(receipt.value);
      } else if (live && !receipt.anchor.rejected) break;
      entry.waiting.splice(entry.waiting.indexOf(receipt), 1);
    }
    if (entry.waiting.length === 0) this.panes.delete(pane);
    return confirmed;
  }
}
