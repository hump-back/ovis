import { expect, it } from "bun:test";
import { DEFAULT_SETTINGS } from "./settings-model.ts";
import { saveSettings } from "./settings.ts";
import { memoryStorage, stubGlobals } from "./test-helpers.ts";

const SETTINGS = "../../../../next/client/settings.ts", CHAT = "../../../../next/client/chat/settings.ts", TERMINAL = "../../../../next/client/terminal/settings.ts";
/** They read what is stored once, as they load, and other tests load them too. */
const forget = (): void => { for (const name of [SETTINGS, CHAT, TERMINAL]) delete require.cache[Bun.resolveSync(name, import.meta.dir)]; };

it("the new screens find each setting they know where these screens write it", async () => {
  const localStorage = memoryStorage(), matchMedia = () => ({ matches: false });
  const restore = stubGlobals({ localStorage, matchMedia, window: { localStorage, matchMedia, addEventListener() {} }, CSS: { supports: () => true } });
  forget();
  try {
    expect(saveSettings({
      ...DEFAULT_SETTINGS, theme: "light", language: "ko", density: "compact", uiFontSize: 14, chatFontSize: 15, chatWidth: "wide", chatFontFamily: "Iowan", uiFontFamily: "Inter",
      showUsage: true, pcLoad: false, defaultView: "terminal", enterSends: false, composerAttachLongPaste: false, quickReplies: ["ship it"], showQuickReplies: true, showThinking: true, expandThinking: true, alertSound: true,
      shortcutOverrides: { palette: "ctrl+j" },
      terminalFontFamily: "Hack", terminalFontSize: 17, terminalLineHeight: 1.3, terminalWheelSpeed: 3, terminalImages: false, paneClipboard: false, terminalScrollbackMb: 50, terminalDisplayMode: "wrap",
      terminalInputMode: "line", terminalSecretField: true, terminalKeyboardOnRequest: true, terminalDoubleTapPaste: true, releasePaneAway: true, codexDrag: true,
      terminalFoldKeyBar: true, keyBarHaptics: true, terminalAttachButton: true,
    })).toBe(true);
    const { settings } = await import(SETTINGS) as typeof import("../../../../next/client/settings.ts"), { chatSettings } = await import(CHAT) as typeof import("../../../../next/client/chat/settings.ts"), { terminalSettings } = await import(TERMINAL) as typeof import("../../../../next/client/terminal/settings.ts");
    expect(settings).toMatchObject({
      theme: "light", language: "ko", uiScale: 1, chatScale: 15 / 13 * (14 / 15), chatWidth: "wide", chatFont: "Iowan", uiFont: "Inter",
      usage: true, pcLoad: false, opensWith: "terminal", sound: true, keys: { palette: "ctrl+j" },
    });
    expect(chatSettings).toMatchObject({ enterSends: false, longPaste: false, showsReplies: true, quickReplies: ["ship it"], thinking: true, thoughtsOpen: true });
    expect(terminalSettings).toMatchObject({
      size: 17, lineHeight: 1.3, wheelSpeed: 3, pictures: false, copies: false, history: 50_000_000, wide: "wrap", line: true, hiddenField: true, keyboardOnRequest: true, tapsPaste: true,
      shares: true, codexDrag: true, foldBar: true, haptics: true, attaches: true,
    });
    expect(terminalSettings.font).toContain("Hack");
  } finally { restore(); forget(); }
});
