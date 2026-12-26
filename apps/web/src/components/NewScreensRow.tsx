import { Sparkles } from "lucide-react";
import { useT } from "../lib/i18n.ts";
import { newFirst, openNew } from "../lib/newScreens.ts";

/** The way back to the new screens, at the foot of the list, on a PC that opens those first. */
export function NewScreensRow() {
  const t = useT();
  return newFirst() && <button type="button" className="btn btn-ghost sidebar-footer-action sidebar-footer-pc" onClick={openNew}>
    <Sparkles aria-hidden="true" /><span className="sidebar-footer-pc-name">{t("Open the new screens")}</span>
  </button>;
}
