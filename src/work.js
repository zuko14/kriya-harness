// Work modes (Kriya-Tavi docs/kriya-harness/WORK_MODES.md): how the agent works on
// one task, apart from what it may do (src/modes.js). Each mode is an effort, the
// Kriya engines that run for it, the tools it doesn't see and a short guidance
// section. Chosen by the person (/boost, --work boost) or, left open, by code from
// the request: never by a model, and no model call. Off unless KRIYA_WORK_MODES=on.

import { effortFor, LEVELS } from "./effort.js"
import { leanDeny } from "./lean.js"
import { RESERVED_COMMANDS } from "./commands.js"
import { loadCustomModes } from "./custom-modes.js"
import { mergedOn } from "./modes.js"
import { CATALOG_NAMES, HIDE, MODE_CATALOG, MODE_GROUPS, pickWork3 } from "./mode-catalog.js"

export const workModesOn = (env = process.env) => env.KRIYA_WORK_MODES === "on"

// Tools that change files, plans or anything outside this computer: hidden in Investigate
const WRITES =
  /^(write|edit|multi_edit|apply_patch|notebook_edit|kriya_plan|kriya_step|kriya_milestones|kriya_swarm|kriya_memory_save)$|^(repo_(branch|commit|push|pr|merge)|deploy_|supabase_migrate)/

const EDITS = /^(write|edit|multi_edit|apply_patch|notebook_edit)$/
// The shell too: told not to write and given no write tool, the 9B lead wrote both parts with `cat >`
const SPLIT_ELSEWHERE = ["kriya_plan", "kriya_step", "bash", "pwsh"]

const only = (...names) => (names_) => names_.filter((n) => names.includes(n))

export const WORK_MODES = Object.freeze({
  quick: {
    label: "Quick",
    what: "Questions and small fixes: the fastest correct path, fewest calls.",
    effort: (request) => (effortFor(request) === "low" ? "low" : "medium"),
    engines: [],
    deny: only("kriya_milestones", "kriya_swarm"),
    guidance:
      "Work mode: Quick. Take the fastest correct path: change what the task needs directly, with the fewest calls; make independent searches and reads in one step; don't explore beyond what the task touches. Use kriya_plan only when the change spans several files. Run kriya_verify once at the end and report only what it proved.",
  },
  boost: {
    label: "Boost",
    what: "One hard problem (a nasty bug, a tricky algorithm): root cause first, every step proved.",
    effort: () => "high",
    engines: ["critic", "auto-continue", "explore"],
    deny: only("kriya_swarm"),
    guidance: [
      "Work mode: Boost: a hard problem, where being right matters more than speed.",
      "1. Pin the failure first: a failing test or a command whose output shows it. Without one, write it.",
      "2. List two to four hypotheses, ranked by the evidence, and rule them out with cheap checks (grep, code_outline, code_impact, a targeted run) before you change code.",
      "3. Fix the root cause, not the symptom. A fix in one file: edit it directly. Wider than that: kriya_plan, a blueprint per step (approach, exact files and symbols, edge and error cases) and the failing test in done_when.",
      "4. When a step fails, read why before the next attempt; never repeat a failed approach unchanged.",
      "5. Prove it with kriya_verify (or, without one, the command that failed in step 1). Report only what that run proved, and name anything you couldn't verify.",
    ].join("\n"),
  },
  investigate: {
    label: "Investigate",
    what: "Root cause, audits and research: finds out and changes nothing.",
    effort: () => "high",
    engines: [],
    deny: (names) => names.filter((n) => WRITES.test(n)),
    readOnly: true,
    guidance: [
      "Work mode: Investigate: find out and change nothing. No file edits, no plans to build, no commits; the shell is for reading and reproducing only.",
      "- Reproduce a failure before explaining it, when you can: the command and the lines of its output that show it.",
      "- Keep an evidence ledger: every claim with its file:line, or the command and its output.",
      "- Rank your hypotheses; for each one ruled out, say what ruled it out.",
      "End with: the root cause (or the best-supported hypothesis, with how sure you are and why), the evidence, what you couldn't check, and the smallest fix you'd make, as a proposal only.",
    ].join("\n"),
  },
  marathon: {
    label: "Marathon",
    what: "Long builds and migrations: a definition of done, then milestones, each proved.",
    effort: (request) => (effortFor(request) === "high" ? "high" : "medium"),
    engines: ["critic", "milestones", "auto-continue", "explore"],
    deny: only("kriya_swarm"),
    guidance: [
      "Work mode: Marathon: long work, delivered in proved milestones.",
      "1. If the goal leaves open a decision that changes what gets built, ask it once with ask_user_question (at most three questions); otherwise state your assumptions.",
      "2. Write the definition of done as checks a command can run.",
      "3. For multi-part coding use kriya_plan and kriya_step, not todo_write. Plan after required reading. Split by package. Pick roles by product code, even with tests. Leave detail to builders. For more than seven steps split the work with kriya_milestones; each milestone is one bounded kriya_plan whose steps pass the project's check. Finish a milestone before starting the next.",
      "4. Reserve most steps for execution and final verification. After required reading, plan promptly. If capacity is tight, finish and verify a smaller milestone. Report each requested task with its proof or explicitly mark it unresolved.",
    ].join("\n"),
  },
  swarm: {
    label: "Swarm",
    what: "Several independent parts at once, each in its own copy of the project.",
    effort: () => "medium",
    engines: ["critic", "swarm"],
    // The lead coordinates; its parts (and kriya_plan's builders) write. A weak model otherwise writes it all itself
    // Until kriya_swarm has answered, and only where Swarm can run (a git repository), the lead splits:
    // no writing and no kriya_plan (2026-12-16, 9B local model: given both, it wrote the parts itself,
    // then planned them with kriya_plan; neither time did it call kriya_swarm)
    deny: (names, { swarmable = true } = {}) => names.filter((n) => n === "kriya_milestones" || (swarmable && (EDITS.test(n) || SPLIT_ELSEWHERE.includes(n)))),
    guidance: [
      "Work mode: Swarm: you coordinate; builders write.",
      "1. Read only enough to split the work into 2 to 4 parts that touch disjoint files and don't need each other's results.",
      "2. Run them at once with kriya_swarm: each part's task, the exact files or folders it may change, and when it is done.",
      "3. Work that needs a part's result goes after it: a later kriya_swarm or kriya_plan.",
      "4. After kriya_swarm applies the parts, run kriya_verify on the whole project and fix integration failures with kriya_plan. Report only what kriya_verify proved.",
      "Writing, the shell and kriya_plan open only after kriya_swarm has run (kriya_verify runs the check before that). If the work doesn't split into 2 independent parts, say so in one line and stop: the person picks another mode.",
    ].join("\n"),
  },
  lean: {
    label: "Lean",
    what: "The cheapest run: few tools, few steps, short answers.",
    effort: () => "low",
    engines: [],
    lean: true,
    deny: (names) => [...new Set([...leanDeny(names), ...names.filter((n) => n === "kriya_milestones" || n === "kriya_swarm")])],
    guidance:
      "Work mode: Lean: the cheapest correct run. Do only what was asked; batch independent reads in one step; read only the lines you need; no optional reviews or extra checks beyond kriya_verify at the end. Keep messages short.",
  },
})

export const WORK_NAMES = Object.freeze(Object.keys(WORK_MODES))

// Harness 3.0 Kriya modes (HX3, src/mode-catalog.js): the nine new modes, shaped like the six above, reached
// only with KRIYA_MODES3=on (and work modes on); off, every function below behaves exactly as in 2.6.0
export const modes3On = (env = process.env) => workModesOn(env) && env.KRIYA_MODES3 === "on"
// Every write, Investigate's list plus the pull-request and deploy tools it predates
const READ_ONLY_DENY = (names) => names.filter((n) => WRITES.test(n) || /^(pr_create|deploy_)/.test(n))
export const NEW_MODES = Object.freeze(
  Object.fromEntries(
    Object.entries(MODE_CATALOG).map(([name, mode]) => [
      name,
      Object.freeze({ ...mode, effort: () => mode.effort, deny: mode.hide === HIDE.writes ? READ_ONLY_DENY : mode.hide === HIDE.none ? () => [] : only(...mode.hide) }),
    ]),
  ),
)
// Harness 3.0 custom modes (HX5, src/custom-modes.js; part of modes3): each session's own
// modes, read once when its lead first asks (session start) and kept for the session, never re-read mid-turn
export const customModesOn = (env = process.env) => modes3On(env) && mergedOn("KRIYA_CUSTOM_MODES", env)
const builtIn = (name) => WORK_MODES[name] ?? (Object.hasOwn(NEW_MODES, name) ? NEW_MODES[name] : undefined)
const sessionModes = new Map()
/** The session's custom modes and what was refused, loaded at its start; undefined when off */
export function customModes(agent, env = process.env) {
  const id = agent?.session?.id
  if (!customModesOn(env) || typeof id !== "string") return undefined
  if (!sessionModes.has(id)) {
    sessionModes.set(id, loadCustomModes(agent.session.header?.cwd ?? process.cwd(), builtIn, { reserved: RESERVED_COMMANDS }))
    if (sessionModes.size > 200) sessionModes.delete(sessionModes.keys().next().value)
  }
  return sessionModes.get(id)
}
/** Personal custom modes only, for the picker before a session exists: its folder (and so its project modes) isn't known yet */
export const launchModes = (env = process.env) => (customModesOn(env) ? loadCustomModes(undefined, builtIn, { reserved: RESERVED_COMMANDS }) : undefined)

/** A mode by name: the six always, the nine only with modes3, the session's own with custom-modes */
export const modeOf = (name, env = process.env, agent) => WORK_MODES[name] ?? (modes3On(env) && Object.hasOwn(NEW_MODES, name) ? NEW_MODES[name] : agent && Object.hasOwn(customModes(agent, env)?.modes ?? {}, name) ? customModes(agent, env).modes[name] : undefined)
/** The mode names this process offers (and, given its lead, the session's own) */
export const workNames = (env = process.env, agent) => [...(modes3On(env) ? [...WORK_NAMES, ...CATALOG_NAMES] : WORK_NAMES), ...Object.keys((agent && customModes(agent, env)?.modes) ?? {})]
/** Whether a mode changes nothing (kriya run then defaults to Read only) */
export const readOnlyWork = (name, env = process.env) => modeOf(name, env)?.readOnly === true

/** The tools a mode is built on; lean (a local model) hides them, except in the mode that needs them */
export const MODE_TOOLS = Object.freeze({ swarm: ["kriya_swarm"], marathon: ["kriya_milestones"] })
export const ALL_MODE_TOOLS = Object.freeze([...new Set(Object.values(MODE_TOOLS).flat())])

/** For a lean agent: the mode tools this turn's mode doesn't need (hidden per message, never at creation) */
export function leanModeDeny(agent, names, env = process.env) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  const needs = MODE_TOOLS[mode] ?? []
  return names.filter((n) => ALL_MODE_TOOLS.includes(n) && !needs.includes(n))
}

/** The tools of `names` a mode's guidance tells the agent to use: never hidden as heavy (src/lean.js) */
export const modeNeeds = (mode, names, env = process.env, agent) => {
  const guidance = modeOf(mode, env, agent)?.guidance ?? ""
  return names.filter((n) => n.includes("_") && guidance.includes(n))
}

/** At creation, lean leaves the mode tools to the per-message mask when work modes are on */
export const leanKeepsForModes = (names, env = process.env) => (workModesOn(env) ? names.filter((n) => !ALL_MODE_TOOLS.includes(n)) : names)
// Never picked by code: Swarm starts processes, Lean is already automatic on a local model
const PICKABLE = new Set(["quick", "boost", "investigate", "marathon"])

export class WorkError extends Error {}

/** `--work <mode>`: a mode name or auto; throws WorkError for anything else */
export function parseWork(value, env = process.env) {
  if (value === undefined) return undefined
  if (value === "auto" || workNames(env).includes(value)) return value
  // A Kriya mode named without the switch: say how to get it rather than "no such mode"
  if (CATALOG_NAMES.includes(value)) throw new WorkError(`--work ${value} is a Kriya mode: add --modes3 (beta) to use it.`)
  throw new WorkError(`--work takes one of: auto, ${workNames(env).join(", ")}.`)
}

const CHANGE = /\b(fix\w*|implement\w*|add\w*|build\w*|creat\w*|chang\w*|updat\w*|refactor\w*|writ\w*|make|remov\w*|delet\w*|migrat\w*|rewrit\w*|replac\w*|rename\w*|upgrad\w*|install\w*|set ?up|ship\w*|deploy\w*|convert\w*|port\w*|optimi[sz]\w*|improv\w*|speed up|debug\w*|resolv\w*|patch\w*|correct\w*)\b/i
const ASK = /^\s*(why|what|how|where|which|who|when|is|are|does|do|can|could|should|explain|investigate|diagnose|audit|review|analy[sz]e|find out|figure out|look into|tell me)\b/i
const RESEARCH = /\b(root cause|investigat\w*|diagnos\w*|audit\w*|explain why|why does|why is|find out|figure out|look into|trace where|what causes)\b/i
const BIG = /\b(end[- ]to[- ]end|from scratch|complete (?:app|application|product|system|platform|backend|frontend|website|site)|full[- ]stack|entire|whole (?:app|application|product|system|codebase|project)|production[- ]level|production[- ]ready|multi[- ]day|migrat\w* (?:the|all|every|from)|every (?:module|service|page|screen|endpoint))\b/i
const HARD =
  /\b(architect\w*|system design|security|vulnerab\w*|race condition\w*|concurren\w*|deadlock\w*|memory leak\w*|leak\w*|flaky|intermittent\w*|heisenbug|segfault\w*|crash\w*|corrupt\w*|hang\w*|regression\w*|root cause|algorithm\w*|optimi[sz]\w*|performance|bottleneck\w*|proof|prove|invariant\w*|edge case\w*|off[- ]by[- ]one)\b/i

/** A short reply that only says to carry on */
const GO_ON = /^\s*(?:ok(?:ay)?|yes|yep|yeah|sure|go(?: ahead| on)?|continue|proceed|carry on|keep going|next|do it|please do|approved?|looks good|lgtm|sounds good|y)\b[\s\S]{0,80}$/i

/** Lines that read as a list item (numbered or bulleted) */
const listItems = (text) => (String(text).match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gm) ?? []).length

function roadmapBuild(text) {
  // A named set of deliverables or a numbered implementation plan.
  // Commands like "pnpm build" in the verification section are not requests.
  const plain = text.replace(/[*_`]/g, "").trim()
  if (/^\s*(?:please )?(?:review|explain|investigate|audit|why|how|(?:write|add|implement|fix|repair) (?:the |more )?(?:(?:integration|unit|acceptance|e2e|regression) )?tests?)\b/i.test(plain)) return false
  if (/\b(?:execute|complete|implement|finish|build)\s+(?:the |next )*(?:[2-9]\d*|1\d+|two|three|four|five|multiple|several) (?:roadmap )?tasks\b/i.test(plain)) return true
  const ids = new Set((plain.match(/\bP\d+-T\d+\b/gi) ?? []).map(id => id.toUpperCase()))
  const actions = plain.match(/^\s*(?:[-•]|\d+[.)])\s+(?:implement|build|add|wire|finish|create|update|fix)\b/gim) ?? []
  return (ids.size > 1 || actions.length >= 2) && /\b(?:implement|finish|execute|complete|resume)\b|^(?:please )?build\b/i.test(plain)
}

/**
 * The mode for one request, by code. Deterministic: the same text gives the same mode.
 * @returns {"quick" | "boost" | "investigate" | "marathon"}
 */
export function pickWork(request) {
  const text = String(request ?? "").trim()
  if (!text) return "quick"
  if (roadmapBuild(text)) return "marathon"
  const changes = CHANGE.test(text)
  if (!changes && (RESEARCH.test(text) || (ASK.test(text) && HARD.test(text)))) return "investigate"
  if (changes && (BIG.test(text) || text.length > 1500 || listItems(text) >= 5)) return "marathon"
  if (HARD.test(text)) return changes ? "boost" : "investigate"
  return "quick"
}

// Per agent: the mode the person chose for the session (sticky) and the one this turn runs in
const chosen = new WeakMap()
const current = new WeakMap()

/** The person's choice from a command: a mode name, or "auto" to let code pick again */
export function chooseWork(agent, mode, env = process.env) {
  if (!agent) return
  if (mode === "auto") chosen.delete(agent)
  else if (workNames(env, agent).includes(mode)) chosen.set(agent, mode)
  if (modes3On(env)) remember(agent)
}

// With modes3: each session's lead, so the mode chip (plugins/work) can show its mode by session id
const bySession = new Map()
function remember(agent) {
  const id = agent?.session?.id
  if (typeof id !== "string") return
  bySession.delete(id)
  bySession.set(id, agent)
  if (bySession.size > 200) bySession.delete(bySession.keys().next().value)
}

/** The session's lead, as the mode chip knows it (custom modes are the lead's) */
export const sessionLead = (sessionId) => bySession.get(sessionId)

/** The mode chip's state for a session: the person's choice and the mode of its latest message */
export function workState(sessionId) {
  const agent = bySession.get(sessionId)
  return { chosen: agent ? (chosen.get(agent) ?? "auto") : "auto", mode: agent ? current.get(agent)?.mode : undefined }
}

/** The session's chosen mode, or undefined when left to code */
export const chosenWork = (agent) => (agent ? chosen.get(agent) : undefined)

/**
 * Sets and returns the mode for the agent's newest message: the person's command, else the
 * launch default (KRIYA_WORK), else code's pick. Swarm and Lean only when someone chose them.
 */
export function workForMessage(agent, text, env = process.env) {
  const launch = env.KRIYA_WORK
  // A go-ahead ("ok, continue") carries on the task in hand: it keeps that task's mode unless it asks for more
  const before = agent ? current.get(agent)?.mode : undefined
  // A test signal can come from the verification checklist of a larger build.
  // Keep explicit read-only and other specialized intents ahead of that fallback.
  const specialized = modes3On(env) && pickWork3(text)
  const picked = specialized === "test" && roadmapBuild(String(text ?? "")) ? "marathon" : specialized || pickWork(text)
  // A custom command's mode holds for its own message only (MODES §8)
  const once = agent ? oneMessage.get(agent) : undefined
  if (once) oneMessage.delete(agent)
  const mode = once ?? chosen.get(agent) ?? (workNames(env, agent).includes(launch) ? launch : picked === "quick" && before && GO_ON.test(String(text ?? "")) ? before : picked)
  if (agent) current.set(agent, { mode, request: String(text ?? "") })
  if (modes3On(env)) remember(agent)
  return mode
}

const oneMessage = new WeakMap()
/** The mode for the agent's next message only (a custom command's `mode:`), then back to the session's choice */
export function nextWork(agent, mode, env = process.env) {
  if (agent && workNames(env, agent).includes(mode)) oneMessage.set(agent, mode)
}

/** The mode the agent's current turn runs in; undefined before any message, or for builders and helpers */
export const workOf = (agent) => (agent ? current.get(agent)?.mode : undefined)

/** The person's message the agent's current turn answers; "" before any */
export const requestOf = (agent) => (agent ? current.get(agent)?.request : undefined) ?? ""

/**
 * Whether an engine runs for this agent's turn. With work modes off, or an agent with no mode
 * (a builder, a helper, a session before its first message), everything stays as before: true.
 */
export function workAllows(agent, engine, env = process.env) {
  if (!workModesOn(env)) return true
  const mode = workOf(agent)
  return mode === undefined || (modeOf(mode, env, agent)?.engines.includes(engine) ?? true)
}

/** The tools this turn's mode hides, from the names the agent has */
export function workDeny(agent, names, env = process.env, where = {}) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  const deny = mode ? (modeOf(mode, env, agent)?.deny(names, where) ?? []) : []
  const text = current.get(agent)?.request ?? ""
  const multiPart = roadmapBuild(text) || (CHANGE.test(text) && (listItems(text) >= 2 || BIG.test(text)))
  if (modes3On(env) && ["marathon", "boost"].includes(mode) && multiPart &&
      ["todo_write", "kriya_plan", "kriya_step"].every(n => names.includes(n) && !deny.includes(n)))
    return [...deny, "todo_write"]
  return deny
}

/** The mode's effort for this turn, when the person picked none; undefined to leave it to the caller */
export function workEffort(agent, env = process.env) {
  if (!workModesOn(env)) return undefined
  const turn = agent ? current.get(agent) : undefined
  if (!turn) return undefined
  const effort = modeOf(turn.mode, env, agent)?.effort(turn.request)
  return LEVELS.includes(effort) ? effort : undefined
}

// Swarm v2 (HX8) can order its parts, so the lead no longer has to leave out work that needs another part's result
const SWARM2_GUIDANCE = WORK_MODES.swarm.guidance
  .replace(/^1\..*$/m, "1. Read only enough to split the work into 2 to 4 parts. Parts that run at once touch disjoint files; put shared pieces (a type, a schema, a helper) in a first part.")
  .replace(/^3\..*$/m, "3. A part that needs another's result names it in after and starts from the project as that part left it. A failed part is retried once; what still failed goes to a later kriya_swarm or kriya_plan.")

/** The guidance section for the agent's current mode; "" with none */
// Advisory only. Spend at most a quarter of a bounded turn on pre-plan discovery.
export function planningCapacity({ mode, request, planned, steps, maxSteps }) {
  if (mode !== "marathon" || planned || !Number.isInteger(maxSteps) || maxSteps < 12 ||
      steps < Math.ceil(maxSteps / 4) || !/\b(?:and|then|phases|milestones|migration|multi-part)\b|\n\s*[-*\d]/i.test(request)) return
  return { prePlanSteps: steps, remaining: Math.max(0, maxSteps - steps), finalVerification: 2 }
}

export function workGuidance(agent, env = process.env) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  if (mode === "swarm" && env.KRIYA_SWARM2 === "on") return SWARM2_GUIDANCE
  return mode ? (modeOf(mode, env, agent)?.guidance ?? "") : ""
}

/** The reply to `/work` and to a mode command */
export function workSummary(agent, note = "", env = process.env) {
  const mode = chosen.get(agent)
  // With modes3, grouped as the mode picker groups them (UX_SPEC §3)
  const rows = modes3On(env)
    ? MODE_GROUPS.flatMap(([group, names]) => [`${group}:`, ...names.map((name) => `  /${name.padEnd(12)}${modeOf(name, env).what}`)])
    : WORK_NAMES.map((name) => `/${name.padEnd(12)}${WORK_MODES[name].what}`)
  return [
    note,
    mode ? `Work mode: ${modeOf(mode, env, agent).label} (until /work auto or another mode).` : "Work mode: auto (Kriya picks per message, by code).",
    "",
    ...rows,
    ...Object.entries(customModes(agent, env)?.modes ?? {}).map(([id, m], i) => `${i ? "" : "Yours:\n"}  /work ${id.padEnd(6)}${m.what}`),
    `/work auto   Let Kriya pick per message again.`,
  ]
    .filter((line, i) => i > 0 || line)
    .join("\n")
}

/**
 * The turn-end verification policy for the agent's current turn (MODES §4): the nine new modes' own,
 * and, with verify-at-end, `required` for the five existing modes that may write. Off: undefined.
 * @returns {{ mode: string, verify: "none" | "findings" | "required", contract: string, paths?: string[], exit?: string[] } | undefined}
 */
export function workPolicy(agent, env = process.env) {
  if (!workModesOn(env)) return undefined
  const mode = workOf(agent)
  if (!mode) return undefined
  if (modes3On(env) && Object.hasOwn(NEW_MODES, mode)) return { mode, verify: NEW_MODES[mode].verify, contract: NEW_MODES[mode].contract, ...(NEW_MODES[mode].exit && { exit: [...NEW_MODES[mode].exit] }) }
  const custom = !WORK_MODES[mode] && modeOf(mode, env, agent)
  if (custom?.custom) return custom.verify === "none" && !custom.paths.length && !custom.exit.length ? undefined : { mode, verify: custom.verify, contract: custom.contract, paths: custom.paths, ...(custom.exit.length && { exit: [...custom.exit] }) }
  if (env.KRIYA_VERIFY_AT_END === "on" && WORK_MODES[mode] && !WORK_MODES[mode].readOnly) return { mode, verify: "required", contract: "none" }
  return undefined
}

/** Tests */
export const _resetWork = (agent) => {
  chosen.delete(agent)
  current.delete(agent)
}
