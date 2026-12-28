/**
 * Formal TLA-ts model of `UploadWait` (`apps/web/src/lib/uploadWait.ts`).
 *
 * Imports and drives the production `UploadWait` class and `takeLeft` directly, as `Composer.tsx` and `useUploadWait`
 * (`composerTaps.ts`) do: a press takes what the box showed at its last render, everything else changes at any moment, and
 * the box asks what becomes of the press only as it renders. So several changes can fall between two of its looks. A
 * finished upload puts its path in the text, renders the box (`flushSync`) and then has its tile ready, in one go. The
 * files are alike, so what happens to one happens to the first that still uploads.
 *
 * Verifies:
 * - `nothingWrongWasDone`, judged at every render:
 *   - a message goes once for a press, held if it was pressed to be held, and only while the text the person wrote, the
 *     conversation, the question, the draft and the files are the ones it was pressed on, with every file in but one the box
 *     already showed as failed, which a Send with no upload leaves out too;
 *   - it never goes once the person typed on, pressed Cancel or Escape or left the pane, or after a drop the box showed
 *     or another Codex conversation was chosen in the chat;
 *   - a conversation the host does not name for a moment ends no wait, and nothing goes while it is not named: a press
 *     made then goes to the one shown before, or not at all;
 *   - nothing is said of a press that is over;
 *   - a pane opened again tells of the press left in it, once, and not in another conversation.
 * - `aWaitEnds`: a box that shows another conversation does not wait, nor one that shows no upload any more, but for a
 *   conversation the host does not name right then, and not for the one before it when the press was made without one.
 * - `noPressVanishes`: a press waits, has gone, was taken back by the person, or is told of.
 *
 * Bounds: 2 files, 2 presses (the first to hold, the second not), 1 change from outside (2 with `--full`), one of each kind
 * but the question, which opens and closes. A box with no file left, or left and opened again, has nothing more to do.
 * Left out: how long a wait for the conversation's name lasts (`useUploadWait`), the agent and the comments (compared as the question is), what the send itself refuses, and a connection that
 * drops and is back before the box renders, which no part of the box sees.
 *
 * Traceability: `apps/web/src/lib/uploadWait.ts`, `apps/web/src/components/composerTaps.ts`
 */
import { takeLeft, UploadWait, type UploadWaitFile, type UploadWaitView } from "../apps/web/src/lib/uploadWait.ts";
import { FULL } from "./bounds.ts";

const CHANGES = FULL ? 2 : 1;
const DRAFT = "draft";

interface Asked { readonly written: number; readonly replacements: number; readonly drops: number; readonly conversation: string | null; readonly card: string | null; readonly files: number; readonly failed: number; readonly hold: boolean }

let files: UploadWaitFile[] = [{ id: 1, state: "uploading" }, { id: 2, state: "uploading" }];
/** the paths in the text, by file */
let paths = "";
/** how often the text was written by hand or from elsewhere: what the uploads add is not counted */
let written = 0;
let replacements = 0;
/** null while the host names none, for a moment */
let conversation: "one" | "two" | null = "one";
let card: "q" | null = null;
let connected = true;
/** the Codex conversation chosen in the chat, which the pane's own does not say */
let chosen: "here" | "there" = "here";

const wait = new UploadWait();
let open = true;
let drops = 0;
let shownConnected = true;
let shownChosen: "here" | "there" = "here";
/** what the box showed at its last render, and whether anything changed since */
let shown: UploadWaitView = { text: "0", draftKey: DRAFT, replacements: 0, drops: 0, agent: "claude", conversation: "one", card: null, comments: "" };
let shownFiles: readonly UploadWaitFile[] = files;
let stale = true;
/** the conversation the box last showed; null before its first render */
let shownNamed: "one" | "two" | null = null;
let drawn = false;

let asked: Asked | null = null;
let presses = 0;
let changes = 0;
/** a press that waited as the pane was left */
let leftPress: Asked | null = null;
/** the pane was opened again, and said what it had to say */
let told = false;
let violation: string | null = null;

const textNow = (): string => `${String(written)}${paths}`;
const viewNow = (): UploadWaitView => ({ text: textNow(), draftKey: DRAFT, replacements, drops, agent: "claude", conversation, card, comments: "" });

const failed = (shown: readonly UploadWaitFile[]): number => shown.filter(({ state }) => state === "error").length;

const change = (): boolean => {
  if (changes >= CHANGES || (open && files.length === 0)) return false;
  changes += 1;
  stale = true;
  return true;
};

export const pressesSend = (): void => {
  if (!drawn || !open || presses >= 2 || !shownConnected || !shownFiles.some(({ state }) => state === "uploading")) return;
  const hold = presses === 0;
  presses += 1;
  const waited = wait.waiting();
  wait.press(shown, shownFiles, { now: false, hold });
  if (waited) return;
  asked = { written: Number(shown.text[0]), replacements: shown.replacements, drops: shown.drops, conversation: shownNamed, card: shown.card, files: shownFiles.length, failed: failed(shownFiles), hold };
};

/** The box renders, and looks after its press as `useUploadWait` does. */
export const renders = (): void => { if (open && stale) render(); };
function render(): void {
  const dropsBefore = drops;
  if (shownConnected && !connected) drops += 1;
  if (shownChosen !== chosen) drops += 1;
  shownConnected = connected;
  shownChosen = chosen;
  shown = viewNow();
  shownFiles = files;
  stale = false;
  drawn = true;
  shownNamed = conversation ?? (dropsBefore === drops ? shownNamed : null);
  const step = wait.next(shown, connected, files);
  if (step.is === "none" || step.is === "waiting") return;
  if (asked === null) { violation ??= "something said of a press that is over"; return; }
  const pressed = asked;
  asked = null;
  const sameText = written === pressed.written && replacements === pressed.replacements;
  const sameRest = card === pressed.card && drops === pressed.drops && connected && files.length === pressed.files;
  if (step.is === "changed" && sameText && sameRest && conversation === null) violation ??= "a wait ended because the conversation was not named for a moment";
  if (step.is !== "send") return;
  if (step.hold !== pressed.hold) violation ??= "a message held that was to go, or the other way round";
  if (!sameText) violation ??= "another text sent";
  if (conversation !== pressed.conversation) violation ??= "sent to another conversation";
  if (!sameRest) violation ??= "sent as the answer of another question, after the connection dropped or without one of its files";
  if (files.filter(({ state }) => state === "ready").length !== pressed.files - pressed.failed) violation ??= "sent before its files were in, or without one that failed since";
  // the send takes its text and files out of the box
  written += 1;
  paths = "";
  files = [];
  stale = true;
}

const uploading = (): number | undefined => files.find(({ state }) => state === "uploading")?.id;
const becomes = (id: number, state: "ready" | "error"): void => { files = files.map((file) => file.id === id ? { id, state } : file); };
export const uploadEnds = (): void => {
  const id = uploading();
  if (!open || id === undefined) return;
  const from = textNow();
  paths += id === 1 ? "a" : "b";
  wait.follow(from, textNow());
  render();
  becomes(id, "ready");
  stale = true;
};
export const uploadFails = (): void => {
  const id = uploading();
  if (open && id !== undefined && change()) becomes(id, "error");
};
export const fileIsRemoved = (): void => {
  const id = uploading();
  if (open && id !== undefined && change()) files = files.filter((file) => file.id !== id);
};

/** The person's own words: typed in the box, Cancel or Escape. */
export const typesOn = (): void => {
  if (!open || !change()) return;
  wait.end();
  asked = null;
  written += 1;
};
export const cancels = (): void => {
  if (!open || !wait.end()) return;
  asked = null;
  stale = true;
};
/** Words that come another way: a quote. */
export const isWrittenTo = (): void => { if (open && written < 2 && change()) written += 1; };
export const anotherTabWrites = (): void => { if (open && replacements === 0 && change()) replacements += 1; };
export const conversationChanges = (): void => { if (conversation !== "two" && change()) conversation = "two"; };
export const conversationIsNotNamed = (): void => { if (conversation === "one" && change()) conversation = null; };
/** The time limit of `useUploadWait`: the name shown before is not waited for by a press made from now on. */
export const theNameIsGivenUp = (): void => { if (drawn && conversation === null && shown.conversation === null && shownNamed !== null) { wait.forget(); shownNamed = null; stale = true; } };
export const conversationIsNamedAgain = (): void => { if (conversation === null) { conversation = "one"; stale = true; } };
export const questionChanges = (): void => { if (open && change()) card = card === null ? "q" : null; };
export const anotherCodexChatIsChosen = (): void => { if (open && chosen === "here" && change()) chosen = "there"; };
/** One not written to yet, which has no name: `/new`, or the chat's own button. */
export const aNewCodexChatIsChosen = (): void => { if (open && chosen === "here" && change()) { chosen = "there"; conversation = null; } };
export const connectionDrops = (): void => { if (open && connected && change()) connected = false; };
export const connectionIsBack = (): void => { if (open && !connected) { connected = true; stale = true; } };

export const leaves = (): void => {
  if (!open) return;
  leftPress = asked;
  asked = null;
  open = false;
  wait.leave();
  if (wait.waiting()) violation ??= "a box that is gone still waits";
  files = [];
  shownFiles = [];
  shown = viewNow();
};
export const isOpenedAgain = (): void => {
  if (open || told) return;
  told = true;
  const said = takeLeft(DRAFT, conversation);
  if (said !== (leftPress !== null && (conversation === null || leftPress.conversation === conversation))) violation ??= said ? "told of a press nobody left here" : "a press that was left is not told of";
  if (takeLeft(DRAFT, conversation)) violation ??= "told twice of one press";
};

export const nothingWrongWasDone = (): boolean => violation === null;
export const aWaitEnds = (): boolean => !open || stale || !wait.waiting() || (conversation === null && asked?.conversation !== null)
  || (files.some(({ state }) => state === "uploading") && conversation === asked?.conversation);
export const noPressVanishes = (): boolean => (asked !== null) === (open && wait.waiting());
