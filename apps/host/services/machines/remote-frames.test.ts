import { afterEach, expect, it } from "bun:test";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSourceFile } from "../../../../scripts/ts-api.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { paneWindowName } from "../../../../packages/protocol/notify-policy.ts";
import { CompletionTracker } from "../../panes/completion.ts";
import type { PushService } from "../notify/push-payload.ts";
import { MachineManager } from "./machines.ts";
import { type FieldKind, ROW_FIELDS, remoteFrame, remoteSnapshot } from "./remote-frames.ts";

const protocol = join(import.meta.dir, "../../../../packages/protocol");
/** What a named type of the wire types holds, as remote-frames.ts reads it. */
const NAMED: Record<string, "string" | "object"> = {
  AgentStatus: "string", AgentSessionRefKind: "string", FinishAlert: "string", Record: "object", AgentSessionInfo: "object", PaneScrollInfo: "object",
  WorkspaceWorktreeInfo: "object", HerdrWorkspaceWorktree: "object", CoreStatusTime: "object", PlanSummary: "object", PaneContext: "object",
};

function kindOf(type: ts.TypeNode): FieldKind {
  // An optional field's `| undefined` adds no wire kind: JSON leaves an undefined field out.
  const members = (ts.isUnionTypeNode(type) ? [...type.types] : [type]).filter((member) => member.kind !== ts.SyntaxKind.UndefinedKeyword);
  const nullable = members.some((member) => ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword);
  const kinds = new Set(members.filter((member) => !(ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword)).map((member) => {
    if (member.kind === ts.SyntaxKind.StringKeyword) return "string";
    if (member.kind === ts.SyntaxKind.NumberKeyword) return "number";
    if (member.kind === ts.SyntaxKind.BooleanKeyword || (ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.TrueKeyword)) return "boolean";
    if (ts.isTypeLiteralNode(member)) return "object";
    if (ts.isTypeReferenceNode(member) && ts.isIdentifier(member.typeName) && NAMED[member.typeName.text]) return NAMED[member.typeName.text]!;
    throw new Error(`name the kind of ${member.getText()} in NAMED`);
  }));
  if (kinds.size !== 1) throw new Error(`one kind per field: ${type.getText()}`);
  return `${[...kinds][0]!}${nullable ? "?" : ""}` as FieldKind;
}

/** The fields of `name` (an interface, or a type that adds a literal to one) in `file`, by kind. */
function fieldsOf(file: string, name: string): Record<string, FieldKind> {
  const source = parseSourceFile(file, readFileSync(join(protocol, file), "utf8"));
  const fields: Record<string, FieldKind> = {};
  const take = (members: ts.NodeArray<ts.TypeElement>) => {
    for (const member of members) if (ts.isPropertySignatureDeclaration(member) && member.type && ts.isIdentifier(member.name)) fields[member.name.text] = kindOf(member.type);
  };
  source.forEachChild((node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) take(node.members);
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name && ts.isIntersectionTypeNode(node.type)) {
      for (const part of node.type.types) if (ts.isTypeLiteralNode(part)) take(part.members);
    }
  });
  if (Object.keys(fields).length === 0) throw new Error(`${name} has no fields in ${file}`);
  return fields;
}

it("holds every field the wire types give a snapshot's rows, by kind", () => {
  const sorted = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)));
  expect(sorted(ROW_FIELDS.pane)).toEqual(sorted({ ...fieldsOf("runtime-api.ts", "PaneInfo"), ...fieldsOf("protocol.ts", "HerdrPane") }));
  expect(sorted(ROW_FIELDS.agent)).toEqual(sorted(fieldsOf("runtime-api.ts", "AgentInfo")));
  expect(sorted(ROW_FIELDS.workspace)).toEqual(sorted(fieldsOf("runtime-api.ts", "WorkspaceInfo")));
  expect(sorted(ROW_FIELDS.tab)).toEqual(sorted(fieldsOf("runtime-api.ts", "TabInfo")));
});

const pane = { pane_id: "p1", agent: "codex", agent_status: "working", focused: false, revision: 1, tab_id: "t1", terminal_id: "x", workspace_id: "w" };
const snapshot = (panes: unknown[], more: Record<string, unknown> = {}) => ({ protocol: 22, version: "x", workspaces: [], tabs: [], layouts: [], agents: [], panes, ...more });

it("takes a snapshot whose rows carry their fields' kinds, null only where a field may be null, and fields no type names", () => {
  for (const row of [pane, { pane_id: "p2" }, { ...pane, label: null, agent: null, scroll: null }, { ...pane, label: "Build", tokens: { eta: 3 } }, { ...pane, field_of_a_newer_pc: [1] }]) {
    expect(remoteSnapshot(snapshot([row]))).not.toBeNull();
  }
});

it("refuses a snapshot with any row field of another kind, wherever the row is", () => {
  for (const row of [{ ...pane, label: 7 }, { ...pane, title: {} }, { ...pane, tokens: "off" }, { ...pane, focused: "yes" }, { ...pane, revision: null }, { agent: "codex" }]) {
    expect(remoteSnapshot(snapshot([row]))).toBeNull();
  }
  expect(remoteSnapshot(snapshot([], { agents: [{ pane_id: "p1", name: 3 }] }))).toBeNull();
  expect(remoteSnapshot(snapshot([], { workspaces: [{ workspace_id: "w", label: null }] }))).toBeNull();
  expect(remoteSnapshot(snapshot([], { tabs: [{ tab_id: "t", number: "1" }] }))).toBeNull();
});

it("preserves a remote Codex selection and refuses malformed selections on either row", () => {
  const session = { agent: "codex", kind: "id", source: "ovis:codex", value: "thread" };
  const selected = { ...pane, agent_session: { ...session, selection: "one" } };
  const full = snapshot([selected], { agents: [selected] });
  expect(remoteSnapshot(full)?.panes[0]?.agent_session).toEqual(selected.agent_session);
  expect(remoteSnapshot(full)?.agents[0]?.agent_session).toEqual(selected.agent_session);
  for (const selection of [undefined, null, 1, "", " ", ["one"]]) {
    const row = { ...pane, agent_session: { ...session, selection } };
    expect(remoteSnapshot(snapshot([row]))).toBeNull();
    expect(remoteSnapshot(snapshot([], { agents: [row] }))).toBeNull();
  }
});

const newDir = tempFolders("ovis-remote-frames-");
afterEach(newDir.removeAll);

it("restores a saved PC without a saved snapshot it cannot read, and keeps one it can", async () => {
  const dir = newDir();
  const good = snapshot([pane]) as unknown as SessionSnapshot;
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  writeFileSync(join(dir, "address-pcs.json"), JSON.stringify([
    { id: id(1), name: "kept", kind: "address", address: "https://kept-pc.example", enabled: false, snapshot: good },
    { id: id(2), name: "unreadable", kind: "address", address: "https://other-pc.example", enabled: false, snapshot: snapshot([{ ...pane, label: 7 }]) },
  ]));
  const push = { seed() {}, async onStatus() {}, async onEnded() {}, async onTerminalsLost() {} } as unknown as PushService;
  const manager = new MachineManager(dir, push, new CompletionTracker(null), async () => good);
  try {
    const listed = new Map(manager.list().map((machine) => [machine.id, machine]));
    expect(listed.get(id(1))?.snapshot?.panes.map((row) => row.pane_id)).toEqual(["p1"]);
    expect(listed.get(id(2))).toMatchObject({ name: "unreadable", snapshot: null });
  } finally {
    await manager.stop();
  }
});

it("checks the same status evidence on full remote rows and deltas", () => {
  const event = { type: "pane-status", pane_id: "p1", agent_status: "working" } as const;
  for (const fields of [
    { background_wait: "no" }, { background_tasks: -1 }, { finish_alert: 1 }, { core_status_time: { status_ms: -1, state: "working" } },
  ]) {
    expect(remoteFrame(JSON.stringify({ ...event, ...fields }))).toBeNull();
    expect(remoteSnapshot(snapshot([{ ...pane, ...fields }]))).toBeNull();
  }
  for (const fields of [{}, { context: null, plan: null }, { agent_status: "a-future-word", extra: true }, { finish_alert: "told" as const }]) {
    expect(remoteFrame(JSON.stringify({ ...event, ...fields }))).toEqual({ ...event, ...fields });
  }
});

it("leaves out a plan or context another version wrote in its own way, and keeps the rest of the PC (#6413)", () => {
  const event = { type: "pane-status", pane_id: "p1", agent_status: "working" } as const;
  const good = { plan: { done: 1, total: 4, current: null }, context: { used: 3, window: 90 } };
  for (const plan of [{ done: {}, total: 4, current: null }, { done: 1, total: 4, current: {} }, { total: 4 }, [], "1/4"]) {
    expect(remoteSnapshot(snapshot([{ ...pane, ...good, plan }]))?.panes).toEqual([{ ...pane, context: good.context }] as never);
    expect(remoteFrame(JSON.stringify({ ...event, ...good, plan }))).toEqual({ ...event, ...good, plan: null } as never);
  }
  for (const context of [{ used: [], window: 90 }, { used: 1, window: "90" }, 7]) {
    expect(remoteSnapshot(snapshot([{ ...pane, ...good, context }]))?.panes).toEqual([{ ...pane, plan: good.plan }] as never);
    expect(remoteFrame(JSON.stringify({ ...event, ...good, context }))).toEqual({ ...event, ...good, context: null } as never);
  }
  const whole = snapshot([{ ...pane, ...good }], { tabs: [{ tab_id: "t1", label: "2", number: 2 }] });
  expect(remoteSnapshot(whole)).toBe(whole as never);
});

it("reads a tab without a label as one nobody named (#6413)", () => {
  const read = remoteSnapshot(snapshot([pane], { tabs: [{ tab_id: "t1", workspace_id: "w", number: 1 }, { tab_id: "t2", workspace_id: "w", number: 2, label: "logs" }] }));
  expect(read?.tabs.map((tab) => tab.label)).toEqual(["", "logs"]);
  expect(paneWindowName(read!.panes[0]!, read!.tabs)).toBeNull();
  expect(remoteSnapshot(snapshot([pane], { tabs: [{ tab_id: "t1", label: null }] }))).toBeNull();
});
