import { expect, it } from "bun:test";
import type { Records, Stretch } from "../agents/agent.ts";
import type { Entry } from "../protocol/v1.ts";
import { search } from "./search.ts";

it("finds words in the whole of a record, newest first, as they are read and not as they are marked", async () => {
  const said = (type: "user" | "text", text: string, more = {}): Omit<Extract<Entry, { type: "user" | "text" }>, "id"> => ({ type, at: 1, text, ...more });
  const entries = [said("user", "Why does the *login* fail (again)?"), said("text", "It was\nthe **retry  loop**, see [the log](/tmp/retry)."), said("text", "The retry loop is what I look at", { update: true }), said("text", `${"word ".repeat(40)}The Retry loop is gone.`)].map((entry, at) => ({ ...entry, id: `${at}` }));
  const read: Records["read"] = async (_, from = {}) => {
    const end = "before" in from && from.before !== undefined ? Number(from.before) : entries.length;
    return { entries: entries.slice(end - 1, end), before: end > 1 ? String(end - 1) : null } as unknown as Stretch;
  };
  const of = async (words: string): Promise<string[]> => (await search({ read } as Records, "", words)).finds.map(({ entry, mine, lead, words, rest }) => `${entry} ${mine} ${lead}[${words}]${rest}`);
  expect(await of(" retry\nloop")).toEqual(["3 false …word word word word word The [Retry loop] is gone.", "1 false It was the [retry loop], see the log."]);
  // each says on which page of the chat it stands, and which pages come after that
  expect(await search({ read } as Records, "", "retry loop")).toMatchObject({ ends: ["3", "2", "1"], finds: [{ entry: "3", end: null }, { entry: "1", end: "2" }] });
  expect(await of("(again)?")).toEqual(["0 true Why does the *login* fail [(again)?]"]);
  expect(await of("/tmp")).toEqual([]);
  entries.push({ id: "4", ...said("text", "- Then:\n```sh\n# re-run it\n```") } as typeof entries[number]);
  expect(await of("# re-run")).toEqual(["4 false Then: [# re-run] it"]);
  entries.push({ id: "5", ...said("text", "The *first* try of `a_*b*` and _the_ snake_case_name, 2 * 3 * 4") } as typeof entries[number]);
  expect(await of("first try of a_*b* and the snake_case_name, 2 * 3 * 4")).toHaveLength(1);
});
