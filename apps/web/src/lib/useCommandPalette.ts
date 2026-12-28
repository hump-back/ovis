import { useCallback, useState } from "react";
import { paletteOpenQuery } from "./paletteSeed.ts";
import { tally, usageCounters } from "./usageCounters.ts";

export function useCommandPalette() {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const openPalette = useCallback((query?: unknown) => { setPaletteQuery(paletteOpenQuery(query)); setPaletteOpen(true); tally(() => usageCounters.count("palette_open")); }, []);
  return { paletteOpen, paletteQuery, openPalette, setPaletteOpen };
}
