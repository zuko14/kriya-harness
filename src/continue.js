// Auto-continue (owner's spec, 2026-12-05; switch auto-continue, KRIYA_AUTO_CONTINUE): when Kriya's
// turn budget (plugins/budget) stops a lead whose plan still has open steps, the work goes on in a
// new turn instead of waiting for the person, a bounded number of times. Pure: code decides from
// the recorded plan and counts, never from model text. Never past the person's daily limit
// (src/spend.js), never after a stop for repeated identical calls (a stuck model), never when the
// person stopped the turn, and never more than KRIYA_AUTO_CONTINUE_MAX times a session.

export const DEFAULT_MAX_CONTINUES = 3
export const MAX_CONTINUES = 10

/** The session cap: KRIYA_AUTO_CONTINUE_MAX 1–10, else the default */
export function continueCap(env = process.env) {
  const n = Number(env.KRIYA_AUTO_CONTINUE_MAX)
  return Number.isInteger(n) && n >= 1 && n <= MAX_CONTINUES ? n : DEFAULT_MAX_CONTINUES
}

// Agents the budget stopped in their current turn, and why (one process: both plugins import this)
export const budgetStops = new WeakMap()

/** Statuses after which a step needs nothing more from a builder */
const SETTLED = new Set(["pass", "blocked", "skipped"])

/**
 * Whether to start another turn, and the reason either way.
 * @param {{ stoppedBy?: string, rows?: Array<{ status: string }>, used: number, cap: number, spendRefusal?: string | null, cancelled?: boolean }} input
 * @returns {{ go: boolean, why: string, open?: number }}
 */
export function continueDecision({ stoppedBy, rows, used, cap, spendRefusal = null, cancelled = false }) {
  if (!stoppedBy) return { go: false, why: "the turn wasn't stopped by its budget" }
  if (cancelled) return { go: false, why: "the person stopped the turn" }
  if (/identical calls/.test(stoppedBy))
    return {
      go: false,
      why: "stopped for repeating itself; more turns wouldn't help"
    }
  const open = (rows ?? []).filter((r) => !SETTLED.has(r.status)).length
  if (!rows?.length || !open) return { go: false, why: "no plan step is open" }
  if (used >= cap) return { go: false, why: `already continued ${used} of ${cap} times` }
  if (spendRefusal) return { go: false, why: spendRefusal }
  return {
    go: true,
    why: `${open} plan step${open === 1 ? "" : "s"} still open`,
    open
  }
}

/** The prompt of a continued turn: constant words plus counts, so it carries nothing from a model */
export const continuePrompt = ({ open, n, cap }) =>
  `Continue the plan (automatic continuation ${n} of ${cap}): the turn budget stopped the last turn with ${open} step${open === 1 ? "" : "s"} still open. Pick up at the first open step with kriya_step; don't redo passed steps or re-read what you already know.`
