import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { add, asName, MOST_GROUPS, MOST_LETTERS, move, rename } from "./group-edit.ts";
import { groupsIn } from "./groups.ts";
import { TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { BTN, INPUT } from "./settings-parts.tsx";
import { sharedValue } from "./settings-sync.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";

/** The names of the groups: written anew, put in another order, taken away and added. */
export function GroupNames({ own, disabled, w }: { own: PcView; disabled: boolean; w: AgentsSettingsWords["experimental"] }) {
  const { names } = groupsIn({ agentGroupNames: sharedValue("agentGroupNames") }), [news, setNews] = useState(""), [failed, setFailed] = useState<string | null>(null);
  const run = async (done: Promise<string | null>): Promise<boolean> => { setFailed(null); const why = await done; if (why !== null) setFailed(why); return why === null; };
  /** What somebody writes for one, until it has that name or keeps its own. */
  const [written, setWritten] = useState<Readonly<Record<string, string | undefined>>>({}), write = (name: string, text?: string): void => setWritten((all) => ({ ...all, [name]: text }));
  /** By its name the row it is: one that has got another stays that row, and keeps the keyboard. */
  const rows = useRef({ last: 0, by: new Map<string, number>(), to: new Map<string, string>() });
  const rowOf = (name: string): number => {
    const { by, to } = rows.current, from = by.has(name) ? undefined : [...to].find(([before, now]) => now === name && !names.includes(before))?.[0];
    if (!by.has(name)) by.set(name, (from === undefined ? undefined : by.get(from)) ?? ++rows.current.last);
    if (from !== undefined) { by.delete(from); to.delete(from); }
    return by.get(name)!;
  };
  // a row that goes to another place loses the keyboard on its way, and one that goes for good takes it along
  const list = useRef<HTMLOListElement>(null), goes = useRef<{ row: number; by: 1 | -1 } | { at: number } | null>(null), order = names.join("\n");
  useLayoutEffect(() => {
    const now = document.activeElement, went = goes.current, all = (which: string): HTMLButtonElement[] => [...list.current!.querySelectorAll<HTMLButtonElement>(`${which}:enabled`)];
    goes.current = null;
    if (!went || !(now === document.body || list.current!.contains(now))) return;
    ("at" in went ? all("[data-goes$=' 0']").slice(0, went.at + 1).at(-1) : [went.by, -went.by].flatMap((by) => all(`[data-goes="${went.row} ${by}"]`))[0])?.focus();
  }, [order]);
  /** Whoever goes from a field to a button has written another name first: what the button does waits for it, and is done to the one it has then. */
  const naming = useRef(new Map<string, Promise<string>>());
  const give = (name: string): void => {
    const to = asName(written[name] ?? name);
    if (to === "" || to === name || names.includes(to)) return write(name);
    write(name, to);
    rows.current.to.set(name, to);
    const named = run(rename(own, name, to)).then((done) => { rows.current.to.delete(name); naming.current.delete(name); write(name); return done ? to : name; });
    naming.current.set(name, named);
  };
  const change = (name: string, act: (name: string) => Promise<string | null>, to: NonNullable<typeof goes.current>): void => {
    void run((naming.current.get(name) ?? Promise.resolve(name)).then((name) => { goes.current = to; return act(name); })).then((done) => { if (!done) goes.current = null; });
  };
  return <div className="flex flex-col gap-2 px-4 py-3">
    <ol ref={list} className="flex flex-col gap-1.5">{names.map((name, i) => <li key={rowOf(name)} className="flex items-center gap-1.5">
      <input className={`${INPUT} flex-1`} value={written[name] ?? name} maxLength={MOST_LETTERS} disabled={disabled} aria-label={w.groupName(name)} autoComplete="off" onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} onChange={({ target }) => write(name, target.value)} onBlur={() => give(name)} />
      {([[-1, ArrowUp, w.groupUp(name)], [1, ArrowDown, w.groupDown(name)]] as const).map(([by, Icon, label]) => <button key={by} type="button" data-goes={`${rowOf(name)} ${by}`} className={`${TOOL} text-dim disabled:opacity-40`} disabled={disabled || names[i + by] === undefined} aria-label={label} title={label} onClick={() => change(name, (name) => move(own, name, by), { row: rowOf(name), by })}><Icon size={14} aria-hidden="true" /></button>)}
      <button type="button" data-goes={`${rowOf(name)} 0`} className={`${TOOL} text-dim`} disabled={disabled} aria-label={w.removeGroup(name)} title={w.removeGroup(name)} onClick={() => change(name, (name) => rename(own, name, null), { at: i })}><X size={14} aria-hidden="true" /></button>
    </li>)}</ol>
    <form className="flex items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); const name = asName(news); if (name !== "" && !names.includes(name)) void run(add(own, name)).then((done) => { if (done) setNews(""); }); }}>
      <input className={`${INPUT} flex-1`} value={news} maxLength={MOST_LETTERS} disabled={disabled} placeholder={w.newGroup} aria-label={w.newGroup} autoComplete="off" onChange={({ target }) => setNews(target.value)} />
      <button type="submit" className={BTN} disabled={disabled || asName(news) === "" || names.length >= MOST_GROUPS}><Plus size={14} aria-hidden="true" />{w.addGroup}</button>
    </form>
    {failed !== null && <p className="text-xs text-blocked" role="alert">{failed}</p>}
  </div>;
}
