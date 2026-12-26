import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useRef } from "react";
import { handy, useBack } from "./back.ts";
import { t } from "./words.ts";

/** Asks before something ends that nobody brings back. `said`: what came of it when it was asked before. `busy`: it is being done, and no longer to be stopped. */
export function Sure({ title, text, said = null, yes, busy = false, act, onClose }: { title: string; text: string; said?: string | null; yes: string; busy?: boolean; act: () => void; onClose: () => void }) {
  const button = "min-h-9 rounded-md px-4 text-sm font-medium disabled:opacity-50 touch:min-h-11", sure = useRef(false);
  /** Not while it is being done. */
  const leave = (): void | false => { if (busy) return false; sure.current = false; onClose(); };
  useBack(leave, handy());
  return (
    <AlertDialog.Root open onOpenChange={(open) => { if (!open) leave(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-scrim" />
        {/* what had the focus before may end with it: then that is for whatever is shown next */}
        <AlertDialog.Popup finalFocus={() => !sure.current} className="fixed top-1/2 left-1/2 w-96 max-w-[calc(100vw-2rem)] [transform:translate(-50%,-50%)] [--transform-origin:0_0] rounded-xl border border-hair-strong bg-raised p-5 shadow-menu outline-none">
          <AlertDialog.Title className="font-semibold text-strong">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-dim wrap-anywhere">{text}</AlertDialog.Description>
          {said && <p className="mt-2 text-sm text-blocked wrap-anywhere" role="alert">{said}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close className={`${button} hover:bg-hover`} disabled={busy}>{t.cancel}</AlertDialog.Close>
            <button type="button" className={`${button} bg-blocked-soft text-blocked`} disabled={busy} onClick={() => { sure.current = true; act(); }}>{yes}</button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
