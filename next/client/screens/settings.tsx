import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Awaited } from "../awaited.tsx";
import { closeSettings, drawn, openedFrom } from "../go.ts";
import { later } from "../later.ts";
import type { ScreenProps } from "../main.tsx";
import { language, t } from "../words.ts";

const useSettings = later(async () => {
  const [{ SettingsDialog }, { words }] = await Promise.all([
    import("../settings-dialog.tsx"),
    language === "ko" ? import("../words/settings/ko.ts") : import("../words/settings/en.ts"),
  ]);
  return { SettingsDialog, words };
});

const focus = (box: HTMLElement | null): void => box?.focus();

/** App settings over the screen, loaded when opened. */
export function SettingsScreen(props: ScreenProps & { open: boolean }) {
  const part = useSettings(props.open), waits = useRef("");
  // whoever does not wait for them has the keyboard back where it was
  useEffect(() => {
    if (!props.open && waits.current === drawn()) openedFrom()?.focus();
    waits.current = props.open && !part ? drawn() : "";
  });
  return part ? <part.SettingsDialog {...props} w={part.words} /> : props.open && createPortal(<div role="dialog" aria-modal aria-label={t.settings} tabIndex={-1} ref={focus} className="fixed inset-0 grid place-items-center bg-scrim outline-none" onKeyDown={({ key }) => { if (key === "Escape") closeSettings(); }} onClick={({ target, currentTarget }) => { if (target === currentTarget) closeSettings(); }}>
    <div className="rounded-xl bg-panel p-8"><Awaited part={useSettings} /></div>
  </div>, document.body);
}
