/**
 * The conversations whose made-up part of `history_id` is kept (a revision or an epoch no file holds). Losing one is
 * not a slower read: the next read makes up another, and the chat takes the conversation for a different one, drops
 * what it shows and jumps to the bottom. Each is small, so this is far more than the panes a person has open; a closed
 * pane's are forgotten with it (`forgetPaneTranscriptState`).
 */
export const HISTORY_IDS_KEPT = 512;

/**
 * The entries of step ledgers kept read, over all conversations of one agent. Losing a ledger costs reading its file
 * whole again on the server's thread, and one longer than a single read takes never gets read when it is lost between
 * two. A count of files cannot bound this: ledgers hold from a few entries to 100,000. An entry takes about 270 bytes,
 * so this is some 130 MB at the most, and 3 MB for 100 conversations of 100 entries.
 */
export const LEDGERS_KEPT = { entries: 500_000 };
/** What a ledger weighs before its first entry, in entries. */
export const LEDGER_BASE = 16;
