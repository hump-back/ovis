import { parseQwenTranscript } from "./qwen/qwen.ts";
import type { ConversationTurn } from "../../../packages/protocol/protocol.ts";
import { parseAgyTranscript } from "./agy/agy.ts";
import { createClaudeTranscriptParser, parseClaudeTranscript } from "./claude/claude-transcript.ts";
import { lineNotifications, subagentDetails } from "./claude/claude-subagents.ts";
import { createCodexTranscriptParser, parseCodexTranscript } from "./codex/codex-transcript-parser.ts";
import { answerVersion, ConversationUnavailable, HistoryChanged, type ConversationPage, type RecognizedConversation, type StreamSource } from "./common/conversation-shared.ts";
import type { OmoAskState } from "./common/omo-ask.ts";
import type { SubagentDetail } from "./common/subagent-detail.ts";
import { createOmpTranscriptParser, parseOmpTranscript, type TranscriptParser } from "./common/transcript-records.ts";
import { dshConversation, type DshTranscript } from "./dsh/dsh.ts";
import { parseGrokTranscript, GrokUnavailable } from "./grok/grok.ts";
import { hermesConversationPage } from "./hermes/hermes.ts";
import { ompBlobStore } from "./omp/omp.ts";
import { opencodeConversation } from "./opencode/opencode.ts";

export interface ParseContext {
  path: string;
  taskTitles?: Map<string, string> | undefined;
  noticed?: Set<string> | undefined;
  omoAskIds?: Map<string, OmoAskState> | undefined;
  subagents?: ReadonlyMap<string, SubagentDetail> | undefined;
}

export interface StreamReader {
  parse(text: string, context: ParseContext): ConversationTurn[];
  readonly incremental?: (context: ParseContext) => TranscriptParser;
}

/** Only native notification records name metadata files. Quoted tool output names none. */
export function collectSubagentIds(text: string, ids: Set<string>): void {
  if (!text.includes("<task-notification>")) return;
  for (const line of text.split("\n")) for (const notice of lineNotifications(line)) if (notice.agent) ids.add(notice.taskId);
}

/** The same fold reads a page and an active turn. Only omp uses a blob store. */
function piFamily(agent: "pi" | "omo" | "omp"): StreamReader {
  const options = ({ path, taskTitles, omoAskIds }: ParseContext) => ({
    images: true, blobs: agent === "omp" ? ompBlobStore(path) : null, taskTitles,
    ...(agent === "omo" ? { omoAskIds: omoAskIds ?? new Map<string, OmoAskState>() } : {}),
  });
  return {
    parse: (text, context) => parseOmpTranscript(text, Infinity, options(context)),
    incremental: context => createOmpTranscriptParser(options(context)),
  };
}

type SourceAgent<Source extends string> = Source extends `${infer Agent}-transcript` ? Agent : never;

export const streamReaders = {
  qwen: { parse: text => parseQwenTranscript(text) },
  pi: piFamily("pi"), omo: piFamily("omo"), omp: piFamily("omp"),
  claude: {
    parse(text, { path, noticed }) {
      const ids = new Set<string>();
      collectSubagentIds(text, ids);
      return parseClaudeTranscript(text, Infinity, { subagents: ids.size ? subagentDetails(path, ids) : undefined, noticed });
    },
    incremental: ({ subagents, noticed }) => createClaudeTranscriptParser({ subagents, noticed }),
  },
  codex: { parse: text => parseCodexTranscript(text, Infinity), incremental: () => createCodexTranscriptParser() },
  agy: { parse: (text, { path }) => parseAgyTranscript(text, path) },
  grok: { parse(text, { path }) {
    try { return parseGrokTranscript(text, path); } catch (error) {
      if (error instanceof GrokUnavailable) throw new ConversationUnavailable("transcript_missing");
      throw error;
    }
  } },
} satisfies Record<SourceAgent<StreamSource>, StreamReader>;

/** Stores with their own paging and cursors are read only after the pane has proved the binding. */
export interface PageStores {
  dsh: DshTranscript;
  hermes: { sessionId: string; path: string };
  opencode: { session: string; path: string };
}

type NativeReaders = {
  [K in SourceAgent<Exclude<RecognizedConversation["source"], StreamSource>>]:
    (store: PageStores[K], page: ConversationPage) => RecognizedConversation | Promise<RecognizedConversation>;
};

export const pageReaders = {
  dsh: dshConversation,
  hermes: ({ sessionId, path }, page) => hermesConversationPage(sessionId, path, page),
  opencode: ({ session, path }, page) => {
    const answer = opencodeConversation(path, session, page);
    if (answer.kind === "history_changed") throw new HistoryChanged();
    if (answer.kind === "unavailable") throw new ConversationUnavailable(answer.reason);
    const { kind: _kind, signature, ...conversation } = answer;
    const key = `opencode\0${path}\0${session}\0${page.before ?? ""}\0${page.since ?? ""}\0${page.from ?? ""}\0${page.prompts ?? ""}`;
    return { source: "opencode-transcript", ...conversation, version: answerVersion(key, signature) };
  },
} satisfies NativeReaders;
