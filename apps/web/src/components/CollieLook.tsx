import { useContext, useId, useMemo, type RefObject } from "react";
import { GitBranch, X } from "lucide-react";
import { CollieLookContext, lookLine, withLook, type Named } from "../lib/collieLook.ts";
import { useT } from "../lib/i18n.ts";
import { commentsWait } from "../lib/replyComments.ts";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import type { ComposerProps } from "./Composer.tsx";

export interface MessageLook {
  /** what goes with the message in the box, or "": there is nothing to name, or this one does not take it */
  readonly line: string;
  /** The box's own send: the line after the person's words, and to an agent only, as a shell would run a line of it. */
  readonly send: ComposerProps["onSend"];
  readonly chip: { readonly named: Named; readonly detail: string | null; readonly says: string; readonly id: string; readonly leaveOut: () => void } | null;
}

/** `answering`: the box answers the agent's open question. That, a command and a shell line go as they are, as with comments. */
export function useCollieLook(text: string, answering: boolean, onSend: ComposerProps["onSend"]): MessageLook {
  const t = useT();
  const offered = useContext(CollieLookContext);
  const waits = commentsWait(text, answering), id = useId();
  return useMemo(() => {
    if (offered === null) return { line: "", send: onSend, chip: null };
    const { named, branch, mark } = offered, line = lookLine(named, branch, t);
    type Result = Awaited<ReturnType<typeof onSend>>;
    const told = (result: Result): Result => { if (result === true) mark(named.at, "told"); return result; };
    return {
      line: waits ? "" : line,
      send: waits ? onSend : (message, ...[clearDraft, sendAnyway, , ...how]) => {
        const result = onSend(withLook(message, line), clearDraft, sendAnyway, true, ...how);
        return result instanceof Promise ? result.then(told) : told(result);
      },
      chip: { named, detail: named.shared ? branch ?? named.at.folder : null, says: line, id, leaveOut: () => mark(named.at, "out") },
    };
  }, [offered, waits, id, t, onSend]);
}

/** The worktree the message will name, over the box as the comments that go with it are, with its way out. */
export function CollieLookChip({ look: { line, chip }, box }: { look: MessageLook; box: RefObject<HTMLTextAreaElement | null> }) {
  const t = useT();
  if (chip === null) return null;
  const goes = line !== "", { named: { beside, name }, detail } = chip;
  const leaves = t("Leave {name} out of your messages", { name });
  return <div className="composer-quick collie-look flex mb-[var(--space-2)]" role="group" aria-label={t("Worktree named in your message")}>
    <div className={cn(badgeClasses("collie-look-chip max-w-full min-h-[var(--control-h)] px-0 gap-0 text-sm [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]", { tone: "neutral" }), goes && "text-text-strong")}
      title={goes ? t("Goes with your message: {line}", { line: chip.says }) : t("Not sent with a command or an answer")}>
      <span id={chip.id} className="inline-flex items-center gap-[var(--space-1)] min-w-0 pl-[var(--space-3)]">
        <GitBranch aria-hidden="true" />
        <span className="collie-look-name overflow-hidden text-ellipsis whitespace-nowrap leading-[var(--lh-tight)]">{t(beside ? "Beside this chat: {name}" : "Looked at last: {name}", { name })}{detail !== null && <span className="text-text-dim"> · {detail}</span>}</span>
      </span>
      <button type="button" aria-label={leaves} title={leaves}
        className="collie-look-out flex-none inline-flex items-center justify-center min-w-[var(--control-h)] min-h-[var(--control-h)] border-0 rounded-pill focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] bg-transparent text-text-dim cursor-pointer touch-manipulation hover-fine:hover:text-text-strong [@media(pointer:coarse),(max-width:640px)]:min-h-[var(--touch-target)] [@media(pointer:coarse),(max-width:640px)]:min-w-[var(--touch-target)]"
        // the press takes no keys from the box, and one by the keyboard gives them to it: this button goes away
        onMouseDown={(event) => event.preventDefault()} onClick={(event) => { chip.leaveOut(); if (event.detail === 0) box.current?.focus({ preventScroll: true }); }}>
        <X aria-hidden="true" />
      </button>
    </div>
  </div>;
}
