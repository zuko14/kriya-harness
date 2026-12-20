import { hookPayload, hooksFor, LIMITS, runHooks, SESSION_END_MS } from "../../src/hooks.js"
import { text } from "./index.js"

// Hooks v2 (KRIYA_HOOKS_V2, Harness 3.1): index.js wires hooksV2 only when the switch is on. Kept in its own file so the
// v1 plugin stays as it was; tests/hx-hooks-v2.test.js holds this file to the same "deny, never allow" rule as HXT-HK-10.

/**
 * The four v2 events (REAUDIT HXR-68), each observe-only:
 * - Notification: approval/asked (DSH's log-only audit event), agent/error, and a lead agent going idle;
 * - SubagentStop: a child agent's (delegationDepth > 0) turn end, once per (child, turn), recorded, never steered;
 * - PreCompact: compaction/start, which DSH appends inside its lock, so a hook can't block it (exit 2 is
 *   recorded); its stdout reaches the model through Agent.inject after the checkpoint;
 * - SessionEnd: agent/disposed of a lead agent, capped at SESSION_END_MS; DSH doesn't await it, so exit never
 *   hangs. Deleting a session emits nothing (HXR-60), so it gets no SessionEnd.
 */
export function hooksV2(ctx, { files, cwdOf, runner, extras, note, failures, remember }) {
  const isLead = (agent) => !agent?.session?.header?.delegationDepth
  const fire = async (agent, event, extra, limit = LIMITS.post) => {
    if (!agent || !cwdOf(agent)) return undefined
    const list = hooksFor(files(agent), event)
    if (!list.length) return undefined
    const r = await runHooks(list, { payload: hookPayload({ event, session: agent.session.id, cwd: cwdOf(agent), extra }), run: runner(agent), limit, ...extras(agent) })
    failures(agent, event, r)
    note(agent, "hooks", { event, ran: r.ran, ...(r.blocked && { exit2: true }) })
    return r
  }
  const warn = (error) => ctx.logger?.("kriya-hooks")?.warn?.(String(error?.message ?? error))
  const agentOf = (session) => ctx.get("agents")?.get?.(session?.id)
  const notified = new Map()
  const notify = (agent, type, message) => {
    if (!agent || !isLead(agent)) return
    // At most 50 notifications a session: a loop of errors can't spawn unbounded processes
    const n = (notified.get(agent.session.id) ?? 0) + 1
    notified.set(agent.session.id, n)
    if (n > 50) return
    fire(agent, "Notification", { notification_type: type, message }).catch(warn)
  }
  ctx.on("session/event", (session, event) => {
    if (event?.type === "approval/asked") notify(agentOf(session), "permission_prompt", `Kriya is asking you before it uses ${String(event.data?.toolName ?? "a tool").slice(0, 80)}`)
    else if (event?.type === "compaction/start") {
      const agent = agentOf(session)
      fire(agent, "PreCompact", { trigger: event.data?.sourceCommandId ? "manual" : "auto" }, LIMITS.post)
        .then((r) => {
          if (r?.blocked) note(agent, "hooks", { event: "PreCompact", blocked: false, reason: "DSH appends compaction/start inside its lock: a hook can't block it" })
          if (r?.text) agent.inject(text(`Context your PreCompact hook kept for after compaction:\n${r.text}`))
        })
        .catch(warn)
    }
  })
  ctx.on("agent/error", ({ agent, error }) => notify(agent, "error", `The turn stopped with an error: ${String(error?.message ?? error).slice(0, 200)}`))
  ctx.on("agent/status", ({ agent, status }) => status === "idle" && notify(agent, "idle_prompt", "Kriya is waiting for your input"))
  const childStops = new Map()
  ctx.on("agent/turn-stopping", async ({ agent, turn }) => {
    if (!agent || isLead(agent) || childStops.get(agent.id) === turn) return
    childStops.set(agent.id, turn)
    if (childStops.size > 500) childStops.delete(childStops.keys().next().value)
    const r = await fire(agent, "SubagentStop", { agent_id: String(agent.id) }, LIMITS.stop).catch(warn)
    if (r?.blocked) remember({ event: "SubagentStop", held: r.blocked })
  })
  ctx.on("agent/disposed", ({ agent }) => {
    if (!agent || !isLead(agent)) return
    const timer = new Promise((done) => setTimeout(done, SESSION_END_MS).unref?.())
    Promise.race([fire(agent, "SessionEnd", { reason: "disposed" }), timer]).catch(warn)
  })
}

