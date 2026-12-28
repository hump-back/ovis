import "./ProgressBar.css";

import type { ReactNode } from "react";

import { cn } from "./ui/cn.ts";

/** A wait's thin bar: filled to `percent`, or sliding while how far it is cannot be told (null). */
export function ProgressBar({ label, percent, valueText }: { readonly label: string; readonly percent: number | null; readonly valueText?: string | undefined }) {
  return <div className="bridge-progress-bar relative h-[6px] overflow-hidden rounded-pill bg-switch-track shadow-inset" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} {...(percent === null ? {} : { "aria-valuenow": percent })} {...(valueText === undefined ? {} : { "aria-valuetext": valueText })}>
    <span className={cn("absolute inset-y-0 left-0 [border-radius:inherit] bg-status-working transition-[width] duration-[var(--dur-base)] ease-out motion-reduce:transition-none", percent === null && "is-indeterminate")} style={percent === null ? undefined : { width: `${percent}%` }} />
  </div>;
}

/** What a wait is doing now, how far along it is beside it (`count`), and its bar under it. */
export function ProgressLine({ label, count = null, percent, valueText, className, children }: {
  readonly label: string; readonly count?: string | null; readonly percent: number | null; readonly valueText?: string; readonly className?: string; readonly children?: ReactNode;
}) {
  return <div className={cn("bridge-progress", className)}>
    <p className="bridge-progress-step"><span>{label}</span>{count !== null && <span className="bridge-progress-count flex-none whitespace-nowrap text-text-dim tabular-nums">{count}</span>}</p>
    <ProgressBar label={label} percent={percent} valueText={valueText} />
    {children}
  </div>;
}
