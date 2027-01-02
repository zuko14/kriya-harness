import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { activeBuilders, runningTurns, resolveBudget, tighten } from "../../src/budget-settings.js"
import { recordBudgetStop } from "../../src/continue.js"

// The turn budget (harness upgrade U2, KU-ADR-04 in the Kriya repository's
// docs/kriya-harness/harness_upgradation). DSH's loop has no turn budget of
// its own (dsh-agent-loop README, "No built-in turn budget"): a model that
// never stops calling tools runs until the plan's monthly cap. This bounds
// one turn by code, never by the model: at most `maxSteps` steps, at most
// `maxMinutes` of wall time, and at most `maxRepeats` identical tool calls
// in a row (same tool, same arguments; DSH's own reminder only nudges at
// 3, 5 and 8). Near the step or time limit the agent is told once to wrap
// up; at a limit the next step is refused, so the turn ends "blocked" and
// `kriya run` exits 1, never "completed". Per agent, so a step's builder
// (kriya_step) has its own budget. Off unless kriya was started with
// --budget (the bundle row's switch).

export const name = "kriya-budget"

export function budgetLimits(env = process.env, cwd) {
  const { maxSteps, maxMinutes, maxRepeats } = resolveBudget(cwd, { env }).effective
  return { maxSteps, maxMinutes, maxRepeats }
}

// The steps left when the agent is told to wrap up
export const WARN_STEPS = 5

// Same tool, same arguments, whatever the key order
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]))
  return value
}

export const warning = (left) =>
  `Kriya's turn budget: about ${left} step${left === 1 ? "" : "s"} left in this turn. Finish the current change, ` +
  "run the check if there is one, and reply with what is done and what isn't. The turn is stopped at the limit."

/**
 * The guard's two hooks, free of DSH so they can be tested alone.
 * @param {object | ((agent: any) => object)} input
 * @param {{ now?: () => number, message?: (text: string) => any, stopped?: (reason: string) => void }} [host]
 */
export function budgetGuard(input, host = {}) {
  const now = host.now ?? Date.now
  const message =
    host.message ??
    ((text) => createUserMessage({ content: [{ type: "text", text }], source: { kind: "kriya-budget", form: "notice", summary: "turn budget" } }))
  /** @type {WeakMap<object, { turn: number, started: number, steps: number, last: string | null, repeats: number, warned: boolean }>} */
  const turns = new WeakMap()

  return {
    /** agent/pre-step (waterfall): counts steps, warns once, refuses at a limit */
    async preStep({ agent, turn }, next) {
      const current = typeof input === "function" ? input(agent) : input
      let s = turns.get(agent)
      if (!s || s.turn !== turn) {
        s = { turn, limits: { ...current }, started: now(), steps: 0, last: null, repeats: 0, warned: false }
        turns.set(agent, s)
      }
      const limits = tighten(s.limits, current)
      if (host.observe) host.observe(agent,limits)
      s.steps += 1
      const elapsed = now() - s.started
      const repeating = limits.maxRepeats !== null && s.repeats >= limits.maxRepeats
      const reason =
        repeating ? `${s.repeats} identical calls in a row` :
        limits.maxSteps !== null && s.steps > limits.maxSteps
          ? `${limits.maxSteps} steps`
          : limits.maxMinutes !== null && elapsed > limits.maxMinutes * 60_000
            ? `${limits.maxMinutes} minutes`
            : null
      if (reason) {
        host.stopped?.(reason, agent)
        return { kind: "reject" }
      }
      const decision = await next()
      const left = limits.maxSteps === null ? null : limits.maxSteps - s.steps + 1
      const late = left !== null && left <= WARN_STEPS || limits.maxMinutes !== null && elapsed > limits.maxMinutes * 54_000
      if (s.warned || !late || decision.kind !== "enter") return decision
      s.warned = true
      return { ...decision, messages: [...decision.messages, message(left === null ? "Kriya’s turn budget is nearly out of time. Finish and report." : warning(Math.max(1, left)))] }
    },
    /** tools/post-execute (waterfall): counts identical calls in a row */
    async postExecute(exec, _result, next) {
      const s = exec.agent && turns.get(exec.agent)
      if (s) {
        const key = JSON.stringify([exec.name, canonical(exec.arguments ?? null)])
        s.repeats = key === s.last ? s.repeats + 1 : 1
        s.last = key
      }
      return next()
    },
  }
}

export function apply(ctx) {
  const limits = agent => {
    const current = resolveBudget(agent.session?.header?.cwd).effective
    return activeBuilders.has(String(agent.id)) ? { ...current, maxSteps: null, maxMinutes: null } : current
  }
  const log = ctx.logger("kriya-budget")
  ctx.on("agent/status", ({ agent, status }) => {
    if (status === "idle") runningTurns.delete(String(agent.session?.id ?? agent.id))
  })
  const guard = budgetGuard(limits, {
    observe(agent, snapshot) {
      if (!activeBuilders.has(String(agent.id)) && !agent.session?.header?.delegationDepth)
        runningTurns.set(String(agent.session?.id ?? agent.id), snapshot)
    },
    stopped: (reason, agent) => {
      log.warn(`turn stopped by its budget: ${reason}`)
      // `kriya run` prints only the answer so far and exits 1: say why, where every profile's messages go
      process.stderr.write(`kriya: stopped at this turn's limit (${reason}). Its changes so far are kept but not proven: see kriya verify status, or ask it to go on.\n`)
      // Auto-continue (src/continue.js) reads why, once the agent is idle
      if (agent) recordBudgetStop(agent, reason)
    },
  })
  ctx.on("agent/pre-step", guard.preStep)
  ctx.on("tools/post-execute", guard.postExecute)
}
