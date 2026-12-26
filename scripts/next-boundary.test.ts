import { expect, it } from "bun:test";
import { posix } from "node:path";
import { specifiersIn } from "./ratchets/measure.ts";
import { fail, files, read, stripComments } from "./source-scan.ts";

/**
 * The new Ovis (next/) takes nothing from the code it replaces, so that code can go in one piece. It imports its own
 * folders, each only what stands here, and packages the root package.json names. The old code may import next/.
 * One thing both clients use: the browser terminal, through the one file that says what the new one needs of it.
 */
const TERMINAL = "packages/terminal/index.ts";
const MAY_IMPORT: Record<string, readonly string[]> = { protocol: [], agents: ["protocol"], server: ["protocol", "agents"], client: ["protocol"], ways: ["protocol"] };

const { dependencies, devDependencies } = JSON.parse(read("package.json")) as Record<"dependencies" | "devDependencies", Record<string, string>>;
const PACKAGES = Object.keys({ ...dependencies, ...devDependencies });

function allowed(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return /^(?:node|bun):/.test(specifier) || PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
  const own = file.split("/")[1]!;
  const path = posix.normalize(posix.join(posix.dirname(file), specifier)), [root, folder] = path.split("/");
  if (own === "client" && path === TERMINAL) return true;
  return root === "next" && (folder === own || MAY_IMPORT[own]?.includes(folder!) === true);
}

it("next/ imports itself and npm packages, never the old code", () => {
  const code = files("next/**/*.{ts,tsx,css}").filter((file) => !file.includes("/node_modules/"));
  fail(code.flatMap((file) => specifiersIn(stripComments(read(file))).filter(({ specifier }) => !allowed(file, specifier)).map(({ specifier, line }) => `${file}:${line}: ${specifier}`)),
    "Code in next/ imports nothing from apps/, packages/, scripts/ or server/, and each of its folders only what scripts/next-boundary.test.ts says. Write what it needs in next/, smaller; do not reach over for it:");
});

/**
 * A line of the client that asks a PC, opens something of it or names a screen past next/client/way.ts.
 */
const passes = (code: string): string[] => code.split("\n").filter((line, i, all) =>
  /\bnew (?:\w+\.)?(?:WebSocket|EventSource|XMLHttpRequest)\b|\b(?:window|globalThis|self)\.fetch\b|\bsendBeacon\b/.test(line)
  || /[`"']\/next\b/.test(line)
  || /(?<![.\w#"'|])fetch\b(?!["':])/.test(line) && !all.some((other) => /^import \{(?:[^}]*,)? fetch(?:,[^}]*)? \} from "[./]+\/way\.ts";$/.test(other)));

it("the client of next/ reaches a PC by next/client/way.ts alone, so that the phone apps can hand in their own way", () => {
  const code = files("next/client/**/*.{ts,tsx}").filter((file) => file !== "next/client/way.ts" && !/\.test\.ts$|\/node_modules\/|vite\.config\.ts$/.test(file));
  fail(code.flatMap((file) => passes(stripComments(read(file))).map((line) => `${file}: ${line.trim()}`)),
    "Import `fetch`, `openSocket` and the rest from next/client/way.ts, and begin the address of a screen with its HOME:");
  const past = ["void fetch(url);", "const ask = fetch;", "new WebSocket(url);", "new window.WebSocket(url);", "window.fetch(url);", 'go("/next/");', "go(`/next${address}/pane/${pane}`);", `a[href^='/next/']`];
  expect(passes([...past, "this.fetch(url);"].join("\n"))).toEqual(past);
  expect(passes('import { fetch as ask, HOME } from "./way.ts";\nvoid fetch(url);')).toContain("void fetch(url);");
  expect(passes('import { fetch, HOME } from "./way.ts";\nvoid fetch(url);')).toEqual([]);
});

it("tells an import that stays from one that reaches over", () => {
  const from = (specifier: string) => allowed("next/server/list.ts", specifier);
  expect(["./ask.ts", "../protocol/v1.ts", "../agents/index.ts", "node:net", "zod/mini"].map(from)).toEqual([true, true, true, true, true]);
  expect(["../../packages/protocol/protocol.ts", "../../apps/host/index.ts", "../client/main.tsx", "@ovis/protocol", "zodiac"].map(from)).toEqual([false, false, false, false, false]);
  expect(allowed("next/protocol/v1.ts", "../server/list.ts")).toBe(false);
  expect(["next/client/terminal/box.tsx", "next/server/list.ts"].map((file) => allowed(file, posix.relative(posix.dirname(file), TERMINAL)))).toEqual([true, false]);
  expect(allowed("next/client/terminal/box.tsx", "../../../packages/terminal/touchFling.ts")).toBe(false);
});
