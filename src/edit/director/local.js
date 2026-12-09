// The Editing Studio without Kriya (Standalone Mode): when this computer is signed out or
// Kriya can't be reached (a network error, a timeout, a 5xx such as a suspended host), the
// Director's slots go to the person's own models (~/.kriya/own-models.json, the keys they
// saved in Settings → Models or the Developer tab) or a local OpenAI-compatible server
// (Ollama, LM Studio, vLLM). A Kriya that answers and refuses (401, 403, 426) is never
// worked around: those callers fail closed as before. Keys stay in the Edit Host's memory
// and go only to their own provider, never to Kriya, a log or the Studio.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { KriyaError } from "../../api.js"
import { findLocalModel } from "../../local-model.js"
import { ownFile, PROVIDERS, providerUrl, readOwn } from "../../own-models.js"
import { kriyaHome } from "../../paths.js"

/*
 * The Director's own choice (the Studio's "Director" picker), kept apart from the harness's
 * orchestration so choosing here never changes how Kriya Harness codes: which of the person's
 * models plans (head) and which does the small steps (worker), and how much intelligence to spend.
 *   fast:     the worker answers every step; cheapest, quickest
 *   balanced: the head plans and repairs, the worker does the small steps (the default)
 *   max:      the head answers every step and is asked to reason harder; frontier cuts, frontier spend
 * own: the person's model answers even while Kriya is connected (their key, their spend).
 * No key is ever in this file: only model ids from own-models.json, or "local".
 */
export const LEVELS = ["fast", "balanced", "max"]
export const choiceFile = (home = kriyaHome()) => join(home, "edit", "director.json")
const DEFAULT_CHOICE = Object.freeze({ head: null, worker: null, level: "balanced", own: false })

/** The Director's choice as stored, anything malformed read as the default */
export function readChoice(file = choiceFile()) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    const id = (v) => (typeof v === "string" && /^(?:own-\d{1,3}|local)$/.test(v) ? v : null)
    return { head: id(raw.head), worker: id(raw.worker), level: LEVELS.includes(raw.level) ? raw.level : "balanced", own: raw.own === true }
  } catch {
    return { ...DEFAULT_CHOICE }
  }
}

/** Saves the choice after checking each model is one of the person's (or the local server) */
export function saveChoice(next, { file = choiceFile(), own = ownFile() } = {}) {
  const models = readOwn(own).models
  const ok = (v) => v === null || v === undefined || v === "local" || models.some((m) => m.id === v)
  if (!ok(next?.head) || !ok(next?.worker)) throw new KriyaError(400, "bad_choice", "Choose the Director's models from the list.")
  if (next?.head === "local") throw new KriyaError(400, "bad_choice", "The local model is the worker; the head plans the cut, so choose a stronger model for it.")
  if (next?.level !== undefined && !LEVELS.includes(next.level)) throw new KriyaError(400, "bad_choice", "Intelligence is fast, balanced or max.")
  const was = readChoice(file)
  const value = { head: next?.head === undefined ? was.head : next.head ?? null, worker: next?.worker === undefined ? was.worker : next.worker ?? null, level: next?.level ?? was.level, own: next?.own === undefined ? was.own : next.own === true }
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
  renameSync(temp, file)
  return value
}

/** The tier aliases the Director sends (src/launch.js START_TIERS) */
export const EDIT_TIERS = ["balanced", "budget", "escalation"]
// How long a found (or absent) local server, and a Kriya that didn't answer, are believed
const LOCAL_MS = 60_000
export const DOWN_MS = 60_000
const MAX_ERROR = 300

export const NO_MODEL =
  "The Editing Studio has no model to ask: Kriya isn't connected, and no API key or local model is set up. Add a key (OpenRouter, OpenAI, …) in Kriya Harness → Settings → Models, start Ollama or LM Studio, or run kriya login."

/** What only Kriya provides, named where the Studio says why it's off */
export const CLOUD_ONLY = "Stock pictures, definitions, the Media Runtime download and phone orders need Kriya."

const providerName = (id) => (id === "custom" ? "Custom" : PROVIDERS.find((p) => p.id === id)?.name ?? id)

/**
 * The person's own and local models for the Director, and whether Kriya answered lately.
 * @param {{ file?: string, find?: typeof findLocalModel, env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, now?: () => number }} [options]
 */
// The request in decreasing faith in the provider: as sent, without `reasoning`, json_object, no format
const SHAPES = 4
function shaped(body, v) {
  const out = { ...body }
  if (v >= 1) delete out.reasoning
  if (v === 2 && out.response_format?.type === "json_schema") out.response_format = { type: "json_object" }
  if (v >= 3) delete out.response_format
  return out
}
/** Whether the next shape differs from this one for this body (else another try changes nothing) */
const shapeMatters = (body, v) => (v === 0 ? "reasoning" in body || Boolean(body.response_format) : Boolean(body.response_format))

// The choice lives beside the own-models file it names models from (~/.kriya/edit/director.json)
export function localModels({ file, choice = file ? join(dirname(file), "edit", "director.json") : choiceFile(), find = findLocalModel, env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  let probe = null
  let downAt = -Infinity
  const shapes = new Map()
  const local = async () => {
    if (!probe || now() - probe.at > LOCAL_MS) {
      const asked = env.KRIYA_LOCAL_MODEL
      let found = null
      if (asked !== "off") {
        const url = asked && /^https?:\/\//.test(asked) ? asked : undefined
        const answer = await find({ url, name: env.KRIYA_LOCAL_MODEL_NAME || undefined }).catch(() => ({ error: "unreachable" }))
        found = "error" in answer ? null : answer
      }
      probe = { at: now(), value: found }
    }
    return probe.value
  }

  /**
   * Which model answers each tier: the person's orchestration (head for balanced and
   * escalation, worker for budget), else their first own model, with a local server as
   * the budget worker; a local server alone answers everything. {} when there is none.
   */
  const routes = async () => {
    const s = readOwn(file ?? ownFile())
    const own = (id) => {
      const m = s.models.find((x) => x.id === id)
      const url = m && providerUrl(m.provider, s.keys[m.provider])
      return m && url ? { url, model: m.model, key: s.keys[m.provider].key, provider: m.provider, name: `${providerName(m.provider)} · ${m.model}`.slice(0, 80) } : null
    }
    const found = await local()
    const loc = found ? { url: found.url, model: found.model, provider: "local", name: `Local · ${found.model}`.slice(0, 80) } : null
    const pick = (id) => (id === "local" ? loc : own(id))
    // The Studio's own choice first, then the harness's orchestration, then the first model
    const chosen = readChoice(choice)
    const head = (chosen.head && pick(chosen.head)) || (s.orchestra && pick(s.orchestra.head)) || own(s.models[0]?.id) || loc
    if (!head) return {}
    const worker = (chosen.worker && pick(chosen.worker)) || (s.orchestra && pick(s.orchestra.worker)) || loc || head
    if (chosen.level === "fast") return { balanced: worker, escalation: head, budget: worker }
    if (chosen.level === "max") return { balanced: head, escalation: head, budget: head }
    return { balanced: head, escalation: head, budget: worker }
  }

  return {
    routes,
    /** Kriya didn't answer: for DOWN_MS, calls go straight to the person's models instead of waiting on it again */
    markDown: () => (downAt = now()),
    /** The person chose their own model over Kriya's, and has one */
    prefersOwn: () => readChoice(choice).own,
    /** Where the Studio's choice is kept */
    choiceFile: choice,
    isDown: () => now() - downAt < DOWN_MS,
    /**
     * One Director call (an OpenAI-compatible chat completion, as Kriya's gateway takes it) on the
     * model behind its tier; the answer in the same shape Kriya's gateway gives.
     */
    async send(body, signal) {
      const table = await routes()
      const route = table[body?.model] ?? table.balanced
      if (!route) throw new KriyaError(503, "no_model", NO_MODEL)
      // Max intelligence: the model is asked to reason harder, where the call didn't say (a provider that refuses it drops it below)
      if (readChoice(choice).level === "max" && route.provider !== "local" && body && !("reasoning" in body)) body = { ...body, reasoning: { effort: "high" } }
      // Kriya's gateway takes `reasoning` and json_schema formats; a provider may refuse either (400/422, nothing
      // generated, nothing charged), so each is let go in turn, and what this model took is remembered
      const key = `${route.url} ${route.model}`
      let answer
      for (let v = shapes.get(key) ?? 0; ; v++) {
        try {
          answer = await fetchImpl(`${route.url}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json", ...(route.key && { authorization: `Bearer ${route.key}` }) },
            body: JSON.stringify(shaped({ ...body, model: route.model, stream: false }, v)),
            ...(signal && { signal }),
            redirect: "error",
          })
        } catch (error) {
          if (signal?.aborted) throw error
          throw new KriyaError(0, "network", `${route.name} isn't answering (${error?.cause?.code ?? error?.name ?? "network error"}).`)
        }
        if ((answer.status !== 400 && answer.status !== 422) || v >= SHAPES - 1 || !shapeMatters(body, v)) {
          if (answer.ok) shapes.set(key, v)
          break
        }
        await answer.body?.cancel().catch(() => {})
      }
      const text = await answer.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        // A proxy page: said below without its body
      }
      if (!answer.ok) {
        const said = typeof data?.error?.message === "string" ? data.error.message : typeof data?.error === "string" ? data.error : ""
        // A provider may quote what it was sent: never the key
        const clean = (route.key ? said.split(route.key).join("…") : said).slice(0, MAX_ERROR)
        throw new KriyaError(answer.status, answer.status === 401 || answer.status === 403 ? "provider_refused" : "provider_error", `${route.name} answered ${answer.status}${clean ? `: ${clean}` : ""}.`)
      }
      if (!data || !Array.isArray(data.choices)) throw new KriyaError(502, "provider_error", `${route.name} didn't answer with a chat completion.`)
      return data
    },
    /** What the Studio says about where the Director runs (no key, no address) */
    async status(signedIn) {
      const preferred = readChoice(choice).own
      const table = await routes()
      if (signedIn && now() - downAt >= DOWN_MS && !(preferred && table.balanced)) return { mode: "kriya" }
      const reason = signedIn ? (preferred && now() - downAt >= DOWN_MS ? "chosen" : "server_unreachable") : "signed_out"
      const head = table.balanced
      if (!head) return { mode: "none", reason, message: NO_MODEL }
      return { mode: head.provider === "local" ? "local" : "own", reason, label: head.name, level: readChoice(choice).level, ...(table.budget && table.budget !== head ? { worker: table.budget.name } : {}), cloudOnly: CLOUD_ONLY }
    },
  }
}

let shared = null
/** The Edit Host's one instance (its Governor, tiers and features share what Kriya last said) */
export const sharedLocal = () => (shared ??= localModels())
