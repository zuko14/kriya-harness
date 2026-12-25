// Harness 2.0 W2, the orchestra (Kriya-Tavi docs/kriya-harness/upgrade_2.0/
// ORCHESTRA.md, ARCHITECTURE.md §5): the session runs on the owner's head
// level; a step's builders run on the worker level and the head takes over
// after `escalateAfter` failed attempts, or when the worker is stuck, inside
// the existing 4 attempts. Pure: code decides, from recorded failure classes
// and signatures, never from model text. Off unless kriya was started with
// --orchestra (KRIYA_ORCHESTRA=on) and Kriya offered both levels (GET /models
// `orchestra`); otherwise every builder runs on the session's own level, as before.

import { LOCAL_WORKER } from "./local-model.js"

export const DEFAULT_ESCALATE_AFTER = 2

/** The head and worker levels for this process, or undefined: only aliases the plan allows, never from the shell alone. */
export function orchestraFromEnv(env = process.env) {
  if (env.KRIYA_ORCHESTRA !== "on" || env.KRIYA_LOOP !== "on") return undefined
  const allowed = String(env.KRIYA_ALLOWED_TIERS ?? "").split(",").filter(Boolean)
  const head = env.KRIYA_ORCHESTRA_HEAD
  const worker = env.KRIYA_ORCHESTRA_WORKER
  // S-1: the local worker (src/local-model.js), only when the launcher found its server
  const local = worker === LOCAL_WORKER && Boolean(env.KRIYA_LOCAL_MODEL_ID)
  // Own models (src/own-models.js): the person's own, as the launcher listed them
  const own = String(env.KRIYA_OWN_MODEL_IDS ?? "").split(",").filter(Boolean)
  const level = (id) => allowed.includes(id) || own.includes(id)
  if (!head || !worker || head === worker || !level(head) || !(local || level(worker))) return undefined
  // Cascade's third level, only one the plan or the person allows, never the local model or a repeat
  const coder = env.KRIYA_ORCHESTRA_CODER
  if (
    coder &&
    coder !== head &&
    coder !== worker &&
    coder !== LOCAL_WORKER &&
    level(coder)
  )
    return { head, worker, coder }
  return { head, worker }
}

// Failures a weaker model must not be given a second try at: it changed what
// another role owns, weakened the tests, broke a contract or an interface
// others call, or tripped a hard security gate
export const CRITICAL_KINDS = Object.freeze(["contract changed", "tests changed"])
export const CRITICAL_GATES = Object.freeze(["G-SAST", "G-SECRETS", "G-TENANT", "G-CONTRACT", "G-API"])
// The diff review's own words for an interface its callers can no longer use (src/sentinel.js)
const BROKEN_INTERFACE = /\[(?:removed export|broken signature)\]/

/** Whether a recorded failure is critical: its class, a failed gate id, or a finding of Kriya's own diff review, from the ledger. */
export const criticalFailure = (previous) =>
  CRITICAL_KINDS.includes(previous?.kind) || (previous?.gates ?? []).some((g) => CRITICAL_GATES.includes(g)) || (previous?.kind === "regression hazard" && BROKEN_INTERFACE.test(previous.output ?? ""))

/**
 * Whether a failure is one no stronger model can fix (HXD-39), so the head is never spent on it: the machine
 * ("environment"), a check that gave both answers on the same files (H4-32), or a builder that changed nothing because
 * its command is the person's alone (H4-09). A critical failure is the work's own, flaky check or not; and an sdet
 * step's work is the flaky test itself (as is G-FLAKE's own failure, which only those steps have).
 * @param {{ kind?: string, gates?: string[], output?: string, flaky?: boolean, personOnly?: boolean } | undefined} previous
 * @param {string} [role] the step's
 */
export const headCantHelp = (previous, role) => previous?.kind === "environment" || (!criticalFailure(previous) && ((previous?.flaky === true && role !== "sdet") || previous?.personOnly === true))

/** A step that writes contracts (.kriya/contracts/) designs for every later step: the head builds it. */
export const architectStep = (step) => step?.role === "architect" || (step?.files ?? []).some((f) => /^(?:\.\/)?\.kriya\/contracts\//.test(String(f).replace(/\\/g, "/")))

const bounded = (e) => Number.isInteger(e) && e >= 0 && e <= 4

/**
 * The level for attempt `attempt` (1-based) of a step. Code decides, from the plan and the ledger.
 *   head   from attempt 1 for architect steps (they write contracts) and spec-test steps,
 *   head   when attempt > E, where E is the profile's escalateAfter (KRHE) if set, else the
 *          step's cartridge's, else DEFAULT_ESCALATE_AFTER,
 *   head   when `force` (the loop guard would stall a worker; ARCHITECTURE §5),
 *   head   right after a critical failure (criticalFailure: contracts, tests, security gates, a broken interface),
 *   head   when the worker is stuck: the last two failures had the same signature,
 *   worker otherwise, and always after an `environment` failure (a stronger model can't
 *          install a tool or fix a machine),
 *   the step's own first level after any other failure the head can't help with (headCantHelp), whatever the attempt.
 * @param {{ orchestra?: { head: string, worker: string }, attempt: number, previous?: { kind?: string, sig?: string, gates?: string[] }, earlier?: { sig?: string }, force?: boolean, escalateAfter?: number, cartridgeEscalate?: number, role?: string, specTests?: boolean, architect?: boolean }} input
 */
export function tierFor({ orchestra, attempt, previous, earlier, force = false, escalateAfter, cartridgeEscalate, role, specTests = false, architect = false }) {
  if (!orchestra) return undefined
  if (previous?.kind === "environment") return orchestra.worker
  const heads = role === "architect" || architect || specTests
  if (headCantHelp(previous, role)) return heads ? orchestra.head : orchestra.worker
  const after = heads ? 0 : escalateAfter !== undefined ? (bounded(escalateAfter) ? escalateAfter : DEFAULT_ESCALATE_AFTER) : bounded(cartridgeEscalate) ? cartridgeEscalate : DEFAULT_ESCALATE_AFTER
  if (force || attempt > after) return orchestra.head
  if (criticalFailure(previous)) return orchestra.head
  if (previous?.sig && earlier?.sig === previous.sig) return orchestra.head
  return orchestra.worker
}

/** KRHE's escalateAfter (W10): a profile pins it with KRIYA_ESCALATE_AFTER, 0 to 4; anything else leaves the default. */
export function escalateAfterFromEnv(env = process.env) {
  return /^[0-4]$/.test(env.KRIYA_ESCALATE_AFTER ?? "") ? Number(env.KRIYA_ESCALATE_AFTER) : undefined
}

/**
 * Harness 2.0: whether a session runs split (head and worker). With the
 * picker's Orchestration choice offered (`pick`), only a session whose model
 * is that choice; without it, every session (the earlier behaviour).
 */
export const sessionOrchestrated = (levels, pick, model) => Boolean(levels) && (!pick || model === pick)

/* ───────────────────────────── A rate-limited worker (R4-01) ───────────────────────────── */

// How long a model whose provider kept answering "rate limited" gets no new step
export const LIMITED_MS = 10 * 60_000

/** The models that ran out of retries on a rate limit, each until LIMITED_MS has passed */
export function limitedModels({ now = Date.now, ms = LIMITED_MS } = {}) {
  const until = new Map()
  return {
    note: (model) => void until.set(model, now() + ms),
    has: (model) => (until.get(model) ?? 0) > now(),
  }
}

/**
 * agent/request-error (waterfall), ahead of DSH's own retries: a step's builder on a rate-limited model gives up
 * sooner, so the head can build. The relay (src/gateway-proxy.js) has already asked `relayed` models again five
 * times, and DSH would repeat that whole round five more times. A builder that has work in progress gets one more
 * round for the step it is on. Everything else (the head, Kriya's levels, other errors) keeps DSH's retries.
 * @param {{ builder: (agent: any) => { tier?: string, limitedStep?: number } | undefined, head?: string, relayed: string[], limited: ReturnType<typeof limitedModels> }} host
 */
export function workerRateLimit({ builder, head, relayed, limited }) {
  return async ({ agent, step, failure, signal }, next) => {
    const live = builder(agent)
    if (failure?.code !== "RATE_LIMIT" || !live?.tier || live.tier === head) return next()
    if (relayed.includes(live.tier) && step > 1 && live.limitedStep !== step) {
      live.limitedStep = step
      return next()
    }
    const action = relayed.includes(live.tier) ? undefined : await next()
    if (!action && !signal?.aborted) limited.note(live.tier)
    return action
  }
}

/* ───────────────────────────── Cascade (2026-12-05) ───────────────────────────── */

// Cascade (owner's spec, 2026-12-05; Kriya-Tavi upgrade_2.0/ORCHESTRA.md §8): three levels, each doing
// what it is best at. The head (a frontier model) designs: architecture, contracts, UI and visual
// systems, spec tests, and every escalation. The coder (a fast, cheap coding model) builds each step.
// The worker (usually this computer's model, $0) scouts: read-only research and lookups. Code picks
// the level from the plan and the ledger; a model never does.
export const CASCADE_ALIAS = "cascade"

// Roles whose work sets the design every later step follows: the head from the first attempt
export const DESIGN_ROLES = Object.freeze([
  "architect",
  "designer",
  "graphics",
])
// Roles where one wrong attempt is costly: the head after one failure on the coder, not two
export const STRICT_ROLES = Object.freeze([
  "security",
  "database",
  "systems",
  "cloud",
])
// A read-only step: research, inspect, find. It changes no file, so the free level can do it
const SCOUT_TITLE =
  /^\s*(research|investigate|inspect|explore|survey|find|locate|map|audit|list|read|look up|analy[sz]e)\b/i
export const scoutStep = (step) =>
  step?.role === "scout" ||
  step?.role === "research" ||
  (SCOUT_TITLE.test(String(step?.title ?? "")) &&
    !(step?.files ?? []).length &&
    !step?.specTests)

/** E(role): attempts on the coder before the head takes over; the profile's, else the cartridge's, else by role */
export function coderAttempts({ role, escalateAfter, cartridgeEscalate }) {
  if (escalateAfter !== undefined)
    return bounded(escalateAfter) ? escalateAfter : DEFAULT_ESCALATE_AFTER
  if (bounded(cartridgeEscalate)) return cartridgeEscalate
  return STRICT_ROLES.includes(role) ? 1 : DEFAULT_ESCALATE_AFTER
}

/**
 * The level for attempt `attempt` (1-based) of a step in a Cascade session. Code decides.
 *   coder  after an `environment` failure (no stronger model fixes a machine; the head is never spent on it),
 *          and after any other failure the head can't help with (headCantHelp), but on a design step,
 *   worker for a scout step (read-only research), first try only; the coder after that,
 *   head   from attempt 1 for architect, designer, graphics and spec-test steps (and steps writing contracts),
 *   head   when attempt > E(role), on `force` (stuck), right after a critical failure, or on the same failure twice,
 *   coder  otherwise: every implementation role builds on the coder.
 * @param {{ orchestra?: { head: string, worker: string, coder?: string }, attempt: number, previous?: { kind?: string, sig?: string, gates?: string[] }, earlier?: { sig?: string }, force?: boolean, escalateAfter?: number, cartridgeEscalate?: number, step?: any, architect?: boolean }} input
 */
export function cascadeTierFor({
  orchestra,
  attempt,
  previous,
  earlier,
  force = false,
  escalateAfter,
  cartridgeEscalate,
  step,
  architect = false,
}) {
  if (!orchestra?.coder)
    return tierFor({
      orchestra,
      attempt,
      previous,
      earlier,
      force,
      escalateAfter,
      cartridgeEscalate,
      role: step?.role,
      specTests: Boolean(step?.specTests),
      architect,
    })
  const { head, coder, worker } = orchestra
  if (previous?.kind === "environment") return coder
  if (scoutStep(step) && attempt === 1 && !force) return worker
  if (DESIGN_ROLES.includes(step?.role) || architect || step?.specTests)
    return head
  if (headCantHelp(previous, step?.role)) return coder
  if (
    force ||
    attempt >
      coderAttempts({ role: step?.role, escalateAfter, cartridgeEscalate })
  )
    return head
  if (criticalFailure(previous)) return head
  if (previous?.sig && earlier?.sig === previous.sig) return head
  return coder
}

/** Which level reviews a passing step in Cascade: the head for design steps and the plan's last step, else the coder; never the scout */
export const criticTier = (orchestra, step, last) =>
  !orchestra?.coder
    ? orchestra?.head
    : DESIGN_ROLES.includes(step?.role) || architectStep(step) || last
      ? orchestra.head
      : orchestra.coder

/**
 * A model's short name for the picker (owner, 2026-12-05: names were too long): no provider prefix
 * ("OpenRouter · ", "Local · "), no tier suffix, no vendor path, no ":free"
 */
export function shortName(name) {
  const plain = String(name ?? "")
    .replace(/ · (budget|balanced|escalation)$/, "")
    .replace(/^[A-Z][\w ]{0,20} · /, "")
  return (plain.split("/").pop() || plain).replace(/:free$/, "").slice(0, 28)
}

/** The picker's name for Cascade: the model that designs, then the one that codes */
export function cascadeName(orchestra, names = {}) {
  const short = (id) => shortName(names[id] ?? `Kriya ${id}`)
  return `Cascade · ${short(orchestra.head)} + ${short(orchestra.coder)}`.slice(0, 64)
}

/** A level's word for the ledger and the Run strip */
export const levelOf = (orchestra, tier) =>
  !tier || !orchestra
    ? undefined
    : tier === orchestra.head
      ? "head"
      : tier === orchestra.coder
        ? "coder"
        : "worker"
