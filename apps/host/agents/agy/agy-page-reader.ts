/** Private SQLite pager. Neither SQLite nor its WAL recovery ever gets a writable agent file. */
import { existsSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats } from "node:fs";
import { dirname, join, isAbsolute } from "node:path";
import type { SnapshotCache } from "../../platform/sqlite-snapshot.ts";
import { SnapshotUnavailable } from "../../platform/sqlite-snapshot.ts";

// Explicit opt-in for builds with the companion reader. Never search the pane's PATH.
const bundled = join(dirname(process.execPath), "bin", "ovis-agy-reader");
export const AGY_READER = process.platform !== "linux" ? undefined
  : process.execPath.endsWith("/ovis-server") ? (existsSync(bundled) ? bundled : undefined)
  : process.env.OVIS_AGY_READER;
const stamp = (s: BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
const inspect = (p: string) => lstatSync(p, { bigint: true, throwIfNoEntry: false });

export function readAgyPages<T>(exe: string, path: string, cache: SnapshotCache<T> | null,
  beforeOpen?: () => void, op: "catalog" | "pending" = "catalog"): T {
  if (!isAbsolute(exe) || realpathSync(path) !== path) throw new SnapshotUnavailable();
  const pinned: { path: string; fd: number; stat: BigIntStats }[] = [];
  const missing: string[] = [];
  const began = Date.now();
  const pin = (p: string, optional = false) => {
    if (optional && !inspect(p)) { missing.push(p); return undefined; }
    const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile()) throw new SnapshotUnavailable();
      pinned.push({ path: p, fd, stat });
      return fd;
    } catch (e) { closeSync(fd); throw e; }
  };
  try {
    const db = pin(path)!;
    const header = Buffer.alloc(20);
    const headerBytes = readSync(db, header, 0, 20, 0);
    const wal = pin(path + "-wal", true);
    const shm = pin(path + "-shm", true);
    if (inspect(path + "-journal")) throw new SnapshotUnavailable();
    missing.push(path + "-journal");
    const useWal = wal !== undefined && (op === "pending" || (shm !== undefined && header[18] === 2 && header[19] === 2));
    beforeOpen?.();
    if (headerBytes !== 20) throw new SnapshotUnavailable();
    const key = "paged:" + pinned.map(p => p.path.slice(path.length) + ":" + stamp(p.stat)).join("|");
    const cached = cache?.get(key);
    let value = cached;
    if (value === undefined) {
      const result = Bun.spawnSync([exe, op, useWal ? "wal" : "main"], {
        stdio: useWal ? ["ignore", "pipe", "ignore", db, wal] : ["ignore", "pipe", "ignore", db],
        env: { LC_ALL: "C" }, timeout: 8000, maxBuffer: 20 * 1024 * 1024,
      });
      if (result.exitCode !== 0) throw new SnapshotUnavailable();
      value = JSON.parse(result.stdout.toString(), op === "pending"
        ? (k: string, v: unknown) => k === "payload" && typeof v === "string" ? Buffer.from(v, "hex") : v
        : undefined) as T;
    }
    // The VFS uses a private index and takes no locks on the live DB. A race invalidates even a cache hit.
    for (const p of pinned) {
      const current = inspect(p.path);
      if (!current || stamp(current) !== stamp(p.stat) || stamp(fstatSync(p.fd, { bigint: true })) !== stamp(p.stat)
        || realpathSync(p.path) !== p.path) throw new SnapshotUnavailable();
    }
    if (missing.some(p => inspect(p) !== undefined)) throw new SnapshotUnavailable();
    if (cached === undefined && pinned.every(p => began - Number(p.stat.mtimeNs / 1000000n) >= 2000
      && began - Number(p.stat.ctimeNs / 1000000n) >= 2000)) cache?.set(key, value);
    return value;
  } finally { for (const p of pinned) closeSync(p.fd); }
}
