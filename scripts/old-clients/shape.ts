/**
 * What a client can rely on in an answer, without the answer: which fields it has and what they hold. A name ending in
 * `?` was not always there, and a list with "or none" was empty at times. A word a client decides by (WORDS) is kept as
 * it is, and so are the features the host says it has: a client uses only those.
 */
export type Shape = string | [] | [item: Shape] | [item: Shape, "or none"] | Fields | { either: Shape[] } | { "has all": string[] };
type Fields = { [field: string]: Shape };

/** Fields the host sends when it happens to know them, so that a recording may have them and a later answer not: herdr 1 counts a finish it saw. */
const SOMETIMES = new Set(["changed_at", "completion_seq"]);
/** And what a `pane-status` says only when it is about that. */
const ABOUT = new Set(["background_tasks", "context", "plan"]);
const WORDS = new Set([
  "type", "kind", "code", "role", "agent_status", "status", "state", "phase", "mode", "outcome", "reason", "blocked_reason", "result", "via", "direction", "transport",
  "runs_in", "runtime", "install_method", "bind_scope", "public_exposure", "pairing_gate", "observed_ingress", "visibility", "line_endings", "format", "scope",
]);
const isEither = (shape: Shape): shape is { either: Shape[] } => typeof shape === "object" && "either" in shape;
const isHas = (shape: Shape): shape is { "has all": string[] } => typeof shape === "object" && Array.isArray((shape as { "has all"?: unknown })["has all"]);
const isFields = (shape: Shape): shape is Fields => typeof shape === "object" && !Array.isArray(shape) && !isEither(shape) && !isHas(shape);

export function shapeOf(value: unknown, field = ""): Shape {
  if (value === null) return "null";
  if (field === "features" && Array.isArray(value)) return { "has all": (value as string[]).toSorted() };
  if (Array.isArray(value)) return value.length === 0 ? [] : [value.map((item) => shapeOf(item)).reduce(join)];
  if (typeof value === "object") {
    const sometimes = (name: string): boolean => SOMETIMES.has(name) || ("type" in value && value.type === "pane-status" && ABOUT.has(name));
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, held]) => [sometimes(name) ? `${name}?` : name, shapeOf(held, name)]));
  }
  // a pairing code is a `code` too, of digits, and a `reason` may be a sentence
  return typeof value === "string" && WORDS.has(field) && /^[a-z]+([_-][a-z0-9]+)*$/i.test(value) ? `=${value}` : typeof value;
}

/** Both as one shape where they are of one kind, else null. */
function merged(a: Shape, b: Shape): Shape | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (Array.isArray(a) && Array.isArray(b)) {
    const item = a[0] === undefined ? b[0]! : b[0] === undefined ? a[0] : join(a[0], b[0]);
    return a.length === 1 && b.length === 1 ? [item] : [item, "or none"];
  }
  if (isHas(a) && isHas(b)) return { "has all": a["has all"].filter((name) => b["has all"].includes(name)) };
  if (!isFields(a) || !isFields(b)) return null;
  const [left, right]: [Fields, Fields] = [a, b];
  if (left["type"] !== right["type"] || left["kind"] !== right["kind"] || ("error" in left) !== ("error" in right)) return null;
  const names = [...new Set([...Object.keys(left), ...Object.keys(right)].map((name) => name.replace(/\?$/, "")))].sort();
  return Object.fromEntries(names.map((name) => {
    const [one, other] = [left[name] ?? left[`${name}?`], right[name] ?? right[`${name}?`]];
    return [name in left && name in right ? name : `${name}?`, one === undefined ? other! : other === undefined ? one : join(one, other)];
  }));
}

/** What holds for both. */
export function join(a: Shape, b: Shape): Shape {
  const kinds = [...(isEither(a) ? a.either : [a])];
  for (const other of isEither(b) ? b.either : [b]) {
    const at = kinds.findIndex((kind) => merged(kind, other) !== null);
    if (at < 0) kinds.push(other); else kinds[at] = merged(kinds[at]!, other)!;
  }
  return kinds.length === 1 ? kinds[0]! : { either: kinds };
}

/** Where `value` lacks what `shape` promises, or null. More than it promises is fine: a shipped client reads past it. */
export function misfit(shape: Shape, value: unknown, at = "the answer"): string | null {
  if (isEither(shape)) {
    const faults = shape.either.map((kind) => misfit(kind, value, at));
    return faults.includes(null) ? null : faults.join(", or ");
  }
  if (typeof shape === "string") {
    const ok = shape.startsWith("=") ? value === shape.slice(1) : shape === "null" ? value === null : typeof value === shape;
    return ok ? null : `${at} is ${JSON.stringify(value)?.slice(0, 80)}, not ${shape}`;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return `${at} is no list`;
    if (value.length === 0 && shape.length === 1) return `${at} is empty`;
    const [item] = shape;
    return item === undefined ? null : value.map((one, i) => misfit(item, one, `${at}[${i}]`)).find((fault) => fault !== null) ?? null;
  }
  if (isHas(shape)) {
    const lost = shape["has all"].filter((name) => !Array.isArray(value) || !value.includes(name));
    return lost.length === 0 ? null : `${at} lacks ${lost.join(", ")}`;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return `${at} is ${JSON.stringify(value)?.slice(0, 80)}, not an object`;
  for (const [name, held] of Object.entries(shape)) {
    const field = name.replace(/\?$/, "");
    const found = (value as Record<string, unknown>)[field];
    if (field !== name && (found === undefined || found === null)) continue;
    if (found === undefined) return `${at} has no ${field}`;
    const fault = misfit(held, found, `${at}.${field}`);
    if (fault) return fault;
  }
  return null;
}
