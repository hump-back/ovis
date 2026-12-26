import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MOST_BYTES } from "../protocol/v1.ts";

/** So long the pieces of a file wait for the rest of it. */
const WAITS_MS = 24 * 60 * 60_000;
/** So long a piece may be on its way, and so long after it the same window has the turn still: less than one waits that begins again after a miss, so that another gets it then. */
const PIECE_MS = 30_000, TURN_MS = 2_000;

/**
 * Keeps a file that somebody attached and answers its path; null for one that is too large. It lies beside the work of
 * its pane, as agents ask before they read anywhere else, in a folder that Git passes over. OVIS_PASTE_DIR names
 * another one for all.
 */
export async function keep(folder: string, name: string, body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  const own = process.env["OVIS_PASTE_DIR"]?.trim();
  const into = own ? resolve(own.replace(/^~(?=[\\/]|$)/, homedir())) : join(folder || join(tmpdir(), "ovis"), ".ovis");
  await mkdir(into, { recursive: true });
  // not through a link: that is somebody's own folder
  if (!own && !(await lstat(into)).isSymbolicLink()) await writeFile(join(into, ".gitignore"), "*\n", { flag: "wx", mode: 0o600 }).catch(() => { /* there is one */ });
  const clean = name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/, "").slice(-80) || "file";
  const path = join(into, `${crypto.randomUUID().slice(0, 8)}-${clean}`);
  const file = await open(path, "wx", 0o600);
  let size = 0;
  try {
    for await (const part of body ?? []) {
      size += part.byteLength;
      if (size > MOST_BYTES) break;
      await file.writeFile(part);
    }
  } catch (error) {
    size = Infinity;
    throw error;
  } finally {
    await file.close();
    if (size > MOST_BYTES) await unlink(path);
  }
  return size > MOST_BYTES ? null : path;
}

/** Files that come in pieces. What is there of one lies in `folder`, so that it is still there when this PC has begun anew. */
export class Pieces {
  /** Those that are whole, by their id: the answer to the last piece may be lost, and it comes again. */
  #whole = new Map<string, Promise<string | null>>();
  /** Which window sends a file, and until when it has the turn. */
  #turns = new Map<string, { by: string; until: number }>();

  constructor(private readonly folder: string) { void this.#clear().catch(() => { /* there is none yet */ }); }

  /** Gives `by` the turn to send this file, and answers what ends it, a little later; or for how long another window has it. */
  begins(of: string, by: string): (() => void) | number {
    const now = Date.now(), turn = this.#turns.get(of), mine = { by, until: now + PIECE_MS };
    if (turn && turn.by !== by && turn.until > now && !this.#whole.has(of)) return turn.until - now;
    for (const [of, { until }] of this.#turns) if (until < now) this.#turns.delete(of);
    this.#turns.set(of, mine);
    // of this piece only: the same window may have the next one on its way when a cut one ends
    return () => { mine.until = Date.now() + TURN_MS; };
  }

  /** How much is there of a file; or once it is all of it, what `keeps` answered. */
  async there(of: string, sum: string, size: number): Promise<number | string | null> {
    return this.#whole.get(of) ?? (await stat(this.#path(of, sum, size)).catch(() => null))?.size ?? 0;
  }

  /** Puts a piece where it belongs, unless one before it is missing, and answers how much is there; or once it is all of it, what `keeps` answers, which is asked once for each `of`, whatever its bytes. */
  async add(of: string, sum: string, size: number, at: number, piece: Uint8Array, keeps: (whole: ReadableStream<Uint8Array>) => Promise<string | null>): Promise<number | string | null> {
    if (this.#whole.has(of)) return this.#whole.get(of)!;
    const path = this.#path(of, sum, size);
    if (at === 0) {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      await this.#clear();
    }
    const file = await open(path, constants.O_RDWR | constants.O_CREAT, 0o600);
    let there: number;
    try {
      ({ size: there } = await file.stat());
      if (at <= there) {
        // the same bytes, where it came before
        if ((await file.write(piece, 0, piece.byteLength, at)).bytesWritten < piece.byteLength) throw new Error("There is no room for it");
        there = Math.max(there, at + piece.byteLength);
      }
    } finally { await file.close(); }
    // the same piece may have come twice at once, and the other one was the last: then this one has made the file anew that was taken away
    const known = this.#whole.get(of);
    if (!known && there < size) return there;
    const whole = (known ?? keeps(Bun.file(path).stream())).then(async (kept) => { await unlink(path).catch(() => {}); return kept; });
    if (!known) {
      this.#whole.set(of, whole);
      whole.catch(() => this.#whole.delete(of));
    }
    return whole;
  }

  #path(of: string, sum: string, size: number): string { return join(this.folder, `${of}-${size}-${sum}`); }

  async #clear(): Promise<void> {
    for (const name of await readdir(this.folder)) {
      const path = join(this.folder, name), last = await stat(path).catch(() => null);
      if (last && Date.now() - last.mtimeMs > WAITS_MS) await unlink(path).catch(() => {});
    }
  }
}
