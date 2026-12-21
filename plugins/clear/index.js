import { toolPairingBalancedAfter, toolPairingBalancedBefore } from "@deepseek-ai/dsh-compaction"
import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { record } from "../../src/runrecord.js"

// /clear (Harness 3.1, switch clear-command; Kriya-Tavi REAUDIT HXR-80). The model's context starts over in
// the same session, as Claude Code's /clear does, without a new session: one `user/message` replaces every
// surface node after the system prompt (the documented `surfaceOp: replace` DSH's own compaction commits).
// Nothing is deleted: the raw events stay in the session log, so the chat above still shows them and replay
// is unchanged; they just stop reaching the model. It runs as agent maintenance (idle only, like /compact)
// and refuses while a turn, a compaction or a tool call is open. Off unless KRIYA_CLEAR_COMMAND=on.

export const name = "kriya-clear"
export const inject = ["commands"]
export const COMMAND = "clear"
export const NOTE =
  "[Context cleared] The person ran /clear. Everything said earlier in this session is no longer part of your context: don't refer to it or assume it. Start fresh from their next message; the project files are unchanged."

export class ClearError extends Error {}

/** Whether a compaction or a turn is open, read from the log's tail as DSH's compaction does (inspectCompactionEntryState) */
export function openWork(session) {
  let compaction
  let turn
  let seed
  for (let seq = session.seq - 1; seq >= 0 && (compaction === undefined || turn === undefined || seed === undefined); seq--) {
    const event = session.eventAt(seq)
    if (seed === undefined && event.type === "session/end-seed") seed = seq
    if (compaction === undefined && (event.type === "compaction/start" || event.type === "compaction/end")) compaction = event.type === "compaction/start" ? seq : null
    if (turn === undefined && (event.type === "turn/start" || event.type === "turn/end")) turn = event.type === "turn/start" ? seq : null
  }
  // An unmatched start (compaction or turn) from before the latest seed belongs to an earlier process: stale, as DSH reads it
  return { compaction: typeof compaction === "number" && !(seed > compaction), turn: typeof turn === "number" && !(seed > turn) }
}

/** Replace the session's model-visible history with the cleared note. Synchronous between its checks and the append. */
export function clearSurface(session) {
  const nodes = session.surface.nodes
  const first = nodes.length && session.eventAt(nodes[0])?.type === "system/message" ? 1 : 0
  if (nodes.length <= first) return { cleared: 0 }
  const open = openWork(session)
  if (open.turn) throw new ClearError("The agent is still working: wait for the turn to finish, then /clear.")
  if (open.compaction) throw new ClearError("A compaction is running: try /clear when it finishes.")
  const start = nodes[first]
  const end = nodes.at(-1)
  if (!toolPairingBalancedBefore(session, start) || !toolPairingBalancedAfter(session, end)) throw new ClearError("A tool call is still open: wait for it to finish, then /clear.")
  const shadowed = nodes.slice(first)
  const message = createUserMessage({ content: [{ type: "text", text: NOTE }], source: { kind: "kriya-clear", form: "notice", summary: "context cleared" } })
  session.append("user/message", message, { surfaceOp: { op: "replace", startSeq: start, endSeq: end }, sourceEventSeqs: [...shadowed] })
  return { cleared: shadowed.length }
}

/** One /clear, apart from DSH so tests drive it with their own agent */
export async function clearContext(agent, { flush } = {}) {
  if (!agent?.session) throw new ClearError("This session isn't open: open it, then /clear.")
  let run
  try {
    // Reserves the idle agent as /compact does; throws synchronously while a turn or other maintenance owns it
    run = agent.runMaintenance(async () => clearSurface(agent.session))
  } catch {
    throw new ClearError("The agent is busy: wait for it to finish, then /clear.")
  }
  const done = await run
  if (done.cleared) await flush?.(agent.session)
  return done
}

export const said = ({ cleared }) =>
  cleared
    ? `Context cleared: ${cleared} earlier history item${cleared === 1 ? "" : "s"} no longer reach the model. Same session; earlier messages stay visible above.`
    : "Nothing to clear yet."

export function apply(ctx, env = process.env) {
  if (!ctx?.commands?.register) throw new Error("kriya-clear: the DSH seam ctx.commands is missing; /clear can't load.")
  const rec = env.KRIYA_RUN_RECORD === "on"
  ctx.commands.register({
    name: COMMAND,
    description: "Clear the model's context in this session (the chat stays visible; nothing is deleted)",
    handler: async ({ agent }) => {
      try {
        const done = await clearContext(agent, { flush: (session) => ctx.get("sessions")?.flush?.(session) })
        const cwd = agent.session.header?.cwd
        if (rec && cwd) record(cwd, agent.session.id, "clear", { engine: "clear-command", cleared: done.cleared })
        return { kind: "success", text: said(done) }
      } catch (error) {
        if (error instanceof ClearError) return { kind: "error", text: error.message }
        throw error
      }
    },
  })
}
