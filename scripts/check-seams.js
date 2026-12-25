import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { registeredNames, RESERVED_COMMANDS } from "../src/commands.js"

// HU-SEAM-01 (harness upgrade U5): the DeepSeek Harness seams Kriya's
// plugins and rows depend on, checked in the installed DSH. A DSH bump that
// renames or drops one fails here with the seam's name and who depends on
// it, before any behaviour test has to be read. Behaviour itself is proven
// by tests/upgrade-run.test.js and tests/drills-run.test.js on the same pin.
// The bump checklist: docs/kriya-harness/harness_upgradation/DSH_UPGRADE.md
// in the Kriya repository.

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..")
const DSH = join(ROOT, "node_modules", "@deepseek-ai")

export const SEAMS = [
  {
    seam: "agent/pre-step waterfall can reject a step",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/pre-step'\(/, /kind: 'reject'/],
    users: "plugins/budget (turn budget, U2)",
  },
  {
    seam: "a local file's version ends in its ctime, and the intent waterfalls can be wrapped",
    file: "dsh-fs-local/lib/index.js",
    must: [/FsVersion\(`\$\{info\.dev\}:\$\{info\.ino\}:\$\{info\.size\}:\$\{info\.mtimeNs\}:\$\{info\.ctimeNs\}`\)/],
    users: "plugins/fs-freshness (edits after a metadata-only change)",
  },
  {
    seam: "agent/turn-stopping and Agent.steer",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/turn-stopping'\(/, /steer\(message: UserMessage\): void/],
    users: "plugins/loop recheckHook (U8)",
  },
  {
    seam: "agent/inbox/inserted carries the agent and the message",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/inbox\/inserted'\(this: Scoped<Agent>, payload: \{\s*agent: Agent;\s*message: UserMessage;/],
    users: "plugins/anchor (U7)",
  },
  {
    seam: "tools/pre-execute and tools/post-execute waterfalls",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/'tools\/pre-execute'\(/, /'tools\/post-execute'\(this: Scoped<ToolRuntime>, exec: ToolExecution, result:/],
    users: "plugins/approvals, plugins/loop checkpoints, plugins/budget repeats",
  },
  {
    seam: "createUserMessage exported by dsh-llm",
    file: "dsh-llm/lib/types/message.d.ts",
    must: [/export declare function createUserMessage/],
    users: "plugins/budget, plugins/loop",
  },
  {
    seam: "system-prompt sections: text provider with the assembly's scope",
    file: "dsh-system-prompt/lib/types/index.d.ts",
    must: [/readonly text: string \| \(\(context: AssembleContext\) => string\)/, /scope\?: ScopeKey/],
    users: "plugins/anchor (U7)",
  },
  {
    seam: "context overflow recognised from `context_length_exceeded`",
    file: "dsh-llm/lib/index.js",
    must: [/STRUCTURED_CONTEXT_OVERFLOW = new RegExp/],
    check: (text) => {
      // The pattern itself, applied to what the gateway sends (U1)
      const source = /STRUCTURED_CONTEXT_OVERFLOW = new RegExp\((String\.raw`[^`]*`) \+ (String\.raw`[^`]*`), "i"\)/.exec(text)
      if (!source) return "the overflow pattern's shape changed"
      const re = new RegExp(new Function(`return ${source[1]} + ${source[2]}`)(), "i")
      return re.test('400 "context_length_exceeded"') ? null : "no longer matches 400 \"context_length_exceeded\""
    },
    users: "lib/harness/gateway.ts in Kriya (U1)",
  },
  {
    seam: "compaction-basic per-model headroomTokens",
    file: "dsh-compaction-basic/lib/index.js",
    must: [/modelPolicies/, /headroomTokens/],
    users: "bundle compaction-basic row (U3)",
  },
  {
    seam: "pi-ai route defaults (262,144 window, the base of WORKING_WINDOW)",
    file: "dsh-llm-pi-ai/lib/index.js",
    must: [/defaultContextWindow: source\.defaultContextWindow \?\? 262144/],
    users: "src/launch.js WORKING_WINDOW (U3)",
  },
  {
    seam: "the agent loop still has no turn budget of its own",
    file: "dsh-agent-loop/README.md",
    must: [/No built-in turn budget/],
    users: "plugins/budget: if DSH adds one, compare and drop ours (KU-ADR-04)",
  },
  {
    seam: "a child agent can be told from its owner and its tools masked before its first step",
    file: "dsh-agent/lib/index.js",
    must: [/isOwnedBy\(id, owner\)/],
    users: "plugins/loop (--jit-tools)",
  },
  {
    seam: "sidebar.panellist: a list slot of global panel rows, each opening its main panel",
    file: "dsh-client-ui-sidebar/lib/types/client/contract/slots.d.ts",
    must: [/'sidebar\.panellist': \{\s*kind: 'list';/],
    users: "plugins/edit (Editing Studio row, ED6), plugins/projects",
  },
  {
    seam: "connection.fetch.register: an exact route inside Connection's fence, owner peers only",
    file: "dsh-client-connection/lib/types/rpc.d.ts",
    must: [/register\(route: ConnectionFetchRoute\): \(\) => Promise<void>;/, /readonly fetch: \(request: Request\) => Promise<Response>;/, /a 403 response for an exact route and a non-owner Peer/],
    users: "plugins/edit (POST /api/kriya.edit.launch, ED6), plugins/projects and the other page routes",
  },
  {
    seam: "tools.restrict masks tools on one agent's context",
    file: "dsh-tools/lib/index.js",
    must: [/restrict\(filter\)/],
    users: "plugins/loop (--jit-tools)",
  },
  {
    seam: "createMcpToolDefinition exported by dsh-mcp-client",
    file: "dsh-mcp-client/lib/types/index.d.ts",
    must: [/export \{ createMcpToolDefinition \} from/],
    users: "plugins/mcp (Harness 2.0 W16, MCP P3a)",
  },
  {
    seam: "tools.guard: a synchronous guard's reason denies a call",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/export type ToolGuard = \(execution: Readonly<ToolExecution>\) => string \| undefined;/],
    users: "plugins/deploy (Harness 2.0 W17, WD-22 refusals)",
  },
  {
    seam: "the macOS chooser's panel script line and its run hook",
    file: "dsh-host-directory-picker-native/lib/index.js",
    must: [/panel\.message = argv\[0\];/, /const run = internals\.run \?\? runNativeCommand;/],
    users: "plugins/directory-picker (opens in ~/Developer)",
  },
  {
    seam: "the adaptive chooser exports its decision and package names",
    file: "dsh-host-directory-picker-auto/lib/index.js",
    must: [/export \{ BACKEND_PACKAGES, SURFACE_PACKAGES, apply, canExecute, hasLinuxChooserBinary, inject, name, resolveDirectoryPickerBackend \}/],
    users: "plugins/directory-picker",
  },
  // Kriya Harness 3.0 (Kriya-Tavi docs/kriya-harness/upgrade_3.0/FORENSIC_AUDIT.md §1.3): each proven
  // on this pin by its HX0 spike (tests/hx-spike-*.test.js), listed with the 3.0 phase that builds on it
  {
    seam: "subagents.startActivation with caller delivery",
    file: "dsh-subagent/lib/types/index.d.ts",
    must: [/startActivation\(spec: SubagentActivationSpec\): Promise<SubagentActivation>;/],
    users: "plugins/loop (advisor, scout, builders); 3.0 side questions (HX6), named subagents (HX7), Best-of-N (HX8); HXS-1",
  },
  {
    seam: "an activation's delivery is 'parent' or 'caller'",
    file: "dsh-subagent/lib/types/activation.d.ts",
    must: [/readonly delivery: 'parent' \| 'caller';/],
    users: "3.0 side questions (HX6): caller delivery keeps the answer out of the parent's history; HXS-1",
  },
  {
    seam: "the fork and spawn in-process providers register as 'fork' and 'spawn'",
    file: "dsh-subagent-fork-in-process/lib/index.js",
    must: [/providerName: z\.string\(\)\.default\("fork"\)/, /ctx\.subagents\.registerProvider\(new ForkInProcessProvider\(config\.providerName\)\)/],
    users: "3.0 side questions (HX6); HXS-1",
  },
  {
    seam: "the spawn in-process provider registers as 'spawn'",
    file: "dsh-subagent-spawn-in-process/lib/index.js",
    must: [/providerName: z\.string\(\)\.default\("spawn"\)/],
    users: "plugins/loop builders; 3.0 named subagents (HX7), Best-of-N (HX8); HXS-5",
  },
  {
    seam: "a fork child's seed ends at the parent's last completed turn",
    file: "dsh-subagent-fork-in-process/README.md",
    must: [/The seed ends at the parent's last completed turn/],
    users: "3.0 side questions (HX6): the live digest carries the in-flight turn; HXS-1",
  },
  {
    seam: "Agent.followup, Agent.steer and Agent.inject",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/followup\(message: UserMessage\): void;/, /steer\(message: UserMessage\): void;/, /inject\(message: UserMessage\): void;/],
    users: "plugins/work (followup); 3.0 steering (HX16), Side panel send to main (HX6); HXS-2",
  },
  {
    seam: "agent/created, agent/status and agent/request events (agent/pre-step: the first seam)",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/created'\(this: Scoped<Agent>, payload: \{/, /'agent\/status'\(this: Scoped<Agent>, payload: \{/, /'agent\/request'\(this: Scoped<Agent>, payload: \{/],
    users: "plugins/loop, plugins/budget; 3.0 run record (HX2), mode application (HX3), Mission Control (HX9); HXS-5",
  },
  {
    seam: "agent/request-error is a waterfall with the agent, step and failure; undefined leaves the failure terminal",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/`undefined` leaves the failure terminal/, /'agent\/request-error'\(this: Scoped<Agent>, payload: \{\s*agent: Agent;\s*turn: number;\s*step: number;\s*provider: string;\s*failure: LlmFailure;/],
    users: "plugins/loop (4.0 R4-01: a rate-limited worker gives up after the relay's own round)",
  },
  {
    seam: "agent/request returns an LlmCallConfig (provider, model, controls; no headers)",
    file: "dsh-llm/lib/types/call-config.d.ts",
    must: [/export interface LlmCallConfig extends LlmCallControls \{\s*provider: string;\s*model: string;\s*\}/],
    users: "3.0 governor identity (HX9): a role travels as a per-role model entry, not a header; HXS-5",
  },
  {
    seam: "session/event feed",
    file: "dsh-session/lib/types/index.d.ts",
    must: [/'session\/event'\(this: Scoped<Session>, session: Session, event: SessionEvent\): void;/],
    users: "plugins/mirror, plugins/remote; 3.0 run record (HX2)",
  },
  {
    seam: "system-prompt/assemble and llm/stream waterfalls",
    file: "dsh-system-prompt/lib/types/index.d.ts",
    must: [/'system-prompt\/assemble'\(this: Scoped<SystemPrompt>, assembly: PromptAssembly/],
    users: "plugins/context; 3.0 cache meter and forecast (HX11)",
  },
  {
    seam: "llm/stream waterfall",
    file: "dsh-llm/lib/types/index.d.ts",
    must: [/'llm\/stream'\(this: LlmRuntime, options: GenerateOptions, next: \(\) => AsyncIterable<StreamChunk>\): AsyncIterable<StreamChunk>;/],
    users: "plugins/context (src/context-meter.js); 3.0 run record costs (HX2), cache meter (HX11)",
  },
  {
    seam: "agent presets: a registry default, and a stored preset id needs its definition",
    file: "dsh-agent-preset-registry/README.md",
    must: [/\| `default` \| required \| Preset ID used when none is requested \|/, /recovery after restart uses the current definition of that ID and rejects a missing definition/],
    users: "3.0 Kriya presets (HX4): DSH's preset rows stay defined; HXS-3",
  },
  {
    seam: "tool presentation 'native' or 'ptc' per preset, and the deployment mode on the tools row",
    file: "dsh-agent-tool-presentation/lib/index.js",
    must: [/mode: z\.union\(\["native", "ptc"\]\)\.required\(\)/],
    users: "3.0 Kriya Turbo (HX4); HXS-4",
  },
  {
    seam: "the headless deployment's tool mode comes from DSH_TOOLS_MODE",
    file: "dsh-headless/cordis.patch.yml",
    must: [/DSH_TOOLS_MODE/],
    users: "3.0 Turbo qualification runs (HX4); HXS-4",
  },
  {
    seam: "a session's sandbox root is its own immutable cwd",
    file: "dsh-sandbox-policy/README.md",
    must: [/Normal agent calls use the session's immutable cwd/],
    users: "3.0 Mission Control (HX9), HXF-04",
  },
  {
    seam: "background jobs owned by the agent session",
    file: "dsh-jobs/README.md",
    must: [/Ownership is scoped to the agent session/],
    users: "3.0 background jobs in Kriya Standard (HX4, HX10)",
  },
  {
    seam: "dsh-schedule delivers reminders into their original Session",
    file: "dsh-schedule/README.md",
    must: [/reminders as follow-up messages in their original Session/],
    users: "3.0 automations use Kriya's own timer instead (HX10, HXR-11)",
  },
  {
    seam: "session search: the experimental group and its workspace rule",
    file: "dsh-experimental-session-search/cordis.patch.yml",
    must: [/id: optional-session-search/, /name: '@deepseek-ai\/dsh-tool-session-query'/],
    users: "3.0 session recall (HX13, HXD-24); HXS-7",
  },
  {
    seam: "session-query tools authorize only an exactly matching cwd",
    file: "dsh-tool-session-query/README.md",
    must: [/authorize cross-session access only when the target session's `cwd` exactly matches the caller's/],
    users: "3.0 session recall (HX13); HXS-7",
  },
  {
    seam: "command names and one registration per name in a layer",
    file: "dsh-commands/lib/index.js",
    must: [/const COMMAND_NAME = \/\^\[a-z\]\[a-z0-9_-\]\*\$\/u;/, /is already registered \(for a per-agent variant/, /list\(agent\) \{/],
    users: "plugins/work; 3.0 custom commands (HX5, MODES §8), /btw (HX6); HXS-10",
  },
  {
    seam: "agent-instructions loads AGENTS.md and CLAUDE.md by default",
    file: "dsh-agent-instructions/README.md",
    must: [/\| `instructionFileCandidates` \| `\['AGENTS\.md', 'CLAUDE\.md'\]` \|/],
    users: "3.0 Claude Code compatibility (HX14): no Kriya change needed for CLAUDE.md; HXS-9",
  },
  {
    seam: "the composer's Busy-Enter setting offers queue and steer",
    file: "dsh-client-ui-conversation/lib/types/submission-settings.d.ts",
    must: [/BUSY_ENTER_BEHAVIORS: readonly \["queue", "steer"\];/],
    users: "3.0 steering (HX16): DSH's composer already steers; Kriya only labels it; HXS-2",
  },
  // Harness 3.0 HX16 (the --steer interface)
  {
    seam: "session fork at a seq (Rewind: Conversation only / Both)",
    file: "dsh-api-session-controller/lib/types/client/contract/sessions.d.ts",
    must: [/fork\(opts: \{\s*sessionId: SessionId;\s*atSeq\?: number;/],
    users: "plugins/changes Rewind (HX16)",
  },
  {
    seam: "session prompt delivery mode queue or steer",
    file: "dsh-api-session-controller/lib/types/client/contract/session.d.ts",
    must: [/readonly mode: 'queue' \| 'steer';/],
    users: "plugins/ux (plan comments while running, HXS-2), plugins/changes diff comments",
  },
  {
    seam: "session follow by address with maxMessages and turnWindow",
    file: "dsh-api-session-controller/lib/types/types.d.ts",
    must: [/interface SessionFollowRequest extends Pick<SessionPageRequest, 'maxMessages' \| 'turnWindow'> \{\s*readonly address: SessionAddress;/],
    users: "plugins/changes Rewind timeline (HX16)",
  },
  // Live step checklist and collapsible activity bar (activity-ui)
  {
    seam: "conversation.input.dock list slot above the composer",
    file: "dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts",
    must: [/'conversation\.input\.dock': \{\s*kind: 'list';\s*scope: 'session';\s*owner: InputZone;/],
    users: "plugins/activity-ui (live step checklist and activity bar)",
  },
  {
    seam: "agent/assistant-stream event carrying frame",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/assistant-stream'\(this: Scoped<Agent>, payload: \{\s*agent: Agent;\s*frame: AssistantStreamFrame;/],
    users: "plugins/activity-ui (thinking state), plugins/ux (plan and findings capture)",
  },
  {
    seam: "tools/result event for final tool outcome",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/'tools\/result'\(this: Scoped<ToolRuntime>, exec: Readonly</],
    users: "plugins/activity-ui, plugins/features, plugins/agents",
  },
  {
    seam: "session/disposed event for bounded state cleanup",
    file: "dsh-session/lib/types/index.d.ts",
    must: [/'session\/disposed'\(this: Scoped<Session>, session: Session\): void;/],
    users: "plugins/activity-ui (per-session state cleanup)",
  },
  {
    seam: "conversation content root attribute for pane-scoped quiet mode",
    file: "dsh-client-ui-conversation/lib/client.js",
    must: [/"data-conversation-content":/],
    users: "plugins/activity-ui (Option 1A active-turn quiet mode scoping)",
  },
  {
    seam: "chat flow semantic row and running attributes",
    file: "dsh-client-ui-chat/lib/client.js",
    must: [/"data-chat-running":/, /"data-chat-turn":/, /"data-chat-flow-kind":/, /"data-chat-group-part":/],
    users: "plugins/activity-ui (Option 1A active-turn deduplication, zero hashed classes)",
  },
  {
    seam: "step-process and closed turn-process attributes",
    file: "dsh-client-ui-chat/lib/client.js",
    must: [/"data-step-process":/, /"data-step-process-content":/, /"data-turn-process":/],
    users: "plugins/activity-ui (Option 1A guards completed turns and interactive rows)",
  },
  {
    seam: "ask_user_question tool semantic attribute",
    file: "dsh-client-ui-tool/lib/client.js",
    must: [/"data-tool": "ask_user_question"/],
    users: "plugins/activity-ui (never hides interactive user questions)",
  },
  {
    seam: "systemPrompt.context registers changing facts, appended as a runtime-context snapshot with its sections",
    file: "dsh-agent-loop/lib/index.js",
    must: [/const SOURCE = "runtime-context";/, /\bsections\b/],
    users: "src/late-text.js, src/context-meter.js",
  },
  {
    seam: "systemPrompt.context method",
    file: "dsh-system-prompt/lib/index.js",
    must: [/\n\tcontext\(context\) \{/],
    users: "src/late-text.js",
  },
  {
    seam: "the Windows shell says which PowerShell it runs",
    file: "dsh-pwsh-local/lib/index.js",
    must: [/get pwshPath\(\) \{/],
    users: "plugins/loop (PowerShell 5.1 has no &&)",
  },
  // Harness 3.1 (Kriya-Tavi REAUDIT HXR-67…HXR-71), each behind its own default-off switch
  {
    seam: "compaction.compactNow takes an agent, a signal and an optional command id (no instructions)",
    file: "dsh-compaction/lib/types/index.d.ts",
    must: [/abstract compactNow\(agent: ManualCompactAgentContext, signal: AbortSignal, sourceCommandId\?: CommandId\): Promise<CompactionResult \| null>;/],
    users: "plugins/compact-controls (/compact-focus, Compact now with focus)",
  },
  {
    seam: "commands.execute runs a known command line for one agent (its scoped shadow first)",
    file: "dsh-commands/lib/types/index.d.ts",
    must: [/execute\(agent: Agent, line: string, submittedAttachments: readonly CommandSubmitAttachment\[\], signal: AbortSignal\): Promise<CommandExecution \| undefined>;/, /find\(agent: Agent, name: string\): CommandDefinition \| undefined;/],
    users: "plugins/compact-controls (Web UI presets isolate compaction: DSH's own /compact runs it)",
  },
  {
    seam: "Agent.inject queues a user message for the next step",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/inject\(message: UserMessage\): void;/],
    users: "plugins/compact-controls (the focus note), plugins/hooks/v2.js (PreCompact output)",
  },
  {
    seam: "compaction/start session event",
    file: "dsh-compaction/lib/types/types.d.ts",
    must: [/'compaction\/start': \{/],
    users: "plugins/hooks/v2.js (PreCompact)",
  },
  {
    seam: "approval/asked audit event",
    file: "dsh-user-approval/lib/types/types.d.ts",
    must: [/'approval\/asked': \{/],
    users: "plugins/hooks/v2.js (Notification on a permission prompt)",
  },
  {
    seam: "agent/disposed, agent/status and agent/error events",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/'agent\/disposed'\(this: Scoped<Agent>, payload: \{/, /'agent\/status'\(this: Scoped<Agent>, payload: \{/, /'agent\/error'\(this: Scoped<Agent>, payload: \{/],
    users: "plugins/hooks/v2.js (SessionEnd, Notification)",
  },
  {
    seam: "a session header's delegationDepth (0 for a lead agent)",
    file: "dsh-agent/lib/types/index.d.ts",
    must: [/readonly delegationDepth\?: number;/],
    users: "plugins/hooks/v2.js (SubagentStop), plugins/compact-controls",
  },
  {
    seam: "an LLM call takes a system prompt and no tools",
    file: "dsh-llm/lib/types/types.d.ts",
    must: [/system\?: string;/],
    users: "plugins/hooks (type prompt hooks, v2)",
  },
  {
    seam: "approval.request answers an ApprovalOutcome",
    file: "dsh-user-approval/lib/types/index.d.ts",
    must: [/request\(req: ApprovalRequest\): Promise<ApprovalOutcome>;/],
    users: "plugins/web-browse (per origin and per action), plugins/github-write (per write)",
  },
  {
    seam: "a tool's output.presentationMeta, persisted for the client and never shown to the model",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/presentationMeta\?\(args: unknown, value: JsonValue\): JsonValue;/],
    users: "plugins/inline-ui (render_widget's document)",
  },
  {
    seam: "the keyed tool.call.toolview client slot",
    file: "dsh-client-ui-tool/lib/types/client/contract/slots.d.ts",
    must: [/'tool\.call\.toolview': \{/],
    users: "plugins/inline-ui/client.js",
  },
  // Harness 4.0 H4-20: a connector's saved files under the finished turn's answer, read as DSH's plan cards read theirs
  {
    seam: "the conversation.chat.turnTail client slot, a list whose owner gives the turn",
    file: "dsh-client-ui-chat/lib/types/client/contract/slots.d.ts",
    must: [/'conversation\.chat\.turnTail': \{\s*kind: 'list';/, /interface TurnTailOwnerProps \{\s*turn: TurnLocation;/],
    users: "plugins/inline-ui/client.js (MediaTail)",
  },
  {
    seam: "one turn's tool calls, hidden ones too: nodes.turnDataSource(turn, \"tool-call\") gives { root }",
    file: "dsh-client-ui-chat/lib/client.js",
    must: [/turnDataSource\(turn, kind\) \{/, /kind: "tool-call"/],
    users: "plugins/inline-ui/client.js (MediaTail)",
  },
  // Harness 3.1 sidebar and /clear (Kriya-Tavi REAUDIT HXR-80)
  {
    seam: "the sidebar folds unpinned panels into More once sidebar.panellist.actions has an entry, and its registration's inject carries setPinned",
    file: "dsh-client-ui-sidebar/lib/client.js",
    must: [/renderSlot\("sidebar\.panellist\.actions", \{\n\s*entries,\n\s*onOpen,\n\s*onPinnedChange,/, /entriesOfSlot\("sidebar\.panellist\.actions"\)\.length > 0/, /setPinned: panelPins\.setPinned/, /!unpinned\.includes\(id\)/],
    users: "plugins/sidebar-more (the More menu and saved pins)",
  },
  {
    seam: "the sidebar's layout classes the tidy-sidebar CSS sizes",
    file: "dsh-client-ui-sidebar/lib/client.js",
    must: [/"root": "hHd-Xa_root"/, /"panelList": "hHd-Xa_panelList"/, /"regionArea": "hHd-Xa_regionArea"/, /"footArea": "hHd-Xa_footArea"/, /"collapsed": "hHd-Xa_collapsed"/],
    users: "plugins/sidebar-more (CSS)",
  },
  {
    seam: "Agent.runMaintenance reserves an idle agent, and a user/message may replace a surface range",
    file: "dsh-agent/lib/types/runtime-types.d.ts",
    must: [/runMaintenance<T>\(task: \(signal: AbortSignal\) => Promise<T>\): Promise<T>;/],
    users: "plugins/clear (/clear)",
  },
  {
    seam: "compaction's tool-pairing helpers and its surface replace (the shape /clear commits)",
    file: "dsh-compaction-basic/lib/index.js",
    must: [/session\.append\("user\/message", checkpointMessage, \{\n\s*surfaceOp: \{\n\s*op: "replace",/, /systemHead\(session, surfaceNodes\[0\]\) === void 0 \? 0 : 1/],
    users: "plugins/clear (/clear)",
  },
  {
    seam: "user-questions/request is a waterfall that names the asking agent",
    file: "dsh-user-questions/lib/types/types.d.ts",
    must: [/'user-questions\/request'\(this: Scoped<Agent>, request: AskUserQuestionRequestEvent, next: \(\) => Promise<AskUserQuestionAnswer>\)/, /agent\?: Agent;/],
    users: "plugins/mission (a session waiting for the person's answer)",
  },
  {
    seam: "uiWorkspace.openSession shows a session by its id",
    file: "dsh-client-ui-workspace/lib/types/client/navigation.d.ts",
    must: [/openSession\(target: SessionTarget\): void/],
    users: "plugins/mission (a card opens its session)",
  },
  {
    seam: "the client's session list: displayTitle and blank per row",
    file: "dsh-api-session-controller/lib/types/client/sessions/service.d.ts",
    must: [/displayTitle: string;/, /\n    blank: boolean;/, /byId: Record<SessionId, SessionSummary>;/],
    users: "plugins/mission (card titles)",
  },
  // Session 1A
  {
    seam: "the local sandbox provider builds every confined command line: bwrap's options end at '--', Seatbelt's profile is the '-p' text",
    file: "dsh-sandbox-local/lib/index.js",
    must: [/async confine\(argv, policy, signal\)/, /argv: \[\s*\.\.\.runnerArgv,\s*"--",\s*\.\.\.argv\s*\]/, /case "bwrap": return \["bwrap", \.\.\.bwrapProfileArgs\(policy\)\]/, /return \["-p", forms\.join\(" "\)\]/, /"\(allow default\)"/],
    users: "plugins/shell-offline",
  },
  {
    seam: "the sandboxed bash executor confines through ctx.sandbox, except in full access",
    file: "dsh-bash-sandbox/lib/index.js",
    must: [/async execute\(spec\) \{\s*const policy = spec\.sandboxPolicy;/, /if \(mode === "danger-full-access"\)/, /this\.ctx\.sandbox\.confine\(/],
    users: "plugins/shell-offline",
  },
  {
    seam: "the PowerShell executor confines through the same call",
    file: "dsh-pwsh-sandbox/lib/index.js",
    must: [/this\.ctx\.sandbox\.confine\(/, /"danger-full-access"/],
    users: "plugins/shell-offline",
  },
  // Harness 4.0 H4-16: a recipe's command is confined to its copy, and gets the variables it names whatever they are called
  ...["bash", "pwsh"].flatMap((shell) => [
    {
      seam: `the ${shell} executor keeps the sandbox policy a caller passes`,
      file: `dsh-${shell}-sandbox/lib/index.js`,
      must: [/sandboxPolicy: request\.sandboxPolicy \?\? this\.ctx\.sandboxPolicy\.resolve\(\)/],
      users: "src/ready.js",
    },
    {
      seam: `the ${shell} executor passes a caller's own variables on`,
      file: `dsh-${shell}-local/lib/index.js`,
      must: [/request\.env !== void 0 \? \{ env: request\.env \}/, /\.\.\.spec\.env,/],
      users: "src/ready.js, plugins/loop",
    },
  ]),
  {
    seam: "a code run confines through ctx.sandbox, except in full access",
    file: "dsh-ptc-runtime-node/lib/index.js",
    must: [/policy\.mode === "danger-full-access" \? void 0 : await this\.ctx\.sandbox\.confine\(/],
    users: "plugins/shell-offline",
  },
  // Connector & live-test session (2026-12-22)
  {
    seam: "the shell and file tools ask ctx.sandboxPolicy.resolve for their mode inside the call, and the sandbox runs what it says",
    file: "dsh-tool-bash/lib/index.js",
    must: [/resolveSandboxPolicy = \(exec\) => sandboxPolicy\?\.resolve\(/, /async execute\(args, exec\) \{\s*const standingPolicy = resolveSandboxPolicy\(exec\);/],
    users: "src/report-only.js",
  },
  {
    seam: "every tool body runs inside the tools/execute waterfall",
    file: "dsh-tools/lib/index.js",
    must: [/waterfall\(carrier, "tools\/execute", mutableExec, \(\) => this\.dispatchToolBody\(mutableExec\)\)/],
    users: "src/report-only.js",
  },
  {
    seam: "every model call passes the llm/stream waterfall, whose listeners get the request and the runtime",
    file: "dsh-llm/lib/types/index.d.ts",
    must: [/'llm\/stream'\(this: LlmRuntime, options: GenerateOptions, next: \(\) => AsyncIterable<StreamChunk>\)/, /stream\(options: GenerateOptions\): AsyncIterable<StreamChunk>;/],
    users: "plugins/keyguard (project secrets)",
  },
  {
    seam: "a session's permission preset by name",
    file: "dsh-permission-presets/lib/types/index.d.ts",
    must: [/current\(session: Session\): string;/],
    users: "plugins/auto-safety (runs only in Auto)",
  },
  // Session 1B
  {
    seam: "the job registry: followed by events, read without consuming, projected with its spill files",
    file: "dsh-jobs/lib/types/index.d.ts",
    must: [/abstract readonly events: JobEvents;/, /abstract readAt\(id: JobId, from: number, caller\?: SessionId\): JobOutputRead;/, /abstract get\(id: JobId, caller\?: SessionId\): JobView;/],
    users: "plugins/long-jobs",
  },
  {
    seam: "job events and chunks as the registry sends them",
    file: "dsh-jobs/lib/types/types.d.ts",
    must: [/readonly type: 'output';\s*readonly id: JobId;/, /subscribe\(filter: JobEventFilter, listener: JobEventListener\): \(\) => void;/, /readonly owners: 'all' \| 'scope';/],
    users: "plugins/long-jobs",
  },
  {
    seam: "a bash call that outlives its wait becomes a job, with its output so far",
    file: "dsh-tool-bash/lib/index.js",
    must: [/kind: "promoted"/, /onExpiry: "none"/, /value\.kind === "background" \? `started background job \$\{value\.jobId\}`/],
    users: "plugins/long-jobs, plugins/loop (gates that need more than the shell's cap)",
  },
  {
    seam: "job_output's value: the text since the last read and the job's public state",
    file: "dsh-tool-jobs/lib/index.js",
    must: [/job: publicJob\(read\.job\)/, /startedAt: job\.startedAt/, /name: "job_output"/, /name: "job_kill"/],
    users: "plugins/long-jobs",
  },
  {
    seam: "a tools/pre-execute decision: allow, deny with a reason, or cancel",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/PreToolDecision = \{\s*kind: 'allow';\s*\} \| \{\s*kind: 'deny';\s*reason: string;/, /kind: 'cancel';/],
    users: "plugins/auto-safety",
  },
  {
    seam: "a child session's header names its parent and says it's a subagent",
    file: "dsh-session/lib/types/types.d.ts",
    must: [/readonly parentSession\?: SessionId;/, /readonly origin\?: 'subagent';/],
    users: "plugins/auto-safety (the person's words, not the lead's), plugins/loop decision notes and blind review",
  },
  {
    seam: "a failed compaction ends with an error",
    file: "dsh-compaction/lib/types/types.d.ts",
    must: [/'compaction\/end': \{[^}]*error\?: string;/],
    users: "src/late-text.js, src/decisions.js",
  },
  {
    seam: "a sandbox gives back the command to spawn, and how fully it holds",
    file: "dsh-sandbox/lib/types/index.d.ts",
    must: [/abstract confine\(argv: readonly string\[\], policy: SandboxPolicy, signal\?: AbortSignal\): Promise<ConfinedArgv>;/, /enforcement: SandboxEnforcement;/],
    users: "src/kept-job-runner.js",
  },
  {
    seam: "the local sandbox mounts by itself",
    file: "dsh-sandbox-local/lib/types/index.d.ts",
    must: [/export declare class LocalSandboxProvider extends SandboxProvider/, /export default LocalSandboxProvider;/],
    users: "src/kept-job-runner.js",
  },
  {
    seam: "the environment without the shell's secrets",
    file: "dsh-subprocess/lib/types/index.d.ts",
    must: [/scrubbedParentEnv/],
    users: "src/kept-jobs.js",
  },
  {
    seam: "a tool registered on one agent's context is that agent's own, over a global one of the same name",
    file: "dsh-tools/lib/types/index.d.ts",
    must: [/Register globally or in the calling agent scope\. Scoped tools shadow/, /never what its OWN layer registers/],
    users: "plugins/video and plugins/my-mcp (H4-42: Video's tools and connectors exist only in Video sessions)",
  },
  {
    seam: "a prompt section on one agent's context shadows the global one",
    file: "dsh-system-prompt/lib/types/index.d.ts",
    must: [/section shadows a global section with the same name/, /section\(section: PromptSection\): \(\) => void;/],
    users: "plugins/video (H4-42: coding memory is out of a Video session's prompt)",
  },
  {
    seam: "a session's picked model: DSH's per-agent listeners put it in after those outside, and the picker reads model/selection from the log",
    file: "dsh-agent/lib/index.js",
    must: [/agentCtx\.on\("system-prompt\/assemble", async \(_assembly, _context, next\) => \{\n\s*const selected = selection\.current;\n\s*const assembled = await next\(\);/, /agentCtx\.on\("agent\/request", async \(_payload, next\) => \{\n\s*const resolved = await next\(\);/, /const previous = agent\.session\.requestHeader\(\)\?\.config;/],
    users: "plugins/video (H4-43: the model a Video session starts on, without DSH's saved default)",
  },
  {
    seam: "model/selection in a session's log is what its picker shows until the first request header",
    file: "dsh-api-session-controller/lib/index.js",
    must: [/agent\.session\.append\("model\/selection", selection\);/, /if \(event\.type === "model\/selection"\) return sameSelection\(state\.pending, event\.data\)/],
    users: "plugins/video (H4-43)",
  },
  {
    seam: "the default model a new session starts on can be read",
    file: "dsh-agent-default-model/lib/types/index.d.ts",
    must: [/currentSelection\(\): ModelSelection;/],
    users: "plugins/video (H4-43: which model a new session starts on when none is picked)",
  },
  {
    seam: "a session can be created under an id chosen before it exists",
    file: "dsh-api-session-controller/lib/types/types.d.ts",
    must: [/or the identity of a new Session when none is stored under it\. \*\/\s*readonly sessionId\?: SessionId;/],
    users: "plugins/video/client.js (H4-42: a session is written down as Video's before its first moment)",
  },
  {
    seam: "workspace-changes still starts Git with no guard against the project's own settings",
    file: "dsh-workspace-changes/lib/index.js",
    must: [/env: \{\s*GIT_CONFIG_COUNT: "0",\s*GIT_TERMINAL_PROMPT: "0",\s*GIT_OPTIONAL_LOCKS: "0",\s*LC_ALL: "C",\s*\.\.\.options\.env\s*\}/, /ctx\.provide\("workspaceChanges", \{\s*summary:[^\n]*\n\s*diff:/],
    users: "the row that keeps it off in bundle/cordis.patch.yml and the empty service in plugins/changes (HXR-180). If DSH has fixed it (F4-01s passes with the row on), take both out",
  },
  {
    seam: "a finished answer carries the provider's own id",
    file: "dsh-llm-pi-ai/lib/index.js",
    must: [/replayState: toPiReplayState\(event\.message, requestedModel\)/, /responseId/],
    users: "src/activity-ledger.js (H4-40): it joins a provider's reported cost to its session; without it, by equal token counts",
  },
  {
    seam: "a helper's session says what it was started as",
    file: "dsh-subagent/lib/types/descriptor.d.ts",
    must: [/readonly label: string/, /'subagent\/descriptor': SubagentDescriptorData/],
    users: "src/activity-ledger.js roleOf (H4-40): builders, scouts, reviewers and advisors told apart",
  },
  {
    seam: "a session's events so far can be read",
    file: "dsh-session/lib/types/index.d.ts",
    must: [/snapshotEvents\([^)]*\): readonly SessionEvent\[\]/],
    users: "src/activity-ledger.js labelOf (HXR-272): a helper's label is written before a listener hears it; also src/decisions.js, src/auto-safety.js",
  },
  {
    seam: "a turn's start carries its number",
    file: "dsh-session/lib/types/types.d.ts",
    must: [/'turn\/start': \{\s*turn: number/, /'turn\/end': \{/],
    users: "src/activity-ledger.js (H4-40): what each task used",
  },
  {
    seam: "every event of every session, with its session",
    file: "dsh-session/lib/types/index.d.ts",
    must: [/'session\/event'\(this: Scoped<Session>, session: Session, event: SessionEvent\): void;/],
    users: "plugins/campaigns turnKeeper (H4-41): the computer is kept awake while a turn runs",
  },
  {
    seam: "an approval says when it is asked and when it is decided",
    file: "dsh-user-approval/lib/types/types.d.ts",
    must: [/'approval\/asked': \{/, /'approval\/decided': \{/],
    users: "plugins/campaigns turnKeeper (H4-41): not kept awake while a turn waits for the person",
  },
  {
    seam: "a session is archived by its id, and the archived ones are listed",
    file: "dsh-workspace/lib/types/index.d.ts",
    must: [/get archivedSessionIds\(\): readonly SessionId\[\];/, /archiveSession\(sessionId: SessionId, options\?: ArchiveSessionOptions\): Promise<void>;/, /workspaceRegistry: WorkspaceRegistry;/],
    users: "plugins/campaigns tidySessions (H4-41): sessions of ended phases leave the sidebar",
  },
  {
    seam: "the layout opens a page by its id",
    file: "dsh-client-ui-layout/lib/types/client/service.d.ts",
    must: [/selectPanel\(panelId: MainPanelId \| null\): void;/],
    users: "plugins/mission (H4-41): Open Campaigns on the Run board",
  },
]

/**
 * @param {(file: string) => string | null} read the file's text, null when missing
 * @returns {string[]} one line per broken seam
 */
export function seamProblems(read, seams = SEAMS) {
  const problems = []
  for (const s of seams) {
    const text = read(s.file)
    const missing = text === null ? "file missing" : s.must.filter((re) => !re.test(text)).map((re) => `no ${re}`).join("; ") || s.check?.(text) || null
    if (missing) problems.push(`${s.seam} (${s.file}): ${missing}. Used by ${s.users}`)
  }
  return problems
}

/**
 * Harness 3.0 HX5 (MODES §8, HXT-CMD-05): every command name the pinned DSH registers must be on
 * src/commands.js's reserved list, so a DSH bump can't let a custom command take one silently.
 * @param {{ name: string, code: string }[]} files DSH's built files
 */
export function commandProblems(files, reserved = RESERVED_COMMANDS) {
  const found = new Set(files.flatMap((f) => registeredNames(f.code)))
  return [...found].filter((name) => !reserved.includes(name)).map((name) => `DSH registers /${name}, which isn't in src/commands.js RESERVED_COMMANDS: add it so a custom command can't take it`)
}

export function dshBuiltFiles() {
  const files = []
  for (const pkg of readdirSync(DSH))
    try {
      for (const f of readdirSync(join(DSH, pkg, "lib"))) if (f.endsWith(".js")) files.push({ name: `${pkg}/lib/${f}`, code: readFileSync(join(DSH, pkg, "lib", f), "utf8") })
    } catch {
      // A package without lib/ registers no command
    }
  return files
}

export const readInstalled = (file) => {
  try {
    return readFileSync(join(DSH, file), "utf8")
  } catch {
    return null
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = [...seamProblems(readInstalled), ...commandProblems(dshBuiltFiles())]
  for (const problem of problems) console.error(`seams: ${problem}`)
  if (problems.length) process.exit(1)
  console.log(`seams: all ${SEAMS.length} DSH seams Kriya depends on are present`)
}
