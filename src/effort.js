// Effort levels (owner, 2026-12-05: "like Claude Code: low, medium, high, extra"). A model that
// reasons offers them in DSH's picker (the kriya route declares them per model, bundle/cordis.patch.yml,
// for the ids the launcher lists in KRIYA_EFFORT_MODELS). When the person leaves the choice open,
// Kriya picks one per request from the request itself, by code: low for a short question, medium
// by default, high for design, security or hard debugging. Extra (xhigh) is never picked for them.
// A choice the person made always wins.

import { classify } from "./intent.js"
import { workEffort } from "./work.js"

export const LEVELS = Object.freeze(["low", "medium", "high", "xhigh"])
export const DEFAULT_EFFORT = "medium"

// Work that rewards thinking longer
const HARD =
  /\b(architect\w*|design (?:the|a|an)\b|system design|security|vulnerab\w*|threat model\w*|race condition\w*|concurren\w*|deadlock\w*|memory leak\w*|root cause|algorithm\w*|optimi[sz]\w*|performance|prove|proof|migrat\w*|refactor (?:the|all|every)\b|across the (?:codebase|repo\w*|project)|end[- ]to[- ]end|production[- ]level|from scratch)\b/i
const SMALL_INTENTS = new Set(["explain", "git"])

/** The latest thing the person said, from DSH's GenerateOptions.messages */
export function lastRequest(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== "user" || m?.source?.kind === "agent-instructions") continue
    const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b) => (b?.type === "text" ? (b.text ?? "") : "")).join(" ") : ""
    if (text.trim()) return text
  }
  return ""
}

/** low, medium or high for one request, by code */
export function effortFor(request) {
  const text = String(request ?? "").trim()
  if (!text) return DEFAULT_EFFORT
  if (HARD.test(text) || text.length > 1500) return "high"
  const intents = classify(text).map((i) => i.id)
  if (text.length <= 240 && intents.every((id) => SMALL_INTENTS.has(id))) return "low"
  return DEFAULT_EFFORT
}

/** The picker ids that offer effort levels (set by the launcher only) */
export const effortModels = (env = process.env) =>
  String(env.KRIYA_EFFORT_MODELS ?? "")
    .split(",")
    .filter(Boolean)

// Per agent, in memory: the latest request seen, and the effort the person last picked (scanned once)
const said = new Map()
const picks = new Map()
const MAX_AGENTS = 500
const remember = (map, id, value) => {
  map.delete(id)
  map.set(id, value)
  if (map.size > MAX_AGENTS) map.delete(map.keys().next().value)
}

/** agent/pre-step listener: notes the request that opens each turn */
export function noteRequest({ agent, messages, step }, next) {
  if (step === 1 && agent?.id !== undefined) {
    const text = lastRequest(messages)
    if (text) remember(said, String(agent.id), text)
  }
  return next()
}

/**
 * The effort the person picked for this session, from the picker's durable `model/selection`
 * events (DSH's session controller records one per pick); undefined when the latest pick left it open
 */
export function personsEffort(agent) {
  const session = agent?.session
  const id = String(agent?.id)
  const p = picks.get(id) ?? { seen: 0, effort: undefined }
  const end = Number(session?.seq ?? 0)
  for (let seq = p.seen; seq < end; seq++) {
    const event = session.eventAt(seq)
    if (event?.type === "model/selection") p.effort = event.data?.reasoningEffort
  }
  p.seen = end
  remember(picks, id, p)
  return p.effort
}

/**
 * agent/request listener (DSH's documented seam for the request's route and effort). Registered
 * at startup, before any agent exists, so it runs outside DSH's per-agent selection listener and
 * sees its result. Fills in an effort only where the model offers them and the person chose none:
 * not at launch (the agent's own option, from their saved default) and not in the picker.
 */
export function autoEffort(env = process.env) {
  return async function ({ agent }, next) {
    const config = await next()
    if (!agent || !config || !effortModels(env).includes(config.model)) return config
    try {
      if (agent.options?.reasoningEffort !== undefined || personsEffort(agent) !== undefined) return config
    } catch {
      return config
    }
    // A work mode (src/work.js) sets the turn's effort; else one from the request
    return { ...config, reasoningEffort: workEffort(agent, env) ?? effortFor(said.get(String(agent.id))) }
  }
}

/** Tests */
export const _resetEffort = () => {
  said.clear()
  picks.clear()
}
