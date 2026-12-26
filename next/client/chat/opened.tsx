/** That the pane's agent opened a page, or uses a browser, in one line, until somebody has opened that page here too or put the line away. */
import { Globe, X } from "lucide-react";
import { useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { addressOf } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { matching } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { recall, remember } from "../remember.ts";
import { today } from "../way.ts";
import { more } from "./more-words.ts";

/** The openings that are no news on this device, the last ones. */
const SEEN = "ovis:next-pages-seen", MOST = 100;
function seen(): readonly string[] {
  try { const kept: unknown = JSON.parse(recall(SEEN) ?? "[]"); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; } catch { return []; }
}

/** Whether today's Ovis has room for a page beside a pane (apps/web/src/lib/panelWidth.ts). */
const useBeside = matching("(min-width: 980px)");

export function Opened({ pc, pane, page: { url, at, driven } }: { pc: PcView; pane: string; page: NonNullable<Pane["page"]> }) {
  // what is older than one that was put away is no news either: a page that is driven was opened before
  const of = `${pc.address}|${pane}|`, [past, setPast] = useState(() => seen().some((one) => one.startsWith(of) && Number(one.slice(of.length)) >= at)), beside = useBeside();
  const pass = (): void => { remember(SEEN, JSON.stringify([of + at, ...seen().filter((one) => !one.startsWith(of))].slice(0, MOST))); setPast(true); };
  if (past || !/^https?:\/\//i.test(url)) return null;
  return <div className="opened mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-2"><p className="flex min-h-9 items-center gap-2 rounded-md border border-hair bg-panel pl-3 text-sm text-dim touch:min-h-11">
    <Globe size={14} className="flex-none" aria-hidden />
    <span className={driven ? "min-w-0 shrink-[99] truncate" : "flex-none"}>{driven ? more.usesBrowser : more.openedPage}</span>
    {/* what it presses and types there is shown by today's Ovis alone, beside a pane, and not to who only watches. The line stays for whoever comes back while it does so */}
    {driven && beside && !pc.watch ? <a className="mr-auto min-w-0 truncate py-1.5 text-accent touch:py-3" title={url} href={today(pc.address, driven, "chat")}>{more.showInOld}</a>
      // a site goes to the browser of this device: what the agent has of it is in one of its own
      : <a className="min-w-0 flex-1 truncate py-1.5 font-mono text-xs text-accent touch:py-3" title={url} onClick={driven ? undefined : pass} {...isLocalPage(url) ? { href: addressOf(pc, pane, url) } : { href: url, target: "_blank", rel: "noreferrer" }}>{url.replace(/^https?:\/\//i, "").replace(/\/$/, "")}</a>}
    <button type="button" className="grid size-9 flex-none place-items-center rounded-md hover:bg-hover hover:text-text touch:size-11" aria-label={more.putAway} title={more.putAway} onClick={pass}><X size={14} /></button>
  </p></div>;
}
