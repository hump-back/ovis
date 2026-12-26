/** Keep the last `limit` writes to distinct keys. Reads do not change the order. */
export function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
}

/**
 * `remember` for values of very different sizes: keep the last writes that weigh `limit` together, and the newest
 * whatever it weighs. A kept value may grow, so each write weighs them all again. `left` is told each one let go.
 */
export function rememberWeighed<K, V>(map: Map<K, V>, key: K, value: V, limit: number, weigh: (value: V) => number, left?: (key: K, value: V) => void): void {
  map.delete(key);
  map.set(key, value);
  let total = 0;
  for (const kept of map.values()) total += weigh(kept);
  for (const [oldest, kept] of map) {
    if (total <= limit || oldest === key) return;
    map.delete(oldest);
    total -= weigh(kept);
    left?.(oldest, kept);
  }
}
