import { Copy, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { type Asked, AskedMenu } from "./asked.tsx";
import { copyTold } from "./copy.ts";
import { words } from "./screens/menu-words.ts";

/** What a finger that rests on a link in what was written has in an app whose WebView has no menu for that, also for a device that may only watch. */
export function LinkMenu() {
  const [asked, ask] = useState<Asked | null>(null);
  useEffect(() => {
    const over = new AbortController(), early = { capture: true, signal: over.signal };
    let finger = false;
    document.addEventListener("pointerdown", ({ pointerType }) => { finger = pointerType !== "mouse"; }, early);
    document.addEventListener("contextmenu", (event) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(".says a[href]") : null;
      // it says the same as of a mouse at the end of a stroke over words, which are marked then
      if (!link || !finger || (event as PointerEvent).pointerType === "mouse") return;
      event.preventDefault();
      event.stopPropagation();
      ask({ key: "link", on: link, x: event.clientX, y: event.clientY, by: "finger", open: true });
    }, early);
    return () => over.abort();
  }, []);
  const link = asked?.on as HTMLAnchorElement | undefined;
  return asked?.open && link && <AskedMenu asked={asked} onClose={() => ask(null)} subject={{ title: link.textContent?.trim() || link.href, choices: [
    { icon: Copy, label: words.copyLink, act: () => void copyTold(link.href, "link") }, { icon: ExternalLink, label: words.openLink, act: () => link.click() },
  ] }} />;
}
