// Work modes (Kriya-Tavi docs/kriya-harness/WORK_MODES.md): how the agent works on
// one task, apart from what it may do (src/modes.js). Each mode is an effort, the
// Kriya engines that run for it, the tools it doesn't see and a short guidance
// section. Chosen by the person (/boost, --work boost) or, left open, by code from
// the request: never by a model, and no model call. Off unless KRIYA_WORK_MODES=on.

import { effortFor, LEVELS } from "./effort.js"
import { leanDeny } from "./lean.js"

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
      "3. Split the work with kriya_milestones; each milestone is one bounded kriya_plan whose steps pass the project's check. Finish a milestone before starting the next.",
      "4. Report progress only from passed steps, and say what is left.",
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

/** The tools a mode is built on; lean (a local model) hides them, except in the mode that needs them */
export const MODE_TOOLS = Object.freeze({ swarm: ["kriya_swarm"], marathon: ["kriya_milestones"] })
export const ALL_MODE_TOOLS = Object.freeze([...new Set(Object.values(MODE_TOOLS).flat())])

/** For a lean agent: the mode tools this turn's mode doesn't need (hidden per message, never at creation) */
export function leanModeDeny(agent, names, env = process.env) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  const needs = MODE_TOOLS[mode] ?? []
  return names.filter((n) => ALL_MODE_TOOLS.includes(n) && !needs.includes(n))
}

/** At creation, lean leaves the mode tools to the per-message mask when work modes are on */
export const leanKeepsForModes = (names, env = process.env) => (workModesOn(env) ? names.filter((n) => !ALL_MODE_TOOLS.includes(n)) : names)
// Never picked by code: Swarm starts processes, Lean is already automatic on a local model
const PICKABLE = new Set(["quick", "boost", "investigate", "marathon"])

export class WorkError extends Error {}

/** `--work <mode>`: a mode name or auto; throws WorkError for anything else */
export function parseWork(value) {
  if (value === undefined) return undefined
  if (value === "auto" || WORK_NAMES.includes(value)) return value
  throw new WorkError(`--work takes one of: auto, ${WORK_NAMES.join(", ")}.`)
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

/**
 * The mode for one request, by code. Deterministic: the same text gives the same mode.
 * @returns {"quick" | "boost" | "investigate" | "marathon"}
 */
export function pickWork(request) {
  const text = String(request ?? "").trim()
  if (!text) return "quick"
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
export function chooseWork(agent, mode) {
  if (!agent) return
  if (mode === "auto") chosen.delete(agent)
  else if (WORK_NAMES.includes(mode)) chosen.set(agent, mode)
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
  const picked = pickWork(text)
  const mode = chosen.get(agent) ?? (WORK_NAMES.includes(launch) ? launch : picked === "quick" && before && GO_ON.test(String(text ?? "")) ? before : picked)
  if (agent) current.set(agent, { mode, request: String(text ?? "") })
  return mode
}

/** The mode the agent's current turn runs in; undefined before any message, or for builders and helpers */
export const workOf = (agent) => (agent ? current.get(agent)?.mode : undefined)

/**
 * Whether an engine runs for this agent's turn. With work modes off, or an agent with no mode
 * (a builder, a helper, a session before its first message), everything stays as before: true.
 */
export function workAllows(agent, engine, env = process.env) {
  if (!workModesOn(env)) return true
  const mode = workOf(agent)
  return mode === undefined || WORK_MODES[mode].engines.includes(engine)
}

/** The tools this turn's mode hides, from the names the agent has */
export function workDeny(agent, names, env = process.env, where = {}) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  return mode ? WORK_MODES[mode].deny(names, where) : []
}

/** The mode's effort for this turn, when the person picked none; undefined to leave it to the caller */
export function workEffort(agent, env = process.env) {
  if (!workModesOn(env)) return undefined
  const turn = agent ? current.get(agent) : undefined
  if (!turn) return undefined
  const effort = WORK_MODES[turn.mode].effort(turn.request)
  return LEVELS.includes(effort) ? effort : undefined
}

/** The guidance section for the agent's current mode; "" with none */
export function workGuidance(agent, env = process.env) {
  const mode = workModesOn(env) ? workOf(agent) : undefined
  return mode ? WORK_MODES[mode].guidance : ""
}

/** The reply to `/work` and to a mode command */
export function workSummary(agent, note = "") {
  const mode = chosen.get(agent)
  const rows = WORK_NAMES.map((name) => `/${name.padEnd(12)}${WORK_MODES[name].what}`)
  return [
    note,
    mode ? `Work mode: ${WORK_MODES[mode].label} (until /work auto or another mode).` : "Work mode: auto (Kriya picks per message, by code).",
    "",
    ...rows,
    `/work auto   Let Kriya pick per message again.`,
  ]
    .filter((line, i) => i > 0 || line)
    .join("\n")
}

/** Tests */
export const _resetWork = (agent) => {
  chosen.delete(agent)
  current.delete(agent)
}
