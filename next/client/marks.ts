import { marksOf } from "./marks-of.ts";

/** The marks of all agents: a new one is its file, named by the agent's id. */
export const MARKS = marksOf(import.meta.glob<string>("./marks/*.svg", { query: "?raw", import: "default", eager: true }));
