import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

// Kriya Harness modes: how much the agent may do on its own. Each mode is one
// sandbox mode and one approval policy of DeepSeek Harness, set through the
// kriya bundle's rows (bundle/cordis.patch.yml) from the launch variables
// below; DSH itself isn't edited. In DSH, approval `never` refuses anything
// that would need approval (it never allows it), so only `full` leaves the
// folder sandbox, and only when the person asks for it by name.

export const MODES = {
  ask: {
    sandbox: "workspace-write",
    approval: "ask",
    preset: "ask",
    label: "Ask",
    what: "Works in this folder and asks before anything beyond it, here or in Kriya on your phone.",
  },
  auto: {
    sandbox: "workspace-write",
    approval: "never",
    preset: "folder-auto",
    label: "Auto",
    what: "Works in this folder without asking; anything that would need your OK is refused instead.",
  },
  read: {
    sandbox: "read-only",
    approval: "never",
    preset: "read-only",
    label: "Read only",
    what: "Reads and answers; changes no file.",
  },
  plan: {
    sandbox: "read-only",
    approval: "never",
    preset: "read-only",
    label: "Plan",
    what: "Explores and writes a step-by-step plan; changes no file.",
  },
  full: {
    sandbox: "danger-full-access",
    approval: "never",
    preset: "full-access",
    label: "Full access",
    what: "No sandbox and no questions: it can change anything you can.",
  },
}

export const DEFAULT_MODE = "ask"

// The Web UI starts in one of these; it plans with DSH's own /plan instead
export const APP_MODES = ["ask", "auto", "read", "full"]

export const FULL_ACCESS_WARNING = `Full access: the agent runs commands and changes files anywhere you can,
with no sandbox and without asking. Use it only on a machine you can afford
to change.`

// `kriya run --mode plan`: the job, asked as a plan. The read-only sandbox
// and the `never` policy enforce it; these words only say what's wanted
export function planJob(job) {
  return `Plan only. Explore this folder as much as you need, then reply with a numbered, step-by-step plan for the task below: what you'd change, where, and how you'd check it. Don't change any file.

Task: ${job}`
}

export class ModeError extends Error {}

/** The mode named by `--mode`, else the default; throws ModeError for an unknown name. */
export function parseMode(value, allowed = Object.keys(MODES)) {
  if (value === undefined) return DEFAULT_MODE
  if (!allowed.includes(value))
    throw new ModeError(`--mode takes one of: ${allowed.join(", ")}.`)
  return value
}

/** The launch variables the kriya bundle's sandbox, approval and preset rows read. */
export function modeEnv(name) {
  const mode = MODES[name] ?? MODES[DEFAULT_MODE]
  return {
    KRIYA_SANDBOX: mode.sandbox,
    KRIYA_APPROVAL: mode.approval,
    KRIYA_PRESET: mode.preset,
  }
}

// The Kriya loop's verify step (the bundle's kriya-loop row reads
// KRIYA_LOOP), the turn budget (KRIYA_BUDGET) and the kept request
// (KRIYA_ANCHOR). Harness upgrade U10 (owner, 2026-11-04: "B4 is our
// winner"): the loop and the budget are on unless --no-loop / --no-budget
// or KRIYA_LOOP=off / KRIYA_BUDGET=off; --anchor stays opt-in (unmeasured).
// A flag beats the environment, which beats the default
export const SWITCHES = [
  ["loop", "KRIYA_LOOP", true],
  ["budget", "KRIYA_BUDGET", true],
  ["anchor", "KRIYA_ANCHOR", false],
  // Kriya loop v2 (KRIYA_LOOP_V2.md): opt-in until measured; needs the loop
  ["loop-v2", "KRIYA_LOOP_V2", false],
  // The loop guard (KRIYA_LOOP.md): on (owner, 2026-11-05); needs the loop
  ["loop-guard", "KRIYA_LOOP_GUARD", true],
  // The defensive engine (KRIYA_DEFENSIVE_ENGINE_REPORT.md): turns the strict loop on too
  ["defensive", "KRIYA_DEFENSIVE", true],
  // The agent's localhost browser (plugins/browser): on (owner, 2026-11-04:
  // the agent must use the browser we built, shown live in Preview, not its
  // own scripts); offered only where Google Chrome is installed
  ["browser-tools", "KRIYA_BROWSER", true],
  // Tiered tests (src/recon.js targetedTests, src/verify.js): a plan's step that isn't its last open one
  // passes on its targeted tests; the last always runs the whole confirmed check. Opt-in; needs the strict loop
  ["tiered-tests", "KRIYA_TIERED_TESTS", false],
  // Auto-continue (src/continue.js): when the turn budget stops a lead whose plan still has open steps,
  // the run goes on in a new turn, at most KRIYA_AUTO_CONTINUE_MAX times, never past the daily limit. Opt-in
  ["auto-continue", "KRIYA_AUTO_CONTINUE", false],
  // Auto-check (src/verify.js autoCheck): with no check of the person's, Kriya picks the project's own
  // check scripts by code and keeps it; the person's choice replaces it. On in Standalone
  ["auto-check", "KRIYA_AUTO_CHECK", false],
  // Effort (src/effort.js): OpenRouter models offer low, medium, high and xhigh in the picker, and with
  // none chosen Kriya picks one per request by code (low for a short question, high for design or
  // security work). The person's pick always wins. On in Standalone
  ["effort", "KRIYA_EFFORT", false],
  // Harness 2.0 role cartridges (Kriya-Tavi docs/kriya-harness/upgrade_2.0, W1):
  // one discipline's guidance per builder; opt-in until measured; needs the loop
  ["cartridges", "KRIYA_CARTRIDGES", false],
  // Harness 2.0 orchestra (W2): the session on the owner's head level, builders on the
  // worker level, the head taking over when the worker is stuck; opt-in until measured; needs the loop
  ["orchestra", "KRIYA_ORCHESTRA", false],
  // Harness 2.0 gates (W3): deterministic checks after the person's check passes
  // (secrets, contracts, the cartridge's detectors, flake and trace); opt-in until measured; needs the loop
  ["gates", "KRIYA_GATES", false],
  // Harness 2.0 critic (W6, WD-13): after a pass, a read-only head-level reviewer may earn one
  // polish attempt, kept only if every check still passes; opt-in until measured; needs the loop
  ["critic", "KRIYA_CRITIC", false],
  // Harness 2.0 milestones (W10, WD-12): long work as a ledger of at most 12 bounded plans,
  // each done only when its plan's every step passed; opt-in until measured; needs the loop
  ["milestones", "KRIYA_MILESTONES", false],
  // Harness 2.0 grounding (W15, WD-20): api_lookup, api_changes and api_version answer facts
  // about installed packages from their own files; nothing imported or run; opt-in until measured
  ["grounding", "KRIYA_GROUNDING", false],
  // Harness 2.0 repository tools (W16, WD-19): typed git and gh tools through the person's own login;
  // branch, commit, push and draft PR only with their approval, never in Auto; opt-in until measured
  ["repo-tools", "KRIYA_REPO_TOOLS", false],
  // Harness 2.0 MCP P3a (W16): the owner's registry servers that need no sign-in, tools pinned by hash; opt-in
  ["mcp", "KRIYA_MCP", false],
  // Harness 2.0 deploy (W17, WD-21, WD-22): G-RELEASE, preview and production deploys with approval,
  // G-DEPLOYED, and the person's own commands refused in the shell; opt-in
  ["deploy", "KRIYA_DEPLOY", false],
  // Harness 2.0 Explore (W14, WD-18): 2–3 gated takes of a creative step (frontend, designer, graphics) in one
  // folder, the person (or the critic, headless) keeping one; inside MAX_ATTEMPTS; needs the loop and cartridges; opt-in
  ["explore", "KRIYA_EXPLORE", false],
  // Harness 2.0 interface (W18, WD-23): the Run strip, gate chips, Mission Control and the
  // Live/Proof/Changes/Project tracks (old tab ids kept); off, the Web UI is as before; opt-in
  ["runstrip", "KRIYA_RUNSTRIP", false],
  // The Editing Studio (track E): off until the owner turns it on; off, nothing
  // under src/edit/ loads
  ["edit", "KRIYA_EDIT", false],
  // The Developer tab (plugins/cockpit, Kriya-Tavi docs/kriya-harness/DEVELOPER_COCKPIT.md):
  // GitHub, connections, running servers, project health; on from the owner's harness.cockpit, and always in
  // Standalone Mode, where the person adds their models in it (both in src/launch.js, so not in STANDALONE_SWITCHES)
  ["cockpit", "KRIYA_COCKPIT", false],
  // Supabase and Render tools through the person's own CLIs (plugins/providers): reads free,
  // writes approved; the person's per computer, like repo-tools
  ["provider-tools", "KRIYA_PROVIDER_TOOLS", false],
  // Crew (plugins/crew, Kriya-Tavi docs/kriya-harness/crew/CREW.md): the Crew page, project lead
  // pins, and the role cartridges on unless the person turned them off. On (owner, 2026-12-02)
  ["crew", "KRIYA_CREW", true],
  // Your MCP servers (plugins/my-mcp, plugins/mcp-servers; Kriya-Tavi docs/kriya-harness/MCP_SERVERS.md):
  // the servers the person adds on this computer, each call under its trust. On (owner, 2026-12-02)
  ["my-mcp", "KRIYA_MY_MCP", true],
  // Work modes (src/work.js, Kriya-Tavi docs/kriya-harness/WORK_MODES.md): Quick, Boost, Investigate,
  // Marathon, Swarm and Lean, chosen with /boost… or --work, else by code per message; needs the loop. Opt-in
  ["work-modes", "KRIYA_WORK_MODES", false],
  // Harness 3.0 (Kriya-Tavi docs/kriya-harness/upgrade_3.0/ARCHITECTURE.md §4): every switch
  // off by default and in no default list until the owner decides per switch (HXD-15)
  // Run record v3 (HX2, src/runrecord.js, plugins/features): what happened, in ~/.kriya/runs, and which instructions file was used
  ["run-record", "KRIYA_RUN_RECORD", false],
  // Kriya modes (HX3, src/mode-catalog.js, MODES §3), with the person's own (src/custom-modes.js): Design, Review, Test, Refactor, Migrate, Frontend,
  // Ship, Security and Learn beside the six work modes, each with turn-end verification; needs work-modes
  ["modes3", "KRIYA_MODES3", false],
  // Turn-end verification for the six existing work modes too (HX3, HXD-05): only after KriyaBench v3
  ["verify-at-end", "KRIYA_VERIFY_AT_END", false],
  // Kriya presets (HX4, src/presets.js, MODES §5): Kriya Standard (the default) and Kriya Turbo for qualified models
  ["kriya-presets", "KRIYA_PRESETS", false],
  // Custom slash commands (HX5, src/commands.js, MODES §8): .kriya/commands/*.md prompt templates
  ["commands", "KRIYA_COMMANDS", false],
  // Side questions (HX6, src/side.js, plugins/side, AGENTS §1–2): /btw and the Side tab, a forked zero-tool child
  ["side", "KRIYA_SIDE", false],
  // Named subagents (HX7, src/agents.js, plugins/agents, AGENTS §3): kriya_agent, @agent and the Agents panel
  ["agents", "KRIYA_AGENTS", false],
  // Best-of-N (HX8, src/best-of-n.js, AGENTS §4): a step's last attempts as candidates in worktrees, chosen by code; needs the loop
  ["best-of-n", "KRIYA_BEST_OF_N", false],
  // Swarm v2 (HX8, src/swarm.js, AGENTS §5): part dependencies, one retry, untracked inputs; needs work-modes
  ["swarm2", "KRIYA_SWARM2", false],
  // The governor (HX9, src/governor.js, AGENTS §6.1): one request pace for the host, its children and Swarm parts
  ["governor", "KRIYA_GOVERNOR", false],
  // Mission Control (HX9, src/mission.js, plugins/mission, AGENTS §6): sessions across projects; needs the governor
  ["mission", "KRIYA_MISSION", false],
  // Wave D (HX11, HX12; PERFORMANCE_ENGINE §3–§7). The context engine (plugins/loop, plugins/context): cache
  // meter and break list, digest at compaction, read de-dup, test-output shaping, repo map; needs the loop
  ["context-engine", "KRIYA_CONTEXT_ENGINE", false],
  // Tool search (src/tool-search.js, HXD-13): the person's MCP tools past 15 or 8,000 characters behind tool_search; needs my-mcp
  ["tool-search", "KRIYA_TOOL_SEARCH", false],
  // Tool repair (src/tool-repair.js): a failed call's valid form, derived by code; needs the loop
  ["tool-repair", "KRIYA_TOOL_REPAIR", false],
  // Routing per step (src/route-policy.js, HXD-14): static levels, adaptive within the offered ones; needs the orchestra
  ["route-policy", "KRIYA_ROUTE_POLICY", false],
  // Diagnostics after edits (src/diagnostics.js, HX12): the person-confirmed project checkers; needs the loop
  ["diagnostics", "KRIYA_DIAGNOSTICS", false],
  // Wave E (HX10, HX13–HX15). Automations (src/automations.js, plugins/automations, HXD-09): scheduled runs in
  // Read only or Ask, in worktrees, ending in a review queue; signed in, also the owner's harness.v3Automations
  ["automations", "KRIYA_AUTOMATIONS", false],
  // Local memory in Standalone (src/memory-local.js, HXD-11): the two memory tools on ~/.kriya/memory, the person confirms
  ["local-memory", "KRIYA_LOCAL_MEMORY", false],
  // Session recall (src/recall.js, HXD-24): DSH's session-search tools on this folder's earlier sessions
  ["recall", "KRIYA_RECALL", false],
  // Learned rules v2 (src/rules.js) and skill drafts (src/skill-drafts.js): rules from verified fixes, project or personal scope, ≤ 12 in a prompt, 60-day review
  ["rules2", "KRIYA_RULES2", false],
  // Hooks (src/hooks.js, plugins/hooks, HXD-12): the person's commands at lifecycle events, only while trusted by hash
  ["hooks", "KRIYA_HOOKS", false],
  // MCP v2 (src/my-mcp.js, plugins/my-mcp): OAuth for the person's remote servers, resources and /mcp-prompt; needs my-mcp
  ["mcp-oauth", "KRIYA_MCP_OAUTH", false],
  // The GitHub review loop (plugins/repo pr_comments, plugins/review): PR review comments as untrusted data, the
  // Review page, Address sessions and reply drafts the person posts themself; needs repo-tools
  ["review-loop", "KRIYA_REVIEW_LOOP", false],
  // Wave F (HX16, UX_SPEC §3–§12). The 3.0 interface consolidation (plugins/ux, plugins/changes): the steer
  // label on DSH's own busy-Enter (HXS-2), the Plan and Findings tabs, Rewind and diff comments, the Kriya features page
  ["steer", "KRIYA_STEER", false],
  // Live step checklist and collapsible activity bar (plugins/activity-ui, src/activity-ui.js): proof-backed
  // plan checklist + single collapsed live activity drawer in conversation.input.dock; off by default
  ["activity-ui", "KRIYA_ACTIVITY_UI", false],
  // Harness 3.1 (Kriya-Tavi docs/kriya-harness/upgrade_3.0/REAUDIT.md HXR-67…HXR-71): every switch stays off by default
  // in SWITCHES, HARNESS3_SWITCHES and WORKFORCE_SWITCHES; on by default in STANDALONE_SWITCHES (owner, 2026-12-20)
  // Auto-compact controls and /compact-focus (src/compact-controls.js, plugins/compact-controls, the Context tab)
  ["compact-controls", "KRIYA_COMPACT_CONTROLS", false],
  // The Settings page: every switch grouped, search, per-project settings, reset (src/settings-panel.js, plugins/settings-panel)
  ["settings-panel", "KRIYA_SETTINGS_PANEL", false],
  // Hooks v2 (src/hooks.js, plugins/hooks): Notification, SubagentStop, PreCompact, SessionEnd and type "prompt" hooks; needs hooks
  ["hooks-v2", "KRIYA_HOOKS_V2", false],
  // Live web browsing on external sites (src/web-browse.js, plugins/web-browse): its own isolated profile, per-origin approval
  ["web-browse", "KRIYA_WEB_BROWSE", false],
  // Inline widgets in chat (src/inline-ui.js, plugins/inline-ui): render_widget in a sandboxed iframe with a strict CSP
  ["inline-ui", "KRIYA_INLINE_UI", false],
  // GitHub pull request writes (src/github-write.js, plugins/github-write): exact per-call approval, never merge; needs repo-tools
  ["github-write", "KRIYA_GITHUB_WRITE", false],
  // Tidy sidebar (plugins/sidebar-more, HXR-80): less-used pages fold into DSH's own "More" menu, saved per browser,
  // so the session list (pin, rename, fork, archive, delete) keeps its room and Settings sits at the foot
  ["sidebar-more", "KRIYA_SIDEBAR_MORE", false],
  // /clear (plugins/clear, HXR-80): the model's context starts over in the same session; the chat stays visible
  ["clear-command", "KRIYA_CLEAR_COMMAND", false],
  // Session 1A (Kriya-Tavi upgrade_3.0/REAUDIT.md HXR-91…): off by default; Standalone turns on decisions and
  // blind-review only. Decision notes (src/decisions.js): what was decided, tried and dropped, kept
  // word for word across compactions; needs the loop and context-engine
  ["decisions", "KRIYA_DECISIONS", false],
  // Auto's safety check (src/auto-safety.js, plugins/auto-safety): risky calls in Auto are judged on the person's
  // words and the raw call alone; it can only ask or refuse, never approve
  ["auto-safety", "KRIYA_AUTO_SAFETY", false],
  // Blind review (src/blind-review.js): a fresh reviewer for a turn that changed several files outside a plan; needs the loop
  ["blind-review", "KRIYA_BLIND_REVIEW", false],
  // Network-off shell (src/shell-offline.js, plugins/shell-offline): the agent's shell has no network, or doesn't run
  ["shell-offline", "KRIYA_SHELL_OFFLINE", false],
  // Session 1B: which tools of the project's domains this computer has (src/toolchain.js, plugins/toolchain)
  ["toolchain", "KRIYA_TOOLCHAIN", false],
  // Session 1B: a long command's output read back as status, metrics, errors and a tail (src/long-jobs.js, plugins/long-jobs)
  ["long-jobs", "KRIYA_LONG_JOBS", false],
]

/**
 * Switches that are no longer switches (Harness 4.0 H4-19, HXD-30): [flag, variable, the switch it is part of now].
 * Without a third entry it is always on, as it was by default for everyone. An old name still does what it did, off
 * included, and Kriya says once per start that it is going. tests/hx-r4-wave4-switches.test.js holds the count down.
 */
export const RETIRED = Object.freeze([
  // The strict coding loop, reconnaissance and just-in-time tools (KRIYA_CODING_HARNESS_REPORT.md)
  ["strict-loop", "KRIYA_STRICT_LOOP"],
  ["recon", "KRIYA_RECON"],
  ["jit-tools", "KRIYA_JIT_TOOLS"],
  // The intent router (plugins/router)
  ["router", "KRIYA_ROUTER"],
  // Local environment guidance (plugins/loop GUIDANCE_DEVENV)
  ["devenv", "KRIYA_DEVENV"],
  // DSH's tool-result pruner (bundle row tool-result-pruner)
  ["pruner", "KRIYA_PRUNER"],
  // The plan's steps as DSH's task list (plugins/loop todoHook)
  ["plan-todos", "KRIYA_PLAN_TODOS"],
  // The person's .kriya/modes/*.md, narrow-only (src/custom-modes.js)
  ["custom-modes", "KRIYA_CUSTOM_MODES", "modes3"],
  // Verified runs proposed as SKILL.md drafts the person approves (src/skill-drafts.js)
  ["skill-drafts", "KRIYA_SKILL_DRAFTS", "rules2"],
  // Which instructions file a session used, in its run record (plugins/features)
  ["cc-compat", "KRIYA_CC_COMPAT", "run-record"],
])
/** The release that stops reading the old names; all of 4.x still does */
const RETIRED_UNTIL = "5.0"

/** Whether a merged switch's part is on: with the switch it belongs to, unless its old name says otherwise */
export function mergedOn(variable, env = process.env) {
  const into = RETIRED.find(([, name]) => name === variable)[2]
  const parent = SWITCHES.find(([flag]) => flag === into)[1]
  return env[variable] === "on" || (env[variable] !== "off" && env[parent] === "on")
}

/** The one line about an old name the person used */
export function retiredText(flag) {
  const [, variable, into] = RETIRED.find(([f]) => f === flag)
  return `${flag} is ${into ? `part of ${into} now` : "always on now"}: --${flag}, --no-${flag} and ${variable} still work, and stop working in Kriya Harness ${RETIRED_UNTIL}.`
}

/** The Harness 3.0 switches (`--harness3` turns on the ones the person didn't set); in neither default list */
export const HARNESS3_SWITCHES = Object.freeze(["run-record", "modes3", "verify-at-end", "kriya-presets", "commands", "side", "agents", "best-of-n", "swarm2", "governor", "mission", "context-engine", "tool-search", "tool-repair", "route-policy", "diagnostics", "automations", "local-memory", "recall", "rules2", "hooks", "mcp-oauth", "review-loop", "steer", "activity-ui"])

/** The Harness 3.1 switches: off in SWITCHES/WORKFORCE_SWITCHES and not turned on by `--harness3`; on in STANDALONE_SWITCHES */
export const HARNESS31_SWITCHES = Object.freeze(["compact-controls", "settings-panel", "hooks-v2", "web-browse", "inline-ui", "github-write", "sidebar-more", "clear-command"])

/** The switches of Session 1A: off in SWITCHES/WORKFORCE_SWITCHES and not turned on by `--harness3` */
export const HARNESS32_SWITCHES = Object.freeze(["decisions", "auto-safety", "blind-review", "shell-offline"])

/** The switches of Session 1B: off in SWITCHES/WORKFORCE_SWITCHES and not turned on by `--harness3`; on in STANDALONE_SWITCHES */
export const HARNESS33_SWITCHES = Object.freeze(["toolchain", "long-jobs"])

/** The engines the work modes decide per session (src/work.js engines), on with them unless the person set one */
export const WORK_ENGINES = Object.freeze(["critic", "milestones", "effort", "auto-continue"])

/** Where the Editing Studio runs (src/edit/runtime/doctor.js SUPPORTED): macOS (Apple silicon, and Intel with KRIYA_EDIT=on until a real Intel Mac passes) and Windows x64. */
export const EDIT_PLATFORMS = Object.freeze(["darwin-arm64", "win32-x64", "darwin-x64"])
export const editSupported = (platform = `${process.platform}-${process.arch}`) => EDIT_PLATFORMS.includes(platform)
/** Where it's on by default: both. Windows x64 joined after the owner's sign-off on a real PC (owner, 2026-12-09). */
export const EDIT_DEFAULT_PLATFORMS = Object.freeze(["darwin-arm64", "win32-x64"])

/**
 * The Editing Studio is on by default where it runs (owner, 2026-12-02), unless
 * the person set it themself (`--no-edit`, KRIYA_EDIT=off): macOS on Apple
 * silicon and Windows x64 (owner, 2026-12-09). Elsewhere
 * (Linux, Intel Macs, Windows on Arm) nothing changes: it stays off, no row,
 * nothing under src/edit/ loads. Call after switchEnv. @returns whether this turned it on
 */
export function editDefault(env = process.env, platform = `${process.platform}-${process.arch}`) {
  const chosen = new Set((env[SET_BY_PERSON] ?? "").split(",").filter(Boolean))
  if (chosen.has("edit") || env.KRIYA_EDIT === "on" || !EDIT_DEFAULT_PLATFORMS.includes(platform)) return false
  env.KRIYA_EDIT = "on"
  return true
}

/**
 * Switches the person may turn on or off (the Developer tab: the first two; the Kriya features / Settings
 * pages: the 3.0 and UI-only 3.1 ones the owner marked person-controlled, HXD-20, 2026-12-19 & 2026-12-20),
 * kept per computer in ~/.kriya/switches.json.
 * Never hooks, hooks-v2, automations, route-policy, web-browse or github-write: those stay a flag each start.
 */
export const SAVED_SWITCHES = Object.freeze(["repo-tools", "provider-tools", "side", "agents", "commands", "diagnostics", "context-engine", "tool-search", "local-memory", "recall", "activity-ui", "compact-controls", "inline-ui"])

const savedFile = () => join(process.env.KRIYA_HOME || join(homedir(), ".kriya"), "switches.json")

/** The person's saved switches ({ "repo-tools": true }); none when the file is missing or broken */
export function savedSwitches(file = savedFile()) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"))
    return Object.fromEntries(Object.entries(value ?? {}).filter(([k, v]) => SAVED_SWITCHES.includes(k) && typeof v === "boolean"))
  } catch {
    return {}
  }
}

/** Saves one of the person's switches for the next start of Kriya Harness */
export function saveSwitch(flag, on, file = savedFile()) {
  if (!SAVED_SWITCHES.includes(flag) || typeof on !== "boolean") throw new Error(`${flag} can't be saved.`)
  const next = { ...savedSwitches(file), [flag]: on }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  return next
}

/** The launch variable naming the switches the person set themself (a flag, or the variable in their shell) */
export const SET_BY_PERSON = "KRIYA_SWITCHES_SET"

/**
 * Takes the switch flags out of `args` and sets each switch to "on" or "off" in `env`.
 * @returns {string[]} the retired names the person used (`retiredText` says what becomes of each)
 */
export function switchEnv(args, env = process.env, saved = savedSwitches()) {
  const first = env[SET_BY_PERSON] === undefined
  const chosen = new Set((env[SET_BY_PERSON] ?? "").split(",").filter(Boolean))
  for (const [flag, name, byDefault] of SWITCHES) {
    // The person's choice from the Developer tab, under any flag or variable of theirs
    if (env[name] !== "on" && env[name] !== "off" && SAVED_SWITCHES.includes(flag) && typeof saved[flag] === "boolean") env[name] = saved[flag] ? "on" : "off"
    if (env[name] === "on" || env[name] === "off") chosen.add(flag)
    let value = env[name] === "on" ? true : env[name] === "off" ? false : byDefault
    for (const [form, on] of [[`--${flag}`, true], [`--no-${flag}`, false]]) {
      const at = args.indexOf(form)
      if (at === -1) continue
      args.splice(at, 1)
      value = on
      chosen.add(flag)
    }
    env[name] = value ? "on" : "off"
  }
  const retired = []
  for (const [flag, name, into] of RETIRED) {
    let value = env[name] === "on" || env[name] === "off" ? env[name] : undefined
    // In a process Kriya started, the variable is Kriya's own word, not something the person typed
    let used = value !== undefined && first
    for (const [form, on] of [[`--${flag}`, "on"], [`--no-${flag}`, "off"]]) {
      const at = args.indexOf(form)
      if (at === -1) continue
      args.splice(at, 1)
      value = on
      used = true
    }
    if (used) retired.push(flag)
    if (value !== undefined) chosen.add(flag)
    // A merged one stays unset: its part follows the switch it belongs to, which may be turned on later
    if (value !== undefined || !into) env[name] = value ?? "on"
  }
  // Recorded once, from the first call: later calls see the defaults written above, not the person's choice
  env[SET_BY_PERSON] ??= [...chosen].join(",")
  return retired
}

/**
 * Harness 2.0 switches the owner turns on for every device with Kriya's
 * harness.workforce (GET /models `workforce: 1`). Each still yields to the
 * person's own flag or variable (`kriya --no-gates`). Repository tools and
 * deploys act on the person's own GitHub and hosting logins, so they stay the
 * person's to turn on per device (`kriya --repo-tools --deploy`); the Editing
 * Studio has its own owner switch.
 */
export const WORKFORCE_SWITCHES = Object.freeze(["cartridges", "orchestra", "gates", "critic", "milestones", "grounding", "explore", "runstrip", "mcp"])

/**
 * Standalone Mode (no Kriya account, or Kriya unreachable): every switch that
 * runs on this computer alone (owner, 2026-12-03: Standalone is the whole
 * product end to end). The Harness 2.0 switches, plus loop v2, the kept
 * request, and the person's own GitHub, provider and deploy tools, whose every
 * write still needs the person's approval of the exact action and is refused in
 * Auto. MCP reads the owner's registry from Kriya, so it stays off (the
 * person's own MCP servers, `my-mcp`, are on by default anyway). Each still
 * yields to the person's own flag, variable or saved Developer-tab choice.
 */
// Tiered tests and auto-continue too (owner, 2026-12-05: "everything we built on by default" in
// Standalone): the plan's last step still runs the full check; continues stay capped (3 a session)
// and stop at KRIYA_DAILY_CAP_USD.
// Harness 3.0 + 3.1 (HXD-15, owner, 2026-12-19 & 2026-12-20: turn on everything built end to end in
// Standalone Mode); SWITCHES defaults, WORKFORCE_SWITCHES, HARNESS3_SWITCHES and signed-in defaults stay
// off until chosen, and every switch still yields to --no-<name> or KRIYA_<NAME>=off.
export const STANDALONE_SWITCHES = Object.freeze([...WORKFORCE_SWITCHES.filter((flag) => flag !== "mcp"), "loop-v2", "anchor", "repo-tools", "provider-tools", "deploy", "tiered-tests", "auto-continue", "auto-check", "effort", "work-modes", ...HARNESS3_SWITCHES, ...HARNESS31_SWITCHES,
  // Not shell-offline (installs fail without a network), nor auto-safety: where nobody can answer, a doubt is a
  // refusal, and how often a small local model doubts isn't measured. Both are the person's to turn on
  ...HARNESS32_SWITCHES.filter((flag) => !["shell-offline", "auto-safety"].includes(flag)),
  // Both only read: one looks for tools, the other sums up output the agent already had
  ...HARNESS33_SWITCHES])

/**
 * Turns on the owner's Harness 2.0 switches the person didn't set, when Kriya
 * advertises them (or Standalone Mode, with its own list). Without the
 * advertisement nothing changes (HT-REG).
 * @returns {string[]} the switches this turned on
 */
export function applyWorkforce(env = process.env, advertised = false, list = WORKFORCE_SWITCHES) {
  if (!advertised) return []
  const chosen = new Set((env[SET_BY_PERSON] ?? "").split(",").filter(Boolean))
  const turned = []
  for (const [flag, name] of SWITCHES) {
    if (!list.includes(flag) || chosen.has(flag) || env[name] === "on") continue
    env[name] = "on"
    turned.push(flag)
  }
  return turned
}

