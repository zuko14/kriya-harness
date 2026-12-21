import { buildDigest } from "../../src/digest.js"
import { planStatus } from "../../src/loop.js"
import { record } from "../../src/runrecord.js"
import { appendSide, checkQuestion, READ_TOOLS, newThread, READ_MS, READ_STEPS, pickerModels, saveSideModel, sendMode, sideDeny, SideError, sideFile, sidePrompt, sideSettings, sideThread, storedAnswer, ZERO_MS } from "../../src/side.js"
import { projectRoot } from "../../src/skill-switches.js"
import { readProgress } from "../../src/verify.js"
import { workOf } from "../../src/work.js"
import { toolEvent } from "../features/index.js"

// Side questions and the Side tab, node half (Harness 3.0 HX6, HXD-06; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §1–2). `/btw <question>` forks a
// child of the session's agent with every tool masked before its first request (`/btw-read`:
// read, grep, glob and code_outline only, at most 6 steps), seeded with a live digest built by
// code. The command answers at once and the child runs apart: its answer goes only to
// ~/.kriya/side/<session>.jsonl, the overlay and the Side tab, never to the main agent (no
// followup, steer or inject here). The command's input isn't recorded in the session log
// (recordInput: false); DSH's own command/run and command/done bookkeeping is. Off unless
// KRIYA_SIDE=on (the row is disabled). Headless and ACP have no command surface: nothing there.

export const name = "kriya-side"
// connection only where there is a web server (not headless): the route waits for it, the commands don't
export const inject = ["commands", "tools"]
export const ROUTE = "/api/kriya.side"
const MAX_SESSIONS = 200
const CALLS_KEPT = 10

/** A bounded Map: the oldest key goes first past `max` */
const remember = (map, key, value, max = MAX_SESSIONS) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value)
}

/**
 * The side engine, apart from apply so a test plugin can drive the real fork with its own ctx.
 * @param {any} ctx a plugin context with tools, on and get("subagents" | "agents")
 */
export function sideEngine(ctx, { env = process.env, home, now = Date.now } = {}) {
  // Parents whose next child is a side child, with the tools to hide (the loop's mask pattern)
  const pending = new Map()
  // Side children: agent id → { read, steps, session, tokens }
  const children = new Map()
  // Each session's last tool calls (for the digest) and whether its agent is working
  const calls = new Map()
  const running = new Map()
  const agents = () => ctx.get("agents")
  ctx.on("agent/created", ({ agent }) => {
    for (const [parent, mask] of pending) {
      if (!agents()?.isOwnedBy(agent.id, parent)) continue
      agent.ctx.tools.restrict({ deny: mask.deny })
      // Enforced at execution too: restrict() can't hide a scoped tool registered up the agent chain
      agent.ctx.tools.guard((exec) => (mask.read && READ_TOOLS.includes(exec.name) ? undefined : mask.read ? `A side question may only read (${READ_TOOLS.join(", ")}).` : "A side question has no tools."))
      pending.delete(parent)
      remember(children, String(agent.id), { read: mask.read, steps: 0, session: agent.session?.id, parent: mask.session, tokens: 0 })
      return
    }
  })
  // /btw-read: the child's steps, counted and refused past READ_STEPS
  ctx.on("agent/pre-step", async (args, next) => {
    const child = children.get(String(args?.agent?.id))
    if (child) {
      child.steps += 1
      if (child.steps > (child.read ? READ_STEPS : 1)) return { kind: "reject" }
    }
    return next()
  })
  ctx.on("tools/result", (exec, result) => {
    const id = exec?.agent?.session?.id
    if (typeof id !== "string" || children.has(String(exec.agent.id))) return
    const list = [...(calls.get(id) ?? []), toolEvent(exec, result, exec.agent.session.header?.cwd ?? process.cwd())].slice(-CALLS_KEPT)
    remember(calls, id, list)
  })
  ctx.on("agent/status", (event) => {
    const id = event?.agent?.session?.id
    if (typeof id === "string" && !children.has(String(event.agent.id))) remember(running, id, event.status !== "idle")
  })
  // Token counts of side children, from the provider's own usage chunks (cost is shown as tokens: no price is invented)
  ctx.on("llm/stream", (options, next) => {
    const stream = next()
    const child = options?.sessionId ? [...children.values()].find((c) => c.session === options.sessionId) : undefined
    if (!child) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk?.type === "usage") child.tokens += (chunk.usage?.inputTokens ?? 0) + (chunk.usage?.cacheReadTokens ?? 0) + (chunk.usage?.cacheWriteTokens ?? 0) + (chunk.usage?.outputTokens ?? 0)
        yield chunk
      }
    })()
  })

  /** The digest of a session's agent, from the harness's own records */
  const digestOf = (agent) => {
    const cwd = agent?.session?.header?.cwd
    const id = String(agent?.id ?? "")
    let steps = []
    let verdict = null
    try {
      steps = (cwd && planStatus(cwd, id)) ?? []
      const run = cwd ? readProgress(projectRoot(cwd), id).runs.at(-1) : undefined
      if (run) verdict = { status: run.status, command: run.command }
    } catch {
      // No records yet: the digest says so
    }
    return buildDigest({ mode: workOf(agent) ?? env.KRIYA_WORK, steps, calls: calls.get(agent?.session?.id) ?? [], verdict })
  }

  /**
   * Asks one side question; resolves with the stored answer. Never touches the main agent.
   * @returns {Promise<{ text: string, tokens: number, childId: string }>}
   */
  async function ask({ agent, question, read = false, via = "btw" }) {
    const session = agent?.session?.id
    if (typeof session !== "string") throw new SideError("Side questions need a session.")
    const thread = sideThread(session, home)
    const text = checkQuestion(question, thread)
    const subagents = ctx.get("subagents")
    if (!subagents) throw new SideError("Side questions need DSH's subagents, which aren't loaded here.")
    // The saved side model only while the picker still offers it (an own model removed since): else the session's
    const saved = sideSettings(home).model
    const model = saved && (await pickerModels(ctx.get("llm"), env)).some((m) => m.id === saved) ? saved : null
    appendSide(session, { kind: "question", text: storedAnswer(text), read, via }, home)
    // Global names on purpose: restrict() takes global tool names only (an agent-scoped one throws, as in plugins/agents)
    const deny = sideDeny(ctx.tools.schemas().map((s) => s.name), read)
    pending.set(agent, { deny, read, session })
    // The side child's own signal: never the main turn's, so stopping one never stops the other
    const stop = new AbortController()
    let activation
    try {
      activation = await subagents.startActivation({
        provider: "fork",
        label: "Side",
        request: { prompt: [{ type: "text", text: sidePrompt({ digest: digestOf(agent), question: text, thread: thread.entries, read }) }], parent: agent, signal: stop.signal, maxDepth: 1, ...(model && { agentOptions: { model } }) },
        signal: stop.signal,
        delivery: "caller",
      })
    } catch (error) {
      appendSide(session, { kind: "error", text: storedAnswer(error?.message ?? error) }, home)
      throw new SideError(`The side question couldn't start: ${String(error?.message ?? error).slice(0, 200)}`)
    } finally {
      pending.delete(agent)
    }
    const childId = String(activation.childId)
    const timer = setTimeout(() => activation.dispose().catch(() => {}), read ? READ_MS : ZERO_MS)
    timer.unref?.()
    try {
      const result = await activation.result
      const answer = storedAnswer((result?.output ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("").trim() || "(no answer)")
      const tokens = children.get(childId)?.tokens ?? 0
      appendSide(session, { kind: "answer", text: answer, via, tokens }, home)
      const cwd = agent.session.header?.cwd
      if (env.KRIYA_RUN_RECORD === "on" && cwd) record(cwd, session, "side", { via, read, tokens, chars: answer.length })
      return { text: answer, tokens, childId }
    } catch (error) {
      appendSide(session, { kind: "error", text: storedAnswer(error?.message ?? "The side question stopped.") }, home)
      throw error
    } finally {
      clearTimeout(timer)
      children.delete(childId)
    }
  }

  return { ask, digestOf, isRunning: (session) => running.get(session) === true, children, calls }
}

/** The route: the thread (GET), and new thread / refresh / side model (POST); never a question (that's /btw) */
export function sideRoute({ engine, leadOf, env = process.env, home, models = () => pickerModels(undefined, env) }) {
  return async (request) => {
    const url = new URL(request.url, "http://local")
    const session = url.searchParams.get("session") ?? ""
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    try {
      sideFile(session, home)
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        if (body.action === "new") newThread(session, home)
        else if (body.action === "refresh") {
          const lead = leadOf(session)
          appendSide(session, { kind: "refresh", text: lead ? engine.digestOf(lead) : "The main session isn't open here." }, home)
        } else if (body.action === "model") saveSideModel(body.model === null ? null : String(body.model ?? ""), { home, env, offered: (await models()).map((m) => m.id) })
        else return reply({ error: "Unknown action." }, 400)
      }
      const thread = sideThread(session, home)
      const running = engine.isRunning(session)
      return reply({ ...thread, running, send: sendMode(running, env), settings: sideSettings(home), models: await models() })
    } catch (error) {
      return reply({ error: error instanceof SideError || error instanceof SyntaxError ? error.message : "Kriya couldn't read the side thread." }, 400)
    }
  }
}

/** A /btw command's handler: answers at once; the child runs apart and its answer lands in the Side tab */
export function btwHandler(engine, read, log = () => {}) {
  return ({ agent, rawInput = "" }) => {
    try {
      checkQuestion(rawInput, sideThread(agent?.session?.id ?? ""))
    } catch (error) {
      return { kind: "error", text: error.message }
    }
    engine.ask({ agent, question: rawInput, read }).catch((error) => log(error))
    return { kind: "success", text: "Asked on the side; the answer appears above the composer and in the Side tab. The main session doesn't see it." }
  }
}

/** Fails loud at load when a DSH seam this plugin needs is missing (silent-failure guard) */
export function requireSeams(ctx, seams) {
  for (const seam of seams) if (!ctx?.[seam]) throw new Error(`kriya-side: the DSH seam ctx.${seam} is missing; side questions can't load.`)
}

export function apply(ctx) {
  requireSeams(ctx, ["commands", "tools", "on"])
  const engine = sideEngine(ctx)
  const leads = new Map()
  ctx.on("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    if (typeof id !== "string" || leads.has(id) || engine.children.has(String(agent.id))) return
    remember(leads, id, agent)
    // The run record says the engine is there, or why it can't work (HXT-SIL-side)
    const cwd = agent.session.header?.cwd
    if (process.env.KRIYA_RUN_RECORD === "on" && cwd) record(cwd, id, ctx.get("subagents") ? "engine" : "skip", { engine: "side", ...(!ctx.get("subagents") && { reason: "DSH subagents aren't loaded" }) })
  })
  const log = (error) => ctx.logger("kriya-side").warn(String(error?.message ?? error))
  ctx.commands.register({ name: "btw", description: "Ask a side question: the main session keeps working and never sees it", input: { hint: "<question>" }, recordInput: false, handler: btwHandler(engine, false, log) })
  ctx.commands.register({ name: "btw-read", description: "Ask a side question that may read files (read only, at most 6 steps)", input: { hint: "<question>" }, recordInput: false, handler: btwHandler(engine, true, log) })
  const route = sideRoute({ engine, leadOf: (id) => leads.get(id), models: () => pickerModels(ctx.get("llm")) })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: route })))
}
