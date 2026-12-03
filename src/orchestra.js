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
  return { head, worker }
}

// Failures a weaker model must not be given a second try at: it changed what
// another role owns, weakened the tests, or tripped a hard security gate
export const CRITICAL_KINDS = Object.freeze(["contract changed", "tests changed"])
export const CRITICAL_GATES = Object.freeze(["G-SAST", "G-SECRETS", "G-TENANT"])

/** Whether a recorded failure is critical: its class, or a failed gate id, from the ledger. */
export const criticalFailure = (previous) => CRITICAL_KINDS.includes(previous?.kind) || (previous?.gates ?? []).some((g) => CRITICAL_GATES.includes(g))

/** A step that writes contracts (.kriya/contracts/) designs for every later step: the head builds it. */
export const architectStep = (step) => step?.role === "architect" || (step?.files ?? []).some((f) => /^(?:\.\/)?\.kriya\/contracts\//.test(String(f).replace(/\\/g, "/")))

const bounded = (e) => Number.isInteger(e) && e >= 0 && e <= 4

/**
 * The level for attempt `attempt` (1-based) of a step. Code decides, from the plan and the ledger.
 *   head   from attempt 1 for architect steps (they write contracts) and spec-test steps,
 *   head   when attempt > E, where E is the profile's escalateAfter (KRHE) if set, else the
 *          step's cartridge's, else DEFAULT_ESCALATE_AFTER,
 *   head   when `force` (the loop guard would stall a worker; ARCHITECTURE §5),
 *   head   right after a critical failure (contract changed, tests changed, G-SAST/G-SECRETS/G-TENANT),
 *   head   when the worker is stuck: the last two failures had the same signature,
 *   worker otherwise, and always after an `environment` failure (a stronger model can't
 *          install a tool or fix a machine).
 * @param {{ orchestra?: { head: string, worker: string }, attempt: number, previous?: { kind?: string, sig?: string, gates?: string[] }, earlier?: { sig?: string }, force?: boolean, escalateAfter?: number, cartridgeEscalate?: number, role?: string, specTests?: boolean, architect?: boolean }} input
 */
export function tierFor({ orchestra, attempt, previous, earlier, force = false, escalateAfter, cartridgeEscalate, role, specTests = false, architect = false }) {
  if (!orchestra) return undefined
  if (previous?.kind === "environment") return orchestra.worker
  const after = role === "architect" || architect || specTests ? 0 : escalateAfter !== undefined ? (bounded(escalateAfter) ? escalateAfter : DEFAULT_ESCALATE_AFTER) : bounded(cartridgeEscalate) ? cartridgeEscalate : DEFAULT_ESCALATE_AFTER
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
