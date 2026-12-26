/** Agents whose task menu is backed by AgentTaskStatus, not a native OmO,
 * Claude or OpenCode tracker. */
export type TaskAgent = "agy" | "grok" | "pi";
export const isTaskAgent = (agent: unknown): agent is TaskAgent => agent === "agy" || agent === "grok" || agent === "pi";
