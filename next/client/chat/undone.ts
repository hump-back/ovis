import type { Receipt } from "../../protocol/v1.ts";
import { language } from "../words.ts";

const WORDS = {
  en: { failed: "Not done. Try again.", question: "Not done: a question waits for an answer.", draft: "Not done: somebody's words stand in the terminal's input line.", no_input: "Not done: the terminal shows another view.", unclear: "Not sure that was done. Look at the terminal." },
  ko: { failed: "하지 못했어요. 다시 눌러 주세요.", question: "하지 못했어요. 답을 기다리는 질문이 있어요.", draft: "하지 못했어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "하지 못했어요. 터미널에 다른 화면이 열려 있어요.", unclear: "됐는지 확인하지 못했어요. 터미널을 확인하세요." },
}[language];

/** What is known of a press whose answer was lost on the way. */
export const LOST: Receipt = { request: "", result: "unclear" };
/** Why nothing came of a press, by what the PC said of it; null where it was not reached. */
export function undone(receipt: Receipt | null): string {
  const why = receipt?.result === "refused" ? receipt.why : receipt?.result === "unclear" ? "unclear" : "failed";
  return why === "question" || why === "draft" || why === "no_input" || why === "unclear" ? WORDS[why] : WORDS.failed;
}
