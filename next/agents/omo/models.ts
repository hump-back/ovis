import type { Runs } from "../../protocol/v1.ts";
import type { Screen } from "../agent.ts";
import { modelsOf } from "../pi/models.ts";

/** Its record says all of it, but only once there is an answer. Under its box stands `stub-large • effort medium (shift+tab)`, or `stub-large:medium`. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  if (!recorded || (recorded.model && recorded.effort !== undefined)) return recorded ?? {};
  const [, id, level] = [...Bun.stripANSI(screen).matchAll(/ • .*%\).* {2,}(\S+?)(?:(?::| • effort )(off|minimal|low|medium|high|xhigh|max)(?: \(\S+\))?)?\s*$/gm)].at(-1) ?? [];
  return id ? { model: { id, name: id }, effort: level ?? null, ...recorded } : recorded;
}

export const models = modelsOf("omo");
