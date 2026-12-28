import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { secondsLeft } from "./RelayPairingPrompt.tsx";
import "./Machines.css";

/** How long Check again stays held after a press: a burst of presses is one check (the server's own floor is 5 s too). */
export const RECHECK_HOLD_MS = 5_000;

// per PC and per page, not per row: a row drawn again (the inbox and back, a filter) keeps its hold
const heldUntil = new Map<string, number>();
const held = (key: string): number => Math.max(0, (heldUntil.get(key) ?? 0) - performance.now());

/**
 * Check again for one PC, held RECHECK_HOLD_MS from its press by the monotonic clock. `run` only asks: what it
 * finds arrives as the PC's next state.
 */
export function useRecheck(key: string, run: () => void): { checking: boolean; check(): void } {
  const [checking, setChecking] = useState(() => held(key) > 0);
  useEffect(() => {
    if (!checking) return;
    const timer = setTimeout(() => setChecking(false), held(key));
    return () => clearTimeout(timer);
  }, [checking, key]);
  const check = () => {
    if (held(key) > 0) return;
    heldUntil.set(key, performance.now() + RECHECK_HOLD_MS);
    setChecking(true);
    run();
  };
  return { checking, check };
}

/**
 * When the server tries a PC again on its own, on this page's clock; null when it does not say. Its `retry_in_ms` is
 * counted from when this page first saw that roster (each telling is a new object), as RelayPairingPrompt's
 * deadlineOf counts a pairing's `left_ms`: the server's clock need not match this device's.
 */
const heard = new WeakMap<object, number>();
export function retryDeadline(machine: Pick<Machine, "retry_in_ms">, now: number): number | null {
  const known = heard.get(machine);
  if (known !== undefined) return known;
  const left = machine.retry_in_ms;
  if (typeof left !== "number" || !Number.isFinite(left) || left < 0) return null;
  heard.set(machine, now + left);
  return now + left;
}

/** Whole seconds until `at` (retryDeadline), counting down; null when nothing says or the time has come. */
function useRetryIn(at: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (at === null) return;
    setNow(Date.now());
    const timer = setInterval(() => { const time = Date.now(); setNow(time); if (time >= at) clearInterval(timer); }, 1000);
    return () => clearInterval(timer);
  }, [at]);
  const left = at === null ? 0 : secondsLeft(at, now);
  return left > 0 ? left : null;
}

/** The pause a screen reader gets between a PC's state and what is said under it. Not drawn, and left out of a selection. */
export function SpokenBreak() {
  return <span className="visually-hidden select-none"> · </span>;
}

/**
 * A PC that does not answer, on its sidebar row: one word for its state, why under it, and Check again (the
 * account's PCs list and Needs you say the same, relayPcState.tsx). The caller supplies the row word. Without `onCheck` (a device that only watches) the
 * row explains and offers nothing. `retryAt`: when the server tries it again on its own (retryDeadline), said as
 * the time left, so nobody presses Check again only to wait.
 */
export function MachineOffLine({ word, reason, nextStep = null, title, retryAt, checking, onCheck, onAddBack, returnFocus }: { word: string; reason: string | null; nextStep?: string | null; title?: string; retryAt?: number | null; checking: boolean; onCheck?: (() => void) | undefined; onAddBack?: (() => void) | undefined; returnFocus?: () => HTMLElement | null }) {
  const t = useT();
  const retryIn = useRetryIn(retryAt ?? null);
  const button = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(returnFocus);
  focusBack.current = returnFocus;
  // the PC answering takes this row away: a focused Check again hands the focus on while it is still in the page
  useLayoutEffect(() => () => { if (document.activeElement === button.current) focusBack.current?.()?.focus({ preventScroll: true }); }, []);
  return <div className="machine-off flex flex-wrap items-start gap-2 pt-0 pr-[var(--side-gutter)] pb-2 pl-[var(--machine-indent)]">
    <div className="machine-off-words min-w-0 flex-[1_1_8rem]">
      <p className="machine-state is-off m-0 flex flex-col gap-[calc(var(--hairline)*2)] p-0 text-xs leading-[var(--lh-tight)]" role="status" title={title}>
        <span className="machine-state-word font-medium text-text-dim">{word}</span>
        {reason !== null && <span className="machine-state-detail block overflow-visible leading-[var(--lh-base)] wrap-anywhere text-text-dim select-text [-webkit-touch-callout:default]"><SpokenBreak />{reason}</span>}
        {nextStep !== null && <span className="machine-state-next text-text"><SpokenBreak />{nextStep}</span>}
      </p>
      {/* outside the status: read when the reader comes to it, not out loud every second */}
      {retryIn !== null && <p className="machine-state-detail machine-retry-in m-0 block overflow-visible text-xs tabular-nums leading-[var(--lh-base)] wrap-anywhere text-text-dim select-text [-webkit-touch-callout:default]">{t("Trying again in {n} s", { n: retryIn })}</p>}
    </div>
    {onCheck !== undefined && <button ref={button} type="button" className="btn machine-recheck flex-none aria-disabled:cursor-default aria-disabled:opacity-55 hover:aria-disabled:bg-elevated" aria-disabled={checking || undefined} aria-busy={checking || undefined} onClick={() => { if (!checking) onCheck(); }}>{t(checking ? "Checking…" : "Check again")}</button>}
    {/* a removed PC: its one way back (PagePcs.addBack) */}
    {onAddBack !== undefined && <button type="button" className="btn machine-recheck flex-none" onClick={onAddBack}>{t("Add back")}</button>}
  </div>;
}
