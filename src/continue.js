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
// The dock consumes the session reason independently of the idle continuation decision.
export const sessionStops = new WeakMap()
export function recordBudgetStop(agent, reason) {
  budgetStops.set(agent, reason)
  if (agent.session) sessionStops.set(agent.session, reason)
}

export function stopNotice(reason, steps) {
  const done = steps.filter(s => ["pass", "done"].includes(s.status))
  const blocked = steps.filter(s => s.status === "blocked")
  const built = steps.filter(s => s.status === "built")
  const open = steps.filter(s => !done.includes(s) && !SETTLED.has(s.status))
  const numbers = rows => rows.map(s => s.n).join(", ") || "none"
  const summary = steps.length
    ? `Recorded ${steps[0].source === "todos" ? "to-dos (unverified)" : "steps"} completed ${numbers(done)}, open ${numbers(open)}${blocked.length ? ", blocked " + numbers(blocked) : ""}${built.length ? ", built without checks " + numbers(built) : ""}, skipped ${numbers(steps.filter(s => s.status === "skipped"))}.`
    : "No steps recorded."
  if (reason === "daily spend cap") return `Stopped by daily spend protection. ${summary} Review today’s spend in Settings → Budget & Limits.`
  const action = open.length || !steps.length ? "Send “continue” to resume."
    : blocked.length ? "Resolve the block before retrying." : "No plan step is open."
  return `Stopped at the turn limit (${reason}). ${summary} ${action}`
}

/** Statuses after which a step needs nothing more from a builder */
const SETTLED = new Set(["pass", "blocked", "skipped", "built"])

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
  // v1 stops at a block. v2 can still run independent branches.
  const open = (rows ?? []).filter((r, i) => !SETTLED.has(r.status) &&
    (r.after || !rows.slice(0, i).some(prior => prior.status === "blocked"))).length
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
