/**
 * Strict semver parsing and ordering backed by Bun.semver.order.
 *
 * Bun.semver.order accepts loose inputs (leading zeros, trailing junk, two-part versions) and throws
 * on non-versions or overflowing numbers, so callers validate their grammar here before delegating
 * the comparison.
 */

const TRIPLE = /^(\d+)\.(\d+)\.(\d+)$/;

const OVIS_VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

function safePart(text: string): number | null {
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

function canonicalTriple(version: string): string | null {
  const match = TRIPLE.exec(version);
  if (!match) return null;
  const major = safePart(match[1]!);
  const minor = safePart(match[2]!);
  const patch = safePart(match[3]!);
  return major !== null && minor !== null && patch !== null ? `${major}.${minor}.${patch}` : null;
}

function safeOrder(a: string, b: string): -1 | 0 | 1 | null {
  try { return Bun.semver.order(a, b); } catch { return null; }
}

/** Whether `version` is a strict `major.minor.patch` release triple (no leading `v`, pre-release, or build). */
export function isReleaseTriple(version: string): boolean {
  return canonicalTriple(version) !== null;
}

/** Orders two strict `major.minor.patch` triples using Bun.semver.order; null if either is not a triple. */
export function compareReleaseTriples(a: string, b: string): -1 | 0 | 1 | null {
  const first = canonicalTriple(a);
  const second = canonicalTriple(b);
  return first !== null && second !== null ? safeOrder(first, second) : null;
}

/** Whether `version` is `minimum` or later as strict `major.minor.patch` triples. */
export function tripleAtLeast(version: string, minimum: string): boolean {
  const order = compareReleaseTriples(version, minimum);
  return order !== null && order >= 0;
}

/**
 * Whether `a` is a later Ovis version (`X.Y.Z` or `X.Y.Z-beta.N`) than `b`, a release later than
 * its betas; a version that is neither is later than nothing.
 */
export function laterOvisVersion(a: string, b: string): boolean {
  const normalize = (version: string): string | null => {
    const match = OVIS_VERSION.exec(version);
    if (!match) return null;
    const major = safePart(match[1]!);
    const minor = safePart(match[2]!);
    const patch = safePart(match[3]!);
    if (major === null || minor === null || patch === null) return null;
    if (match[4] === undefined) return `${major}.${minor}.${patch}`;
    const beta = safePart(match[4]);
    return beta !== null ? `${major}.${minor}.${patch}-beta.${beta}` : null;
  };
  const first = normalize(a);
  const second = normalize(b);
  const order = first !== null && second !== null ? safeOrder(first, second) : null;
  return order !== null && order > 0;
}
