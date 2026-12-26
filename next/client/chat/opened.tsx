/** That the pane's agent opened a page, or uses a browser, in one line, until somebody has opened that page here too or put the line away. */
import { Globe, X } from "lucide-react";
import { useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { addressOf } from "../box/files.ts";
import { BROWSER, useOpen } from "../box/open.ts";
import { isLocalPage } from "../box/pages.ts";
import { matching, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, pcOf, workspacesOf } from "../pcs.ts";
import { recall, remember } from "../remember.ts";
import { touch } from "../settings.ts";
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
  const shown = !touch && pcOf(pc)?.browses, of = `${pc.address}|${pane}|`, [past, setPast] = useState(() => seen().some((one) => one.startsWith(of) && Number(one.slice(of.length)) >= at)), beside = useBeside();
  const pass = (): void => { remember(SEEN, JSON.stringify([of + at, ...seen().filter((one) => !one.startsWith(of))].slice(0, MOST))); setPast(true); };
  const home = workspacesOf(pc).find(({ panes }) => panes.includes(pane)), narrow = useNarrow(), /** It stands beside the pane, and says all of this itself. */ isThere = useOpen(home ? `${pc.address}|${home.id}` : "").some((box) => box.at === BROWSER && box.pane === pane) && !narrow;
  if (past || (driven && shown && !pc.watch && isThere) || !/^https?:\/\//i.test(url)) return null;
  return <div className="opened mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-2"><p className="flex min-h-9 items-center gap-2 rounded-md border border-hair bg-panel pl-3 text-sm text-dim touch:min-h-11">
    <Globe size={14} className="flex-none" aria-hidden />
    <span className={driven ? "min-w-0 shrink-[99] truncate" : "flex-none"}>{driven ? more.usesBrowser : more.openedPage}</span>
    {/* what it presses and types there is shown beside the pane, and not to who only watches; on a PC with an older Ovis by today's alone. The line stays for whoever comes back while it does so */}
    {driven && !pc.watch && (shown || beside) ? <a className="mr-auto min-w-0 truncate py-1.5 text-accent touch:py-3" title={url} href={shown ? linkTo(pc, pane, BROWSER) : today(pc.address, driven, "chat")}>{shown ? more.showIt : more.showInOld}</a>
      // a site goes to the browser of this device: what the agent has of it is in one of its own
      : <a className="min-w-0 flex-1 truncate py-1.5 font-mono text-xs text-accent touch:py-3" title={url} onClick={driven ? undefined : pass} {...isLocalPage(url) ? { href: addressOf(pc, pane, url) } : { href: url, target: "_blank", rel: "noreferrer" }}>{url.replace(/^https?:\/\//i, "").replace(/\/$/, "")}</a>}
    <button type="button" className="grid size-9 flex-none place-items-center rounded-md hover:bg-hover hover:text-text touch:size-11" aria-label={more.putAway} title={more.putAway} onClick={pass}><X size={14} /></button>
  </p></div>;
}
