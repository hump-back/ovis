import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { APP, drawsIn, fetch } from "../way.ts";
import { say } from "../spoken.tsx";
import { nameOf, urlOf } from "./files.ts";
import { Note } from "./frame.tsx";
import { t } from "./words.ts";

/** So long after the PC could not give it, it is asked again. */
const AGAIN_MS = 3_000;
/** The page with what stands beside it put into it by the PC, which `text` is without; null until it is here. `n` is another number for each. As a picture beside it may be another too, it is asked for again when an agent has done its work. */
function useWhole(pc: PcView, pane: Pane, path: string, text: string): { html: string; n: number } | null {
  const [whole, setWhole] = useState<{ html: string; tag: string; n: number } | null>(null), now = useRef(whole), [asked, again] = useState(0), url = urlOf(pc.address, pane.id, path, { page: "" });
  now.current = whole;
  useEffect(() => {
    const over = new AbortController(), before = now.current, show = (html: string, tag: string): void => { if (!over.signal.aborted) setWhole({ html, tag, n: (before?.n ?? 0) + 1 }); };
    let later: ReturnType<typeof setTimeout> | undefined, answered = false;
    fetch(url, { signal: over.signal, headers: before?.tag ? { "if-none-match": before.tag } : {} }).then(async (answer) => {
      answered = answer.status < 500;
      // an older PC sends the file itself, in whatever letters
      if (answer.ok) show(new TextDecoder("utf-8", { fatal: true }).decode(await answer.arrayBuffer()), answer.headers.get("etag") ?? ""); else if (answer.status !== 304) throw new Error(`${url}: ${answer.status}`);
    }).catch(() => {
      if (over.signal.aborted) return;
      // what was read of it is better than nothing
      if (!before) show(text, "");
      if (!answered) later = setTimeout(() => again((n) => n + 1), AGAIN_MS);
    });
    return () => { over.abort(); clearTimeout(later); };
  }, [url, text, pane.status === "working", pc.connection === "live", asked]);
  return whole;
}

/** Whether a page whose scripts run can send out what it reads, by the names of the servers it has the browser connect to. Chromium from 152 on lets it reach none but the one this page is from (`NO_CONNECTION` in next/protocol/page.ts); no other browser can be told so, and an app that brings its own copy of this client may not. */
const SENDS = APP !== undefined || !(Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 152);

/** So long after Tab the keyboard may have gone into the page by that. */
const TAB_MS = 150;
/** Where somebody types. */
const TYPED = "textarea, input, [contenteditable]";
/**
 * A page whose scripts run can take the keyboard, and again as often as it is taken back: what somebody types to an agent
 * then goes to the page, and is lost; where such a page `SENDS`, it can send that out too. With the mouse elsewhere, and no finger that could have
 * been there, nobody has pressed in the page. Otherwise the document around it is asked, which knows it of the last seconds.
 * Where nobody has, `took` is called, which has to take the scripts away, and the keyboard goes back to where it was.
 * In doubt the page has it: honest ones that lose their scripts would be many, and those that set out to take letters are few.
 */
function useKeyboard(frame: RefObject<HTMLIFrameElement | null>, scripts: boolean, took: () => void): void {
  const back = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!scripts) {
      // the page that took it has just gone
      if (back.current?.isConnected) { window.focus(); back.current.focus({ preventScroll: true }); }
      back.current = null;
      return;
    }
    let last = document.activeElement, tabbed = -Infinity, over = false, away = false;
    const gone = new AbortController(), { signal } = gone;
    document.addEventListener("pointerover", ({ target }) => { over = target === frame.current; }, { signal });
    document.addEventListener("focusin", ({ target }) => { if (target !== frame.current) last = target as Element; }, { signal });
    // who left the field for nothing types nowhere
    document.addEventListener("focusout", () => { setTimeout(() => { if (document.activeElement === document.body) last = null; }); }, { signal });
    window.addEventListener("keydown", ({ key }) => { if (key === "Tab") tabbed = performance.now(); }, { signal, capture: true });
    window.addEventListener("focus", () => { away = false; }, { signal });
    window.addEventListener("blur", () => {
      // the browser's own search has the keyboard, or another window. What the search finds in the page has it next
      if (document.activeElement !== frame.current) { away = true; return; }
      const field = last, isIn = (): boolean => !signal.aborted && document.activeElement === frame.current;
      // it is in the page from here on, whatever becomes of the window
      last = null;
      if (away || !(field instanceof HTMLElement) || !field.matches(TYPED) || performance.now() - tabbed < TAB_MS) return;
      const takes = (): void => {
        if (!isIn()) return;
        back.current = field;
        say(t.tookKeyboard);
        took();
      };
      // not asked where that is plain: a page can keep the answer waiting
      if (!over && navigator.maxTouchPoints === 0) return takes();
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = ({ data: pressed }) => { port1.close(); if (pressed === false) takes(); };
      frame.current!.contentWindow!.postMessage({ type: "ovis-pressed" }, "*", [port2]);
    }, { signal });
    return () => gone.abort();
  }, [scripts]);
}

/**
 * An HTML file as the page it is, in a frame that reaches nothing of Ovis (next/protocol/page.ts). It opens without its
 * scripts, and with them once somebody asks, until this part begins anew: a page that runs wild is put right by that.
 * `cut`: `text` is only its beginning.
 */
export function Page({ pc, pane, path, text, cut }: { pc: PcView; pane: Pane; path: string; text: string; cut: boolean }) {
  const whole = useWhole(pc, pane, path, text), [scripts, setScripts] = useState<"off" | "on" | "took">("off"), frame = useRef<HTMLIFrameElement>(null), sent = useRef("");
  const all = cut ? whole?.html ?? "" : text, runs = useMemo(() => /<script|[\s"'/]on[a-z]+\s*=/i.test(all), [all]), on = scripts === "on", key = `${on} ${whole?.n}`;
  useKeyboard(frame, on, () => setScripts("took"));
  // the button that was pressed is gone
  useLayoutEffect(() => { if (on) frame.current?.focus({ preventScroll: true }); }, [on]);
  return <>
    {runs && !on && <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-safe-3 py-1 text-sm text-dim">
      <p className="min-w-[min(100%,11rem)] flex-1">{scripts === "took" ? t.tookKeyboard : t.scriptsOff}{SENDS && ` ${t.scriptsSend}`}</p>
      <button type="button" className="ml-auto min-h-8.5 flex-none rounded-md px-2 font-semibold text-accent hover:bg-hover touch:min-h-11" onClick={() => setScripts("on")}>{t.runScripts}</button>
    </div>}
    {whole ? <iframe key={key} ref={frame} className="min-h-0 w-full flex-1 bg-[#fff]" src={drawsIn} sandbox="allow-scripts" referrerPolicy="no-referrer" title={nameOf(path)}
      onLoad={({ currentTarget }) => { if (sent.current !== key) currentTarget.contentWindow!.postMessage({ type: "ovis-page", html: whole.html, scripts: on }, "*"); sent.current = key; }} /> : <Note>{t.opening}</Note>}
  </>;
}
