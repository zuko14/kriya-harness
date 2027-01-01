import { activityRecorder, ledgerHere } from "../../src/activity-ledger.js"
import { instructionsFile } from "../../src/plugins-compat.js"
import { projectRoot } from "../../src/skill-switches.js"
import { cacheTracker, collectSections } from "../../src/cache-tracker.js"
import { composition } from "../../src/context-meter.js"
import { mergedOn, SWITCHES } from "../../src/modes.js"
import { featureMatrix } from "../../src/features.js"
import { MAX_LIST, record, recordedPath } from "../../src/runrecord.js"
import { workOf } from "../../src/work.js"

// Harness 3.0 features (Kriya-Tavi docs/kriya-harness/upgrade_3.0/ARCHITECTURE.md):
// the run record v3 (switch run-record, src/runrecord.js). Its row is disabled
// unless KRIYA_RUN_RECORD=on, so off, this file never loads. Observe-only: the
// listeners read DSH's events (session start, each tool's final outcome, usage
// chunks, agent spans) and never change a request, a tool result or a prompt.

export const name = "kriya-features"
export const inject = ["sessions"]

const TARGET_KEYS = ["file_path", "path", "filePath"]
const SILENT = new Set(["best-of-n", "swarm2"])

/** The switches on in this process, by flag */
export const switchesOn = (env = process.env) => SWITCHES.filter(([, variable]) => env[variable] === "on").map(([flag]) => flag)

/** What a tool's final outcome is recorded as: name, the project file it acted on, exit, size; never its content */
export function toolEvent(exec, result, cwd) {
  let args = exec?.arguments
  if (typeof args === "string") {
    try {
      args = JSON.parse(args)
    } catch {
      args = undefined
    }
  }
  const target = args && typeof args === "object" ? TARGET_KEYS.map((k) => args[k]).find((v) => typeof v === "string") : undefined
  const value = result?.value && typeof result.value === "object" ? result.value : {}
  const bytes = (result?.content ?? []).reduce((n, block) => n + (typeof block?.text === "string" ? Buffer.byteLength(block.text) : 0), 0)
  return {
    name: String(exec?.name ?? ""),
    ...(target && { path: recordedPath(cwd, target) }),
    ok: result?.isError !== true,
    ...(result?.isError && result.error?.code && { code: String(result.error.code) }),
    ...(Number.isInteger(value.exitCode) && { exit: value.exitCode }),
    ...(typeof value.status === "string" && { status: value.status }),
    bytes,
  }
}

/** The biggest sizes by tool, as many as one record field holds; the rest as `other` */
function biggest(sizes) {
  const rows = Object.entries(sizes).sort((a, b) => b[1] - a[1])
  if (rows.length <= MAX_LIST) return sizes
  const kept = Object.fromEntries(rows.slice(0, MAX_LIST - 1))
  kept.other = (kept.other ?? 0) + rows.slice(MAX_LIST - 1).reduce((n, [, size]) => n + size, 0)
  return kept
}

/**
 * The recorder, apart from DSH so tests drive it: `cwdOf(sessionId)` finds a
 * session's folder. @returns the listeners DSH calls
 */
export function recorder({ cwdOf, parentOf = () => undefined, sections = new Map(), write = record, env = process.env }) {
  const started = new Set()
  // H4-26 (switch context-engine): what each request was made of, in characters, and what it lost of the cache
  const measuring = env.KRIYA_CONTEXT_ENGINE === "on"
  const cache = measuring ? cacheTracker({ sections }) : undefined
  const belts = new Map()
  const measured = (cwd, id, options) => {
    try {
      cache.request(id, options)
      const { chars, total, images, tools, results, toolCount, deferredTools } = composition(options, sections)
      const belt = JSON.stringify(tools)
      if (belts.get(id) !== belt) {
        belts.delete(id)
        belts.set(id, belt)
        if (belts.size > 500) belts.delete(belts.keys().next().value)
        const rows = Object.entries(tools)
        for (let i = 0; i === 0 || i < rows.length; i += MAX_LIST) write(cwd, id, "belt", { part: i / MAX_LIST + 1, tools: Object.fromEntries(rows.slice(i, i + MAX_LIST)) })
      }
      return { toolSchemaCount: toolCount - deferredTools, chars: total, ...(images && { images }), parts: Object.fromEntries(Object.entries(chars).filter(([, n]) => n)), results: biggest(results) }
    } catch {
      // Measuring never stops a request
      return undefined
    }
  }
  const start = (id, cwd, model) => {
    if (started.has(id)) return
    started.add(id)
    if (started.size > 500) started.delete(started.keys().next().value)
    write(cwd, id, "session", {
      model,
      mode: env.KRIYA_APPROVAL && env.KRIYA_SANDBOX ? `${env.KRIYA_SANDBOX}/${env.KRIYA_APPROVAL}` : undefined,
      work: env.KRIYA_WORK,
      standalone: env.KRIYA_STANDALONE === "on" || undefined,
      ...(measuring && { parent: parentOf(id) }),
      switches: switchesOn(env),
    })
    // Silent-failure guard (CHANGE_IMPACT §5): a 3.0 switch that is on but can't work here says why, once a session
    // Engines that have no hook of their own to say why they're inert (the others record their own skip, once)
    for (const row of featureMatrix({ env })) if (row.state === "unavailable" && SILENT.has(row.switch)) write(cwd, id, "skip", { engine: row.switch, reason: row.reason })
    // Claude Code compatibility (HX14, HXS-9): DSH loads CLAUDE.md when AGENTS.md is missing; say which file it was
    if (mergedOn("KRIYA_CC_COMPAT", env)) write(cwd, id, "engine", { engine: "cc-compat", instructions: instructionsFile(projectRoot(cwd)) ?? "none" })
    // The governor lives in the launcher's relay: this host either has one (its own or a parent's) or says why not
    if (env.KRIYA_GOVERNOR === "on") {
      const relay = env.KRIYA_GOVERNOR_RELAY || env.KRIYA_GOVERNOR_URL
      write(cwd, id, relay ? "engine" : "skip", { engine: "governor", ...(relay ? { child: Boolean(env.KRIYA_GOVERNOR_URL) } : { reason: "no local relay (KRIYA_RELAY=off)" }) })
    }
  }
  return {
    stream(options, next) {
      const id = options?.sessionId
      const cwd = id && cwdOf(id)
      const stream = next()
      // Auxiliary calls (titles, compaction) aren't the session's work
      if (!cwd || (options.purpose && !measuring)) return stream
      if (options.purpose)
        return (async function* () {
          for await (const chunk of stream) {
            if (chunk?.type === "usage") write(cwd, id, "aside", { purpose: options.purpose, ...chunk.usage })
            yield chunk
          }
        })()
      start(id, cwd, options.model)
      const made = measuring ? measured(cwd, id, options) : undefined
      return (async function* () {
        let counted = false
        try {
          for await (const chunk of stream) {
            if (chunk?.type === "usage") {
              counted = true
              const lost = cache?.usage(id, chunk.usage)
              write(cwd, id, "usage", { model: options.model, ...chunk.usage, ...made, ...(lost && { lost: lost.tokens, cause: lost.cause }) })
            }
            yield chunk
          }
        } finally {
          if (measuring && !counted) write(cwd, id, "uncounted", { model: options.model })
        }
      })()
    },
    result(exec, result) {
      const session = exec?.agent?.session
      const cwd = session?.header?.cwd
      if (typeof session?.id !== "string" || !cwd) return
      write(cwd, session.id, "tool", { agent: String(exec.agent.id), ...toolEvent(exec, result, cwd) })
    },
    agent({ agent }, kind) {
      const session = agent?.session
      const cwd = session?.header?.cwd
      if (typeof session?.id !== "string" || !cwd) return
      write(cwd, session.id, kind, { agent: String(agent.id) })
    },
  }
}

export function apply(ctx) {
  const sections = new Map()
  if (process.env.KRIYA_CONTEXT_ENGINE === "on")
    ctx.on("system-prompt/assemble", async (assembly, context, next) => {
      const result = await next()
      collectSections(sections, result)
      return result
    })
  // A fork has a parent too: only a helper's session counts on another one's line
  const parentOf = (id) => {
    const header = ctx.sessions.get(id)?.header
    return header?.origin === "subagent" ? header.parentSession : undefined
  }
  const r = recorder({ cwdOf: (id) => ctx.sessions.get(id)?.header?.cwd, parentOf, sections })
  ctx.on("llm/stream", (options, next) => r.stream(options, next))
  ctx.on("tools/result", (exec, result) => void r.result(exec, result))
  ctx.on("agent/created", (event) => r.agent(event, "agent:start"))
  ctx.on("agent/status", (event) => {
    if (event?.status === "idle") r.agent(event, "agent:idle")
  })
  // H4-40: the same requests with their task, for good, in the activity ledger (src/activity-ledger.js)
  const agents = new Map()
  ctx.on("agent/created", ({ agent }) => {
    if (typeof agent?.session?.id !== "string") return
    agents.set(agent.session.id, agent)
    if (agents.size > 500) agents.delete(agents.keys().next().value)
  })
  const activity = activityRecorder({ headerOf: (id) => ctx.sessions.get(id)?.header, eventsOf: (id) => ctx.sessions.get(id)?.snapshotEvents?.(), modeOf: (id) => workOf(agents.get(id)), ledger: ledgerHere() })
  ctx.on("llm/stream", (options, next) => activity.stream(options, next))
  ctx.on("session/event", (session, event) => activity.event(session, event))
}
