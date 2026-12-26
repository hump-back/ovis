export const MOVE_PROGRESS_EVENT = "ovis:move-progress";

/** `boot`: the server's boot as the move was started, which its restart is told from (null: not known). */
export interface MoveProgressRequest { readonly boot: string | null }

let asked: MoveProgressRequest | null = null;

/**
 * Asks Settings → Runtime to open the move's own dialog (a move just started from the one-time suggestion, which may
 * wait for busy panes): kept until Settings takes it, so a page that opens only after this still opens the dialog.
 */
export function askMoveProgress(boot: string | null): void {
  asked = { boot };
  window.dispatchEvent(new Event(MOVE_PROGRESS_EVENT));
}

/** The request for the move's dialog, taken once; null when none was made. */
export function takeMoveProgress(): MoveProgressRequest | null {
  const was = asked;
  asked = null;
  return was;
}
