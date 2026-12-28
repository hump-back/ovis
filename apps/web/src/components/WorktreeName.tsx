import type { CollieNames } from "../lib/collieWords.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";
import { MARKDOWN_FILE_CLS, MARKDOWN_FILE_CODE_CLS } from "./FilePathLink.tsx";

/** A worktree's name in its Collie's words, drawn as a file's name is in Chat: a solid line while it is the one beside. */
export function WorktreeName({ names, id, name, code = false }: { names: CollieNames; id: string; name: string; code?: boolean }) {
  const t = useT();
  const says = names.beside ? t("Open {name} beside this chat", { name }) : t("Open {path}", { path: name });
  const shown = names.shown === id;
  return <button type="button" className={cn("worktree-name", MARKDOWN_FILE_CLS, code ? `${MARKDOWN_FILE_CODE_CLS} no-underline! aria-[current=true]:[&_code]:decoration-solid` : "[font-weight:inherit] aria-[current=true]:decoration-solid")}
    title={says} aria-label={says} aria-current={shown ? "true" : undefined}
    // the press moves no focus: the keys stay in the message box where they were
    onMouseDown={(event) => event.preventDefault()} onClick={() => names.open(id)}>{code ? <code>{name}</code> : name}</button>;
}
