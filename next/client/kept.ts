import { soon } from "./soon.ts";

/**
 * What this device keeps of the new Ovis: what each PC showed last, chats, drafts and what is not handed over yet. One
 * IndexedDB store, told to the other tabs. Where a browser gives none, nothing outlives the page and all else works.
 */
const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ovis-next");

/** Nobody waits for this without a limit: Safari has left such a request without any answer. But a store that opens late is used from then on. */
const opened = (): Promise<IDBDatabase | null> => new Promise((resolve) => {
  try {
    const asked = indexedDB.open("ovis-next", 1);
    asked.onupgradeneeded = () => { asked.result.createObjectStore("kept"); };
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => resolve(null);
  } catch { resolve(null); }
});
let store = opened();

/**
 * Safari freezes a page that is left as it stands, with what it has open in the store, and no page after it could read or
 * write. So what waits for an answer then is given up and asked again once somebody comes back, and none of it is begun.
 */
const going = new Set<IDBTransaction>();
let here: Promise<void> | null = null, comeBack = (): void => {};
globalThis.addEventListener?.("pagehide", (event) => {
  if (!(event as PageTransitionEvent).persisted) return;
  here ??= new Promise((resolve) => { comeBack = resolve; });
  for (const all of going) try { all.abort(); going.delete(all); } catch { /* it has its commit, and is done without the page */ }
});
globalThis.addEventListener?.("pageshow", () => { here = null; comeBack(); });

/** One thing after the other, also where several windows ask. undefined where the browser keeps nothing. `isWhole`: it asks for nothing and commits, so a page that is left can still do it, and it is never given up: done later, it would go over what another tab wrote since. */
export async function run<T>(mode: IDBTransactionMode, ask: (kept: IDBObjectStore) => Pick<IDBRequest<T>, "result">, isWhole = false): Promise<T | undefined> {
  if (!isWhole) await here;
  const had = store, open = await had;
  let all: IDBTransaction | undefined;
  try { all = open?.transaction("kept", mode); } catch {
    // Safari closes a database under a page that slept, and then refuses at once
    if (store === had) store = opened();
    all = (await store)?.transaction("kept", mode);
  }
  if (!all) return undefined;
  if (!isWhole) going.add(all);
  return new Promise((resolve) => {
    const asked = ask(all.objectStore("kept"));
    all.oncomplete = () => { going.delete(all); resolve(asked.result); };
    all.onabort = () => { if (isWhole || going.delete(all)) { console.warn(all.error); resolve(undefined); } else resolve(run(mode, ask)); };
  });
}

/** Ends a write without waiting for the page (Safari 14 has no commit). */
export const commit = (all: IDBObjectStore): void => (all.transaction as Partial<IDBTransaction>).commit?.();

/** So long somebody waits for the store who can go on without it. What it says later still counts. */
export const STORE_MS = 3_000;
export const kept = <T>(key: string): Promise<T | undefined> => run("readonly", (all) => all.get(key));

/** Asks for everything whose key begins with `prefix`: in one transaction, or another tab could write between the keys and their values. */
const under = (all: IDBObjectStore, prefix: string): { keys: IDBRequest<IDBValidKey[]>; values: IDBRequest<unknown[]> } => {
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
  return { keys: all.getAllKeys(range), values: all.getAll(range) };
};
/** Everything whose key begins with `prefix`, by the rest of its key. */
export async function keptUnder<T>(prefix: string): Promise<Map<string, T>> {
  const found = await run("readonly", (all) => {
    const { keys, values } = under(all, prefix);
    return { get result() { return keys.result.map((key, i) => [(key as string).slice(prefix.length), values.result[i] as T] as const); } };
  });
  return new Map(found);
}

/** How many writes took longer: the store does one after the other, so until they are done nobody waits for another. */
let late = 0, slow: Promise<unknown> = Promise.resolve();
export const isLate = (): boolean => late > 0;
/** Once those are done. */
export const caughtUp = (): Promise<unknown> => slow;

/** What `writes` gives, undefined where that takes long: the store has it later, in its turn. */
export async function inTime(writes: Promise<boolean>): Promise<boolean | undefined> {
  if (late > 0) return undefined;
  const done = await soon(writes, STORE_MS, "store");
  if (done === undefined) { late++; slow = Promise.all([slow, writes.then(() => { late--; })]); }
  return done;
}
/** `write` for who does not wait longer than that. */
export const keep = (key: string, value: unknown, over?: (now: unknown) => boolean): Promise<boolean | undefined> => inTime(write(key, value, over));
/** Keeps `value`, or forgets the key where there is none, and tells the other tabs. What cannot be kept gives false. `over`: only where it holds for what is there now. */
export async function write(key: string, value: unknown, over?: (now: unknown) => boolean): Promise<boolean> {
  if (!await store) return false;
  let stands = true;
  const put = (all: IDBObjectStore): void => {
    // a private window of Safari takes no file, and calls that done after a commit
    if (value === undefined) all.delete(key); else all.put(value, key).onerror = () => { stands = false; };
    commit(all);
  };
  try {
    const done = await run<true>("readwrite", (all) => {
      stands = true;
      if (over) { const now: IDBRequest<unknown> = all.get(key); now.onsuccess = () => { if (over(now.result)) put(all); }; } else put(all);
      return { result: true };
    }, !over);
    if (!done || !stands) return false;
  } catch (error) { console.warn(error); return false; }
  tabs?.postMessage(key);
  return true;
}

/** Writes what `act` makes of all whose keys begin with `prefixes`, by their keys, and forgets what it gives nothing for. No other tab reads or writes between the two, nor sees a part of it. */
export async function atOnce(prefixes: readonly string[], act: (now: ReadonlyMap<string, unknown>) => ReadonlyMap<string, unknown>): Promise<boolean> {
  if (!await store) return false;
  let changes: ReadonlyMap<string, unknown> = new Map(), stands = true;
  try {
    const done = await run<true>("readwrite", (all) => {
      stands = true;
      const parts = prefixes.map((prefix) => under(all, prefix));
      // the last one is answered last
      parts.at(-1)!.values.onsuccess = () => {
        changes = act(new Map(parts.flatMap(({ keys, values }) => keys.result.map((key, i) => [key as string, values.result[i]] as const))));
        for (const [key, value] of changes) if (value === undefined) all.delete(key); else all.put(value, key).onerror = () => { stands = false; };
        commit(all);
      };
      return { result: true };
    });
    if (!done || !stands) return false;
  } catch (error) { console.warn(error); return false; }
  for (const key of changes.keys()) tabs?.postMessage(key);
  return true;
}

/** Calls `changed` with the key when another tab kept something, where this one can read it, until what it gives back is called. */
export function onKept(changed: (key: string) => void): () => void {
  const told = ({ data }: MessageEvent): void => void store.then((open) => { if (open) changed(String(data)); });
  tabs?.addEventListener("message", told);
  return () => tabs?.removeEventListener("message", told);
}
