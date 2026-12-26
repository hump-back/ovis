import { type MouseEvent, type ReactNode, useSyncExternalStore } from "react";
import { Check, Settings, SquareTerminal, TriangleAlert } from "lucide-react";
import type { Status } from "../protocol/v1.ts";
import logoDark from "./logo-dark.png";
import logoLight from "./logo-light.png";
import { exit } from "./go.ts";
import { later } from "./later.ts";
import { marksOf } from "./marks-of.ts";
import { use } from "./used.ts";
import { FIRST_HERE, HOME, SERVED, settingsAt } from "./way.ts";
import { t } from "./words.ts";

/** A button that is only its icon: 44px under a finger, less with a mouse. */
export const TOOL = "relative grid size-8.5 flex-none place-items-center rounded-sm hover:bg-hover touch:size-11";

/** A tool in a row that is not as high as a button. */
export const SMALL = "relative grid size-6.5 flex-none place-items-center rounded-sm text-dim hover:bg-hover hover:text-strong touch:size-11";

/** On a PC each pane, and each box beside them, is a card. */
export const CARD = "flex min-h-0 flex-1 flex-col border-hair bg-panel wide:overflow-hidden wide:rounded-md wide:border data-on:border-accent/60";

/** What leads to the settings, or to one page of them. Where they lead back here they take this screen's place in the history, so that Back does not open them once more. In an app they do not open without a PC that is `on`, and Back is the way here. */
export const settingsLink = (on: boolean, page?: string, section?: string, href = settingsAt(page, section)) => ({ href, onClick: (event: MouseEvent): void => {
  if (!FIRST_HERE || (!SERVED && !on) || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  exit(href, true);
} });
export const SettingsLink = ({ size }: { size: number; on?: boolean }) => <a className={`${TOOL} text-dim`} {...use("settings_by_button")} aria-label={t.settings} title={t.settings} href={`${HOME}/settings`}><Settings size={size} /></a>;

/** How many lines came and went. */
export const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="flex-none font-mono text-xs"><span className="text-done">+{added}</span> <span className="text-blocked">−{removed}</span></span>;

/** Where a phone's header ends. */
export const UNDER = "top-[calc(3.25rem+var(--top))]";

/** The name of the app, for dark and for light. */
export const Logo = ({ height }: { height: number }) => <>{[["for-dark", logoDark], ["for-light", logoLight]].map(([kind, src]) => <img key={kind} className={`${kind} flex-none`} style={{ height }} src={src} alt="Ovis" />)}</>;

/** What an agent is called in its own chat, where "Code" says nothing more. */
export const shortOf = ({ id, name }: { id: string; name: string }): string => id === "claude" ? "Claude" : name;

/** The marks of the agents most people have. The others come with the first of them. */
const MARKS = marksOf(import.meta.glob<string>("./marks/{claude,codex,agy,pi}.svg", { query: "?raw", import: "default", eager: true }));
export const useMarks = later(() => import("./marks.ts"));
export const useUpdates = later(() => import("./updates.tsx"));

/** The agent's mark; an unknown one has its first letter in a circle, a plain terminal its icon. */
export function Mark({ agent, size = 18, tint = "" }: { agent: { id: string; name: string } | null; size?: number; tint?: string }) {
  const usual = agent && MARKS.get(agent.id), others = useMarks(agent !== null && !usual), svg = usual || (agent && others?.MARKS.get(agent.id));
  const given = { className: `mark grid flex-none place-items-center overflow-hidden not-italic ${tint}`, style: { width: size, height: size }, "aria-hidden": true };
  if (svg) return <i {...given} dangerouslySetInnerHTML={{ __html: svg }} />;
  if (agent && !others) return <i {...given} />;
  return <i {...given}>{agent ? <b className="grid size-full place-items-center rounded-full border border-current bg-raised text-2xs" style={{ color: `oklch(0.65 0.13 ${hueOf(agent.id)})` }}>{agent.name.slice(0, 1).toUpperCase()}</b> : <SquareTerminal size={size} />}</i>;
}
/** Always the same colour for one name, and mostly another for another. */
const hueOf = (name: string): number => Array.from(name).reduce((hash, char) => (hash * 31 + char.codePointAt(0)!) % 360, 0);

/** How a pane stands, as the one small sign the tabs and the list have for it. At rest it has none. */
export function StatusSign({ status, failed = false, background = false }: { status: Status; failed?: boolean | undefined; background?: boolean | undefined }): ReactNode {
  if (failed) return <TriangleAlert size={14} className="flex-none text-blocked" role="img" aria-label={t.stopped} />;
  switch (status) {
    case "working": return <i className={`block flex-none ${background ? "mx-[1.5px] size-2 rounded-full border-2 border-behind" : "size-2.75 turns"}`} role="img" aria-label={background ? t.background : t.working} />;
    case "blocked": return <i className="w-2.5 flex-none text-center text-sm/none font-semibold text-blocked not-italic" role="img" aria-label={t.question}>?</i>;
    case "done": return <Check size={12} strokeWidth={2.5} className="flex-none text-done" role="img" aria-label={t.done} />;
    case "idle": case "unknown": return null;
  }
}

export const matching = (query: string): (() => boolean) => {
  const media = matchMedia(query), listen = (changed: () => void): (() => void) => { media.addEventListener("change", changed); return () => media.removeEventListener("change", changed); };
  return () => useSyncExternalStore(listen, () => media.matches);
};
/** Whether the window has the one narrow layout, a phone's: one box at a time. */
export const useNarrow = matching("(max-width: 768px)");
/** Whether the bar of a pane has room for all its buttons beside the list, and for its tabs. */
export const useRoomy = matching("(min-width: 1000px)");

/** The time, anew every `every` milliseconds, for "8m" and the like. */
export const useNow = (every = 10_000): number => useSyncExternalStore((changed) => {
  const timer = setInterval(changed, every);
  return () => clearInterval(timer);
}, () => Math.floor(Date.now() / every) * every);
