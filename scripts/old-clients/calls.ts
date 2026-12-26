import type { Need } from "./needs.ts";
import type { World } from "./world.ts";

/** What a request is made from: the world, something new for each request that changes it (needs.ts), and a browser that can be pushed to. */
export interface Making extends World { need: (name: Need) => Promise<string>; subscription: PushSubscriptionJSON }
export type Args = (making: Making) => unknown[] | Promise<unknown[]>;

const none: Args = () => [];
const claude: Args = ({ names }) => [names.claude];
const pc = { server_id: "made-up", server_public_key: "made-up", relay: "wss://relay.example.com", name: "Sam's PC" };
const nowhere = "00000000-0000-4000-8000-000000000000";
const diff = (scope: string) => ({ names }: World) => ({ paneId: names.claude, directory: null, scope, base: null, head: null, comparison: null });

/**
 * What each request function of the shipped clients is called with, by its name, in this order: what only reads first,
 * and what ends the visit last. One table does for all versions, as a function that stayed kept its name. A string says
 * why a function is not called. The recorder fails on a function that is missing here.
 */
export const CALLS: Record<string, Args | string> = {
  // ── The PC ──
  fetchHealth: none, fetchBridgeHealth: none, fetchRemoteAccess: none, fetchSystem: () => ["local"], fetchPreferences: none,
  fetchTelemetry: "the page asks it as it opens; later the answer has what that browser counted",
  fetchSession: none, fetchMachines: none, fetchUpdateStatus: none, fetchUpdateNotes: none, fetchInstalledNotes: none, fetchHerdrUpdate: none,
  fetchMovePlan: () => [AbortSignal.timeout(5_000)], fetchMoveSuggestion: none, answerMoveSuggestion: none,
  fetchPortal: none, fetchVoiceStatus: none, fetchAlertWebhook: none, fetchRelay: none, fetchRelayUsage: () => ["local"], fetchListReason: none,
  fetchDevices: none, fetchTailnetNodes: none, fetchPushKey: none, cliProxyRequest: () => [""],

  // ── Usage ──
  fetchUsage: none, fetchSharedUsage: () => ["local"], fetchStatusline: none, fetchUsageLoginProviders: () => [AbortSignal.timeout(5_000)],
  fetchUsageLoginAccounts: () => ["claude", AbortSignal.timeout(5_000)], fetchUsageLoginPrompt: () => [nowhere, AbortSignal.timeout(5_000)],
  sendUsageLoginCode: () => [{ login: nowhere, code: "123456" }], cancelUsageLogin: () => [nowhere],
  removeUsageAccount: () => ["claude:made-up"], restoreUsageAccount: () => ["claude:made-up"], setStatusline: () => [false],

  // ── Workspaces and tabs ──
  readWorktreeInventory: ({ names }) => [[names.shop, names.api]], listWorktrees: ({ names }) => [names.shop],
  fetchSessionHistory: ({ names }) => [names.shop, "claude"], sessionHistoryOffered: none, fetchCodexHistoryView: ({ names }) => [names.claude, nowhere],
  fetchStoppedSessions: none, restoreStoppedSessions: () => [{ restart: nowhere, action: "dismiss", pane_ids: ["w9:p9"] }],
  resumeSession: ({ names }) => [{ workspace_id: names.shop, pane_id: names.claude, agent: "claude", session_id: nowhere, store_key: "made-up" }],
  createWorkspace: ({ home }) => [{ cwd: `${home}/api`, label: "ovis-test-new" }], renameWorkspace: async ({ need }) => [await need("workspace"), "ovis-test-renamed"],
  moveWorkspace: async ({ need }) => [await need("workspace"), 0],
  createTab: ({ names, home }) => [{ workspace_id: names.api, cwd: `${home}/api` }], renameTab: async ({ need }) => [await need("tab"), "Notes"],
  moveTab: async ({ need }) => [await need("tab"), 0], moveTabToWorkspace: async ({ need }) => [await need("tab"), await need("workspace")],
  closeTab: async ({ need }) => [await need("tab")], closeWorkspace: async ({ need }) => [await need("workspace")],
  createWorktree: ({ names, home }) => [{ workspace_id: names.shop, branch: "refunds", base: "main", path: `${home}/refunds` }],
  openWorktree: ({ names }) => [{ workspace_id: names.shop, branch: "refunds" }],
  removeWorktree: ({ names }) => [{ workspace_id: names.api }],

  // ── A terminal and its agent ──
  fetchPaneConversation: claude, searchPaneConversation: ({ names }) => [names.claude, "payments"], readTranscript: ({ names }) => [names.claude, 200, "recent_unwrapped", "local", AbortSignal.timeout(5_000)],
  fetchPaneTranscript: ({ names }) => [names.claude, 200],
  fetchPanePromptState: claude, fetchPanePrompt: claude, fetchPaneCommands: claude, fetchPaneModel: claude, fetchAgentModels: () => ["claude"], fetchPaneOmoActivity: claude,
  fetchPaneBackgroundAgent: ({ names }) => [names.claude, "made-up"], fetchPaneArtifacts: claude, fetchPaneBtw: claude, fetchPanePlan: claude,
  fetchPaneFiles: ({ names }) => [names.claude, "pay"], fetchPaneDocuments: claude, fetchPaneScroll: claude,
  fetchPaneSelection: ({ names }) => [names.claude, { row: 0, col: 0 }, { row: 0, col: 5 }],
  findPane: ({ names }) => [{ pane_id: names.claude, query: "shortcuts", direction: "backward" }], scrollPane: ({ names }) => [names.claude, 0],
  fetchAgentKinds: none, fetchAgentCatalog: none, fetchIntegrations: none, fetchAgentSkills: none, fetchAgentCommands: ({ names }) => ["claude", names.repo],
  fetchPluginActions: none, fetchPluginActionStatus: () => ["made-up", "1"], runPluginAction: () => [{ plugin_id: "made-up", action_id: "none" }],
  uploadAttachment: ({ names }) => [names.claude, "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "image/png", "local", "dot.png"],
  uploadPaneImage: ({ names }) => [names.claude, new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")], { type: "image/png" })],
  answerPanePrompt: async ({ names, need }) => [{ pane_id: names.claude, prompt_id: await need("prompt"), option_index: 2 }],
  shareSeen: ({ names }) => [{ pc: "local", epoch: "made-up", pane: names.claude, id: 1 }, undefined, "local"],
  changePaneModel: ({ names }) => [{ pane_id: names.shell, model: "opus" }],
  askSideQuestion: ({ names }) => [names.shell, "What does this do?"], closeSideQuestion: () => [nowhere],
  focusPane: async ({ need }) => [await need("pane")], renamePane: async ({ need }) => [await need("pane"), "Logs"], renameAgent: ({ names }) => [names.claude, "pay"],
  splitPane: async ({ need }) => [await need("pane"), "right"], zoomPane: async ({ need }) => [await need("left")], resizePane: async ({ need }) => [await need("left"), "right"],
  swapPane: async ({ need }) => [await need("left"), "right"], swapPaneWith: async ({ need }) => [await need("left"), await need("right")],
  movePaneBeside: async ({ need }) => [await need("left"), await need("right"), "down"], setSplitRatio: async ({ need }) => [await need("split_tab"), [], 0.4],
  clearPane: async ({ need }) => [await need("pane")], closePane: async ({ need }) => [await need("pane")],

  // ── Files and changes ──
  fetchDirectories: ({ names }) => [names.repo, true, "local", true], createDirectory: ({ home }) => [`${home}/api`, "notes"],
  fetchFileInfo: ({ names }) => ["README.md", names.claude], fetchProjectFavicon: ({ names }) => [names.repo],
  fetchEditableText: ({ names }) => [`${names.repo}/README.md`, names.claude],
  saveEditableText: async ({ names, need }) => [{ pane_id: names.claude, path: `${names.repo}/README.md`, revision: await need("revision"), text: "# Shop\n\nSells sheep and wool.\n" }],
  fetchRepoDiffRefs: ({ names }) => [{ paneId: names.claude, directory: null }], fetchRepoDiffFiles: (world) => [diff("workspace")(world)],
  fetchRepoDiffFile: (world) => [diff("workspace")(world), "src/pay.ts", null],
  fetchPullRequest: ({ names }) => [{ paneId: names.claude, directory: null }], fetchPullRequestLog: ({ names }) => [{ paneId: names.claude, directory: null }, "1", "github.com"],
  mergePullRequest: ({ names }) => [{ paneId: names.claude, directory: null }, { number: 1, head_oid: "0".repeat(40), base_ref: "main", method: "squash" }],
  fetchPullRequestsOverview: none, fetchGitHubStatus: none, resolveGitTarget: () => ["https://git.invalid/sam/shop"],
  cloneRepository: ({ home }) => [{ clone_url: "https://git.invalid/sam/shop.git", target_dir: `${home}/api/clone` }],

  // ── Pages beside a terminal ──
  "browser.open": ({ names }) => [{ pane_id: names.claude, url: "https://shop.example.com/" }], "browser.list": none, "browser.get": async ({ need }) => [await need("panel")],
  "browser.display": async ({ need }) => [await need("panel")], "browser.controlState": async ({ need }) => [await need("panel")],
  "browser.startControl": async ({ names, need }) => [await need("panel"), names.claude], "browser.act": async ({ need }) => [await need("panel"), "made-up", { kind: "read" }],
  "browser.input": async ({ need }) => [await need("panel"), { kind: "text", text: "wool" }], "browser.handBack": async ({ need }) => [await need("panel")],
  "browser.handOver": async ({ need }) => [await need("panel"), "made-up", "Sign in, please"],
  "browser.endControl": async ({ need }) => [await need("panel"), "made-up"], "browser.close": async ({ need }) => [await need("panel")],
  readPage: "asks nothing itself",

  // ── Settings that change something ──
  savePreferences: () => [{ settings: { theme: "dark" } }], changeTelemetry: () => [{ enabled: false }],
  requestUpdate: () => [{ command: "check" }],
  registerPushSubscription: ({ subscription }) => [subscription, { input: true, done: "all" }], fetchPushSubscriptionStatus: ({ subscription }) => [subscription],
  sendTestPush: ({ subscription }) => [subscription.endpoint], unregisterPushSubscription: ({ subscription }) => [subscription.endpoint],
  requestPortal: () => ["stop"], issuePortalInvite: () => ["Sam", 7], saveVoiceConfig: () => [{ base_url: null }],
  saveAlertWebhook: () => [{ preset: "slack", url: "https://hooks.example.com/made-up" }], testAlertWebhook: none, removeAlertWebhook: none,
  requestRelay: () => ["stop"], requestRelayDirect: () => [false], requestRelayOffer: none,
  requestRelayCode: none, cancelRelayCode: () => ["000000"], requestRelayLink: none, closeRelayLink: () => ["made-up"],
  blockTailnetNodes: () => [["made-up"]], answerTailnetNode: () => ["made-up", "decline"],
  addAddressPc: () => ["http://127.0.0.1:9", "123456"], findSshCandidates: none, askMachineRetry: () => ["ssh-made-up"], verifySourceBoot: () => ["ssh-made-up", AbortSignal.timeout(5_000)],
  startMachineSetup: () => [{ destination: "sam@pc.invalid" }], fetchMachineSetup: () => [nowhere], answerMachineSetup: () => [nowhere, { action: "cancel" }],
  startPcInstall: () => [{ machine_id: "ssh-made-up" }], fetchPcInstall: () => [nowhere],
  startMove: () => ["made-up"], stopMovePane: ({ names }) => [names.shell, null], prepareStopAll: none, confirmStopAll: () => ["made-up"], prepareEndPrevious: none, confirmEndPrevious: () => ["made-up"],
  reopenMoveAgents: () => [{ restart: nowhere, pane_ids: [] }], cancelMove: none, switchRuntime: () => ["herdr"],

  // ── Devices, and the end ──
  startPairing: none, endPairing: () => ["000000"], pairDevice: async ({ need }) => [await need("code"), "Sam's phone"],
  renameDevice: async ({ need }) => [await need("device"), "Sam's tablet"], revokeDevice: async ({ need }) => [await need("device")],
  markJoinSeen: () => ["made-up"], revokeAllDevices: none, authenticate: () => ["made-up"], signOut: none,

  // ── Only 0.5.17 has these ──
  fetchOwnJoins: none, decideOwnJoin: () => [nowhere, "decline"], decideRelayPairing: () => [nowhere, "decline"], openConfirmPage: none, declinePendingKey: () => ["made-up"],
  securityNoticeSeen: () => ["ssh-made-up", "direct"], findTailnetPcs: none,
  openAccountPc: () => [{ server_id: "made-up", server_public_key: "made-up", relay: "wss://relay.example.com" }, "made-up", AbortSignal.timeout(5_000)],
  closeAccountPc: () => ["made-up", AbortSignal.timeout(5_000)], answerAccountPcSign: () => [nowhere, "made-up", AbortSignal.timeout(5_000)],
  checkAccountPcs: () => [[pc]], startAccountPc: () => [pc], pairAccountPc: () => ["made-up", () => undefined, AbortSignal.timeout(5_000)],
  accountPcSigns: "a stream that only the page of an account's PC holds open",

  // ── Not requests, or made by the others here ──
  assertAttachable: "asks nothing", conversationAnswerBytes: "asks nothing", routeMissing: "asks nothing",
  peekPaneConversation: "asks nothing", pinPaneConversation: "asks nothing", unpinPaneConversation: "asks nothing",
  machineRequest: "every machine request goes through it", fileUrl: "makes an address: OTHERS", projectFaviconUrl: "makes an address: fetchProjectFavicon",
  signOutOfPortal: "answered by Portal's gateway, never by this host", followUsageLogin: "starts an agent's own sign-in", startUsageLogin: "starts an agent's own sign-in",
  startAgentInstall: "installs a program", changeAgentSkills: "writes into the agents' own folders", requestHerdrUpdate: "updates herdr",
  installHerdrCore: "installs a program", startGitHubSignIn: "starts a sign-in to GitHub", openTailscaleApp: "opens an app", serveOnTailscale: "changes this PC's Tailscale",
};
