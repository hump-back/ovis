import "../test-herdr.ts";
import { expect, it } from "bun:test";
import { openPc } from "../old-clients/visit.ts";
import { compareReads } from "./compare.ts";
import { newOvis, oldOvis } from "./ovis.ts";

it("lists the same workspaces and agents in the old Ovis and in the new one", async () => {
  const pc = await openPc();
  const ask = (path: string, init?: RequestInit) => fetch(`${pc.origin}${path}`, init);
  try {
    const [list] = await compareReads(oldOvis(ask, pc.origin), newOvis(ask));
    expect(list).toMatchObject({ what: "the list", differs: [], missing: false });
    expect(JSON.stringify(list!.after)).toContain('"agent":"claude"');
  } finally { await pc.stop(); }
}, 60_000);
