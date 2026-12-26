import { herdrRpc, paneSplit, workspaceCreate } from "../../apps/host/herdr/client.ts";
import type { World } from "./world.ts";

/** What a request may need to exist, and by which name; the last three are how a client says whom it means a message for. */
export type Need = "pane" | "tab" | "workspace" | "left" | "right" | "split_tab" | "prompt" | "revision" | "panel" | "code" | "device" | "output"
  | "machine" | "lifetime" | "terminal" | "selection";

/**
 * Makes what one request needs, each thing once: `left` and `right` are the two halves of one new tab. `prompt` is the
 * question on the screen, or a new one, and `machine` a second PC that this one reaches by its address.
 */
export function maker(world: World, host: string, another: () => { address: string; code: string }): { need: (name: Need) => Promise<string>; anew: () => void; made: () => Record<string, string> } {
  const made = new Map<string, string>();
  const read = async <T>(path: string, init?: RequestInit): Promise<T> => await (await fetch(`${host}${path}`, init)).json() as T;
  const post = async <T>(path: string, body: object): Promise<T> => await read<T>(path, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" }, body: JSON.stringify(body) });
  type Pane = { pane_id: string; terminal_id: string; agent_session: { selection: string } };
  const roster = async () => (await read<{ machines: { snapshot: { herdr_lifetime: string; panes: Pane[] } }[] }>("/api/machines")).machines[0]!.snapshot;
  const pane = async (): Promise<Pane> => (await roster()).panes.find(({ pane_id }) => pane_id === world.names.claude)!;
  const claude = encodeURIComponent(world.names.claude);
  const tab = (): Promise<{ tab: { tab_id: string }; root_pane: { pane_id: string } }> => herdrRpc("tab.create", { workspace_id: world.names.api, cwd: world.home });
  const split = async (): Promise<string> => {
    const { tab: { tab_id }, root_pane: { pane_id } } = await tab();
    const { pane_id: right } = await paneSplit(pane_id, "right", false);
    made.set("left", pane_id).set("right", right).set("split_tab", tab_id);
    return "";
  };
  const make: Record<Need, () => Promise<string>> = {
    pane: async () => (await tab()).root_pane.pane_id,
    tab: async () => (await tab()).tab.tab_id,
    workspace: async () => (await workspaceCreate({ cwd: world.home, label: "ovis-test-spare" })).workspace.workspace_id,
    left: split, right: split, split_tab: split,
    async prompt() {
      const shown = async (): Promise<string | undefined> => (await read<{ prompt?: { id: string } | null }>(`/api/pane/prompt?pane_id=${claude}`)).prompt?.id;
      const now = await shown();
      if (now) return now;
      await world.ask();
      for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(100)) {
        const id = await shown();
        if (id) return id;
      }
      throw new Error("The question never came");
    },
    async machine() {
      const { machine: { id } } = await post<{ machine: { id: string } }>("/api/machines/address", { ...another(), name: "Sam's laptop" });
      for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(100)) {
        if ((await read<{ machines: { id: string; snapshot: unknown }[] }>("/api/machines")).machines.some((machine) => machine.id === id && machine.snapshot)) return id;
      }
      throw new Error("The other PC never showed its terminals");
    },
    lifetime: async () => (await roster()).herdr_lifetime,
    terminal: async () => (await pane()).terminal_id,
    selection: async () => (await pane()).agent_session.selection,
    revision: async () => (await read<{ revision: string }>(`/api/fs/text?${new URLSearchParams({ path: `${world.names.repo}/README.md`, pane_id: world.names.claude })}`)).revision,
    panel: async () => (await post<{ panel: { id: string } }>("/api/browser-panels", { pane_id: world.names.claude, url: "https://wool.example.com/" })).panel.id,
    // where the whole of a long tool output is, of which the conversation has the beginning
    output: async () => /"output_ref":"([^"]+)"/.exec(JSON.stringify(await read(`/api/pane/conversation?pane_id=${claude}&prompts=10`)))![1]!,
    code: async () => (await post<{ code: string }>("/api/devices/pair/start", {})).code,
    async device() {
      const body = JSON.stringify({ code: await make.code(), label: "Sam's tablet" });
      const paired = await fetch(`${host}/api/devices/pair`, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body });
      // a first device counts once it comes back with its cookie
      const cookie = paired.headers.getSetCookie().map((held) => held.split(";")[0]).join("; ");
      return (await read<{ devices: { id: string }[] }>("/api/devices", { headers: { cookie } })).devices[0]!.id;
    },
  };
  return {
    made: () => Object.fromEntries(made),
    anew: () => { for (const name of ["pane", "tab", "workspace", "left", "right", "split_tab", "revision"]) made.delete(name); },
    async need(name) {
      if (!made.has(name) || name === "prompt") {
        const value = await make[name]();
        if (make[name] !== split) made.set(name, value);
      }
      return made.get(name)!;
    },
  };
}
