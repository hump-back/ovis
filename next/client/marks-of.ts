/** Drawings by the names of their files: the mark of an agent by its id. */
export const marksOf = (files: Record<string, string>): ReadonlyMap<string, string> =>
  new Map(Object.entries(files).map(([path, svg]) => [path.slice(path.lastIndexOf("/") + 1, -".svg".length), svg.trim()]));
