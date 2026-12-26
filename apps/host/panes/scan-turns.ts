/** Work on one key (a transcript's path) runs one after another, in the order it was asked for. */
export function createKeyedTurns(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const turns = new Map<string, Promise<void>>();
  return (key, work) => {
    const turn = (turns.get(key) ?? Promise.resolve()).then(work);
    const done = turn.then(() => {}, () => {});
    turns.set(key, done);
    void done.then(() => { if (turns.get(key) === done) turns.delete(key); });
    return turn;
  };
}

/**
 * One holder at a time, in the order they asked: `take` waits for the turn and gives the call that ends it. Long scans
 * take one for each window they read, so several under way go on by turns, with one window in memory.
 */
export function createTurns(): { take(): Promise<() => void> } {
  let last: Promise<void> = Promise.resolve();
  return {
    async take() {
      const before = last;
      let end = (): void => {};
      last = new Promise((resolve) => { end = resolve; });
      await before;
      return end;
    },
  };
}
