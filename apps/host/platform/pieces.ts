/** So much of a long file is read and parsed in one go, or one line where that is longer: some 3 ms of the one thread, on a busy PC three times that. */
export const PIECE = 256 * 1024;

let last: Promise<void> = Promise.resolve();

/**
 * Does `work`, a piece of something long, once whoever asked before has had their turn. After it the thread is free for a quarter
 * of the time it took: whoever waits for a page gets on, and whoever waits for all of this (today's list does) not much later.
 * With `alone`, for what nobody waits for, the others in the line go on at once, and who asked rests as long as it took.
 */
export async function piece<T>(work: () => T, alone = false): Promise<T> {
  const before = last, free = Promise.withResolvers<void>(), rested = Promise.withResolvers<void>();
  last = free.promise;
  await before;
  const began = performance.now();
  try { return work(); } finally {
    const took = performance.now() - began;
    if (alone) setImmediate(free.resolve); else setTimeout(free.resolve, took / 4);
    if (alone) { setTimeout(rested.resolve, took); await rested.promise; }
  }
}
