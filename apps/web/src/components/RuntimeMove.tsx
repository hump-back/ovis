/**
 * The move to herdr-core, offered from Settings → Runtime's herdr-core row (or the install before it).
 * While earlier moves' terminals hold the move back, the row reads the server every two seconds to see them go.
 * Its dialog previews what every pane becomes and starts the move, then follows it, reading the
 * server every two seconds only while it is open: the wait for busy panes (Cancel ends it; a shell's
 * command can be ended there, all at once after a confirm, and an agent's pane opened), the steps,
 * and the end.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";

import type { MovePane, MovePlan, MovePlanResponse, MoveStopAllOffer } from "../../../../packages/protocol/runtime-move.ts";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import { cancelMove, confirmStopAll, fetchBridgeHealth, fetchMovePlan, installHerdrCore, prepareStopAll, reopenMoveAgents, startMove, stopMovePane } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { MOVE_PROGRESS_EVENT, takeMoveProgress, type MoveProgressRequest } from "../lib/moveProgressRequest.ts";
import { moveInProgress, runningCommands, said } from "../lib/runtimeMove.ts";
import { awaitRestart } from "../lib/runtimeSwitch.ts";
import { MovingView, PlanView, ResultView, WaitingView, useFreshStartReview } from "./RuntimeMoveViews.tsx";
import { useEarlierMove } from "./RuntimeMovePrevious.tsx";
import { UiDialog, UiDialogBody, UiDialogFooter, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

const POLL_MS = 2000;

/**
 * Reads the move's plan again every POLL_MS while `active`, until it is not or the caller unmounts: each read within
 * fetchMovePlan's deadline, and every read still on its way given up (aborted) then.
 */
function useMovePlanPoll(active: boolean, onAnswer: (next: MovePlanResponse) => void, onError: (reason: unknown) => void): void {
  const latest = useRef({ onAnswer, onError });
  latest.current = { onAnswer, onError };
  useEffect(() => {
    if (!active) return;
    const asked = new AbortController();
    const timer = setInterval(() => {
      void fetchMovePlan(asked.signal).then((next) => { if (!asked.signal.aborted) latest.current.onAnswer(next); }, (reason: unknown) => { if (!asked.signal.aborted) latest.current.onError(reason); });
    }, POLL_MS);
    return () => { asked.abort(); clearInterval(timer); };
  }, [active]);
}

interface Options {
  bootId: string | null;
  onServerRestarted?: (() => void) | undefined;
  onOpenPane?: (machineId: string, paneId: string) => void;
  /** the plain runtime switch, asked from the move's plan by someone who wants to switch without moving */
  onSwitchOnly: () => void;
}

/**
 * `pending`: the server has not answered yet, so whether a move is offered is not known; `action` is then the move's
 * button, disabled until the answer comes. `offered`: a move, or the install before one, is offered. `action` and `condition` go on the herdr-core row while it is; `dialog` is drawn
 * wherever the page is, a restart's notice included.
 */
export interface RuntimeMoveOffer {
  pending: boolean;
  offered: boolean;
  action: ReactNode;
  condition: ReactNode;
  dialog: ReactNode;
}

export function useRuntimeMove({ bootId, onServerRestarted, onOpenPane, onSwitchOnly }: Options): RuntimeMoveOffer {
  const t = useT();
  const [answer, setAnswer] = useState<MovePlanResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  // the row's lookup: the boot it last settled for, and whether it read an answer. `answer` is the dialog's last view,
  // which a failed lookup leaves as it is, so an open dialog stays; the row goes by the lookup alone
  const [lookup, setLookup] = useState<{ boot: string | null; read: boolean } | null>(null);
  const from = useRef<string | null>(bootId);
  const followed = useRef(false);

  const openDialog = useCallback((): void => {
    void fetchBridgeHealth().then((health) => { from.current = health.web_ui?.boot_id ?? bootId; }, () => { from.current = bootId; });
    setOpen(true);
  }, [bootId]);
  // a move started from the one-time suggestion: its wait, with Cancel, is shown as if it was started here. Taken as the
  // read starts and kept by this page, so a page closed, or a read that failed, leaves nothing to open on a later visit
  const progressAsked = useRef<MoveProgressRequest | null>(null);
  useEffect(() => {
    let asked = new AbortController();
    const read = (): void => {
      asked.abort();
      const { signal } = asked = new AbortController();
      progressAsked.current = takeMoveProgress() ?? progressAsked.current;
      void fetchMovePlan(signal).then((next) => {
        if (signal.aborted) return;
        setAnswer(next);
        setLookup({ boot: bootId, read: true });
        // whatever the state: a move that can go at once still reads idle until its server has checked the core
        const request = progressAsked.current;
        progressAsked.current = null;
        if (request === null) return;
        // the move is under way: the server's health may already be the one it restarted into
        if (request.boot === null) openDialog();
        else { from.current = request.boot; setOpen(true); }
      }, () => {
        if (signal.aborted) return;
        progressAsked.current = null;
        setLookup({ boot: bootId, read: false });
      });
    };
    read();
    window.addEventListener(MOVE_PROGRESS_EVENT, read);
    return () => { asked.abort(); window.removeEventListener(MOVE_PROGRESS_EVENT, read); };
  }, [bootId, openDialog]);
  // while earlier moves' terminals hold the move back, the row has no action for a program it leaves alone: only reading
  // again shows it ended, and with it the shells' end or the move
  const previous = answer?.available === true && !open ? answer.previous ?? null : null;
  useMovePlanPoll(previous !== null, setAnswer, () => {});
  const earlier = useEarlierMove(previous, () => void fetchMovePlan().then(setAnswer, () => {}));

  const pending = lookup?.boot !== bootId;
  const waiting = <button type="button" className="btn" disabled aria-busy="true">{t("Move…")}</button>;
  if (answer === null) return { pending, offered: false, action: pending ? waiting : null, condition: null, dialog: null };
  const offered = answer.available || answer.install !== undefined;
  const { state } = answer.status;
  const dialog = open && (
    <RuntimeMoveDialog answer={answer} onAnswer={setAnswer} onClose={() => setOpen(false)} onSwitchOnly={() => { setOpen(false); onSwitchOnly(); }} onOpenPane={onOpenPane ? (paneId) => onOpenPane(LOCAL_MACHINE, paneId) : null} follow={() => {
      if (followed.current) return;
      followed.current = true;
      paneLifetimes.runtimeSwitched(LOCAL_MACHINE);
      awaitRestart("herdr-core", {
        from: from.current,
        boot: () => fetchBridgeHealth().then((health) => ({ id: health.web_ui?.boot_id ?? null, accepted: health.accepted === true })),
        onBack: () => { paneLifetimes.runtimeSwitched(LOCAL_MACHINE); onServerRestarted?.(); },
      });
    }} onStarted={() => { followed.current = false; }} />
  );
  if (pending) return { pending, offered: false, action: waiting, condition: null, dialog };
  if (lookup?.read === false) return { pending, offered: false, action: null, condition: null, dialog };
  if (!answer.available && answer.install && !open) {
    const install = async (): Promise<void> => {
      setInstalling(true);
      setInstallError(null);
      try {
        await installHerdrCore();
        const next = await fetchMovePlan();
        setAnswer(next);
        if (next.available) openDialog();
      } catch (reason: unknown) {
        setInstallError(said(reason));
        void fetchMovePlan().then(setAnswer, () => {});
      } finally {
        setInstalling(false);
      }
    };
    return {
      pending: false,
      offered,
      action: <button type="button" className="btn" disabled={installing} onClick={() => void install()}>{installing ? t("Installing…") : t("Install and move…")}</button>,
      condition: installError === null
        ? <span className="settings-hint">{t("Installs herdr-core {version} into ~/.local/bin, then shows what moves before anything does.", { version: answer.install.version })}</span>
        : <span className="settings-condition" role="alert">{t("Could not install: {detail}", { detail: installError })}</span>,
      dialog,
    };
  }
  // earlier moves' terminals on herdr-core (or a herdr-core that could not be asked): the row says so, and a new move
  // waits; a move that ended without moving everything can still be looked at
  if (previous !== null) {
    const unfinished = state === "interrupted" || state === "rolled_back";
    const action = unfinished ? <>{earlier.action}<button type="button" className="btn" onClick={openDialog}>{t("See the last move…")}</button></> : earlier.action;
    return { pending: false, offered, action, condition: earlier.condition, dialog };
  }
  const label = state === "waiting" ? t("Waiting…") : state === "moving" ? t("Moving…") : t("Move…");
  const action = answer.available ? <button type="button" className="btn" onClick={openDialog}>{label}</button> : null;
  return { pending: false, offered, action, condition: null, dialog };
}

type View = "plan" | "waiting" | "moving" | "done" | "result";

const NO_PLAN: MovePlan = { workspaces: [], panes: [], ready: false, revision: "" };

function RuntimeMoveDialog({ answer, onAnswer, onClose, onSwitchOnly, onOpenPane, follow, onStarted }: { answer: MovePlanResponse; onAnswer: (answer: MovePlanResponse) => void; onClose: () => void; onSwitchOnly: () => void; onOpenPane: ((paneId: string) => void) | null; follow: () => void; onStarted: () => void }) {
  const t = useT();
  const id = useId();
  const first = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // End all and move now was pressed: the list the server offered to end, asked once more before anything is ended
  const [confirming, setConfirming] = useState<MoveStopAllOffer | null>(null);
  const { status } = answer;
  const view: View = status.state === "waiting" || status.state === "moving" || status.state === "done" ? status.state
    : (status.state === "rolled_back" || status.state === "interrupted") && !acknowledged ? "result" : "plan";

  useEffect(() => { if (pending) surface.current?.focus(); }, [pending]);
  // An earlier poll must not replace the plan fetched by a button press.
  useMovePlanPoll(!pending, (next) => { onAnswer(next); setError(null); }, (reason) => setError(said(reason)));
  // a move's end restarts the server on herdr-core
  useEffect(() => { if (status.state === "done") follow(); }, [status.state, follow]);
  useEffect(() => { if (view !== "waiting") setConfirming(null); }, [view]);
  // an ended move's result stays while the person reads it, even once no new move is offered
  const ended = status.state === "rolled_back" || status.state === "interrupted";
  useEffect(() => { if (!answer.available && status.state !== "done" && !moveInProgress(status) && !ended) onClose(); }, [answer.available, status, ended, onClose]);

  const act = async (deed: () => Promise<void>): Promise<void> => {
    setPending(true);
    setError(null);
    try { await deed(); }
    catch (reason: unknown) { setError(said(reason)); }
    finally { setPending(false); }
  };
  const start = (revision: string) => act(async () => {
    try { await startMove(revision); }
    catch (reason: unknown) { onAnswer(await fetchMovePlan()); throw reason; }
    setAcknowledged(false);
    onStarted();
    onAnswer(await fetchMovePlan());
  });
  const cancel = () => act(async () => { await cancelMove(); onAnswer(await fetchMovePlan()); });
  const again = () => act(async () => {
    const next = await fetchMovePlan();
    onAnswer(next);
    setAcknowledged(next.status.state !== "done");
  });
  // the agents the server offers to reopen, as drawn: the click names that move and those agents, so the server starts
  // none it did not show and none of a later move. A second press before the button is drawn disabled sends nothing
  const offer = status.state === "interrupted" ? status.reopen ?? null : null;
  const reopening = useRef(false);
  const reopen = (shown: NonNullable<typeof offer>) => {
    if (reopening.current) return;
    reopening.current = true;
    void act(async () => {
      try { await reopenMoveAgents(shown); } finally { onAnswer(await fetchMovePlan()); }
    }).finally(() => { reopening.current = false; });
  };
  const stopping = status.state === "waiting" ? status.stopping ?? [] : [];
  // the command each row shows: the server ends none that runs in its place
  const shown = (pane: MovePane): string | null => pane.verdict.kind === "busy" ? pane.verdict.command : null;
  const stop = (pane: MovePane, force: boolean) => act(async () => { await stopMovePane(pane.pane_id, shown(pane), force); onAnswer(await fetchMovePlan()); });
  const askStopAll = () => act(async () => {
    const offer = await prepareStopAll();
    if (offer.panes.length > 0) setConfirming(offer);
    else onAnswer(await fetchMovePlan());
  });
  // the server ends exactly the list it offered, or refuses when the panes changed: then the person asks again
  const stopAll = (offer: MoveStopAllOffer) => act(async () => {
    setConfirming(null);
    try { await confirmStopAll(offer.token); } finally { onAnswer(await fetchMovePlan()); }
  });

  const fresh = useFreshStartReview(t, view === "plan" && answer.available ? answer.plan : null);
  if (!answer.available && !ended) return null;
  // with no move offered, only the result is shown, by the journal alone
  const plan = answer.available ? answer.plan : NO_PLAN;
  const untried = runningCommands(plan).filter((pane) => !stopping.some((entry) => entry.pane_id === pane.pane_id)).length;
  return (
    <UiDialog
      open
      onClose={onClose}
      busy={pending}
      surfaceRef={surface}
      initialFocus={first}
      className="runtime-move [@media(min-width:641px)]:w-[min(100%,520px)] focus:outline-none"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-lead`}
      data-view={view}
    >
      <UiDialogHeader>
        <UiDialogTitle id={`${id}-title`}>{t("Move everything to herdr-core")}</UiDialogTitle>
        <button type="button" className="icon-button" aria-label={t("Close")} disabled={pending} onClick={onClose}><X aria-hidden="true" /></button>
      </UiDialogHeader>
      <UiDialogBody>
        {view === "plan" && <PlanView t={t} plan={plan} leadId={`${id}-lead`} />}
        {fresh.notice}
        {view === "waiting" && <WaitingView t={t} plan={plan} leadId={`${id}-lead`} confirming={confirming ? confirming.panes : null} stopping={stopping} pending={pending} onStop={(pane, force) => void stop(pane, force)} onOpenPane={onOpenPane} />}
        {view === "moving" && status.state === "moving" && <MovingView t={t} status={status} leadId={`${id}-lead`} />}
        {view === "done" && <p className="runtime-move-lead m-0 mb-3 text-text-strong text-sm" id={`${id}-lead`} role="status">{t("Now running on herdr-core. To go back to herdr, switch the runtime again.")}</p>}
        {view === "result" && (status.state === "rolled_back" || status.state === "interrupted") && <ResultView t={t} plan={plan} status={status} leadId={`${id}-lead`} />}
        {error && <p className="runtime-move-error m-0 mt-3 text-status-blocked text-xs [overflow-wrap:anywhere]" role="alert">{error}</p>}
      </UiDialogBody>
      <UiDialogFooter className="flex-wrap">
        {view === "plan" && <>
          <button type="button" className="btn btn-ghost runtime-move-switch-only me-auto [@media(max-width:480px)]:basis-full" disabled={pending} onClick={onSwitchOnly}>{t("Switch the view only, without moving")}</button>
          <button ref={first} type="button" className="btn" disabled={pending} onClick={onClose}>{t("Cancel")}</button>
          <button type="button" className="btn btn-primary" disabled={pending || fresh.pending} onClick={() => void start(plan.revision)}>{plan.ready ? t("Move everything") : t("Move everything once all work is done")}</button>
        </>}
        {view === "waiting" && (confirming ? <>
          <button ref={first} type="button" className="btn" disabled={pending} onClick={() => setConfirming(null)}>{t("Back")}</button>
          <button type="button" className="btn btn-danger" disabled={pending} onClick={() => void stopAll(confirming)}>{t("End and move")}</button>
        </> : <>
          <button ref={first} type="button" className="btn" disabled={pending} onClick={() => void cancel()}>{t("Cancel")}</button>
          {untried > 0
            ? <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void askStopAll()}>{t("End all and move now")}</button>
            : <button type="button" className="btn btn-primary" disabled>{t("Waiting for work to finish…")}</button>}
        </>)}
        {(view === "moving" || view === "done") && <button ref={first} type="button" className="btn" onClick={onClose}>{t("Close")}</button>}
        {view === "result" && <>
          <button ref={first} type="button" className="btn" disabled={pending} onClick={onClose}>{t("Close")}</button>
          {offer !== null && offer.panes.length > 0 && <button type="button" className="btn" disabled={pending} onClick={() => reopen(offer)}>{offer.panes.length === 1 ? t("Reopen 1 agent in herdr") : t("Reopen {n} agents in herdr", { n: offer.panes.length })}</button>}
          {answer.available && <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void again()}>{t("Try again")}</button>}
        </>}
      </UiDialogFooter>
    </UiDialog>
  );
}

