import { cacheTracker, collectSections, MAX_BREAKS, VOLATILE } from "../../src/cache-tracker.js"
import { ChangesError } from "../../src/changes.js"
import { breakdown, CHARS_PER_TOKEN, composition, latestRequest, recordRequest, recordUsage } from "../../src/context-meter.js"
import { confirmChecker, detectCheckers, diagnosticsState } from "../../src/diagnostics.js"
import { forecast, modelClass, runsFrom, servedTierPrice } from "../../src/forecast.js"
import { readServers } from "../../src/my-mcp.js"
import { projectRecords, record } from "../../src/runrecord.js"
import { causeText, readSession } from "../../src/session-usage.js"
import { readSide } from "../../src/side.js"
import { offFor } from "../../src/skill-switches.js"
import { usageOf } from "../../src/usage.js"
import { searchState, serverStatus } from "../my-mcp/index.js"

export { cacheTracker, MAX_BREAKS, VOLATILE }

// The Context tab, node half (owner, 2026-12-05): what the open session's latest request was made
// of (system prompt, Kriya's guidance, system, Kriya and MCP tools, skills, memory files, messages,
// tool results), how full the model's window is, the skills installed and which ones were used, the
// MCP servers and which tools ran. Measured from the request DSH sends, through two documented
// seams: system-prompt/assemble (named sections) and llm/stream (each request, and the provider's
// reported usage). Read-only; nothing is added to any prompt, no request is changed.

export const name = "kriya-context"
export const inject = ["connection", "sessions", "systemPrompt"]
export const ROUTE = "/api/kriya.context"
const MAX_SKILLS = 200

/** Wraps one request's stream: records its composition, then the usage the provider reports */
export function meterStream(sections, engine) {
  return function (options, next) {
    const id = options?.sessionId
    // Auxiliary calls (compaction, titles) aren't the session's context
    if (id && !options.purpose) {
      try {
        recordRequest(id, { comp: composition(options, sections), provider: options.provider, model: options.model })
        engine?.request(id, options)
      } catch {
        // Measuring never stops a request
      }
    }
    const stream = next()
    if (!id || options.purpose) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk?.type === "usage") {
          recordUsage(id, chunk.usage)
          engine?.usage(id, chunk.usage)
        }
        yield chunk
      }
    })()
  }
}

// The context engine's cache meter and break detector live in ../../src/cache-tracker.js (HXR-40)

/** PT-SKL-02: tokens skills turned off for this project no longer cost on each request (their catalogue lines) */
export function skillSavings(installed, off) {
  const offList = installed.filter((s) => off.has(s.name))
  const chars = offList.reduce((n, s) => n + Math.min(160, String(s.description ?? "").length) + String(s.name).length + 4, 0)
  return { off: offList.length, tokens: Math.ceil(chars / CHARS_PER_TOKEN) }
}

/**
 * The route handler, separate from DSH so tests call it directly.
 * @param {{ live: (id: string) => any, window: (session: any) => number | undefined, skills: (cwd: string | undefined, id?: string) => Promise<any[]>, mcp: () => any[], engine?: (id: string, session: any, installed: any[], last: any) => any }} host
 */
export function handler(host) {
  return async (request) => {
    const id = new URL(request.url).searchParams.get("session")
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const session = host.live(id)
    const last = latestRequest(id)
    const used = usageOf(id)
    // Loaded by the agent (the skill tool) and inlined by Kriya (router, briefing) are told apart
    const loaded = new Map()
    const inlined = new Map()
    for (const s of used?.skills ?? []) {
      const base = s.name.replace(/ \(inlined\)$/, "")
      const into = base === s.name ? loaded : inlined
      into.set(base, s.count)
    }
    let installed = []
    try {
      installed = (await host.skills(session?.header?.cwd, id)).slice(0, MAX_SKILLS)
    } catch {
      installed = []
    }
    const usedMcp = new Map((used?.mcp ?? []).map((m) => [m.name, m.count]))
    // context-engine on: one more key; off, the payload is exactly as before
    const engine = host.engine ? await host.engine(id, session, installed, last) : undefined
    return {
      ...(engine && { engine }),
      live: Boolean(session),
      context: last ? { ...breakdown(last.comp, { reportedPrompt: last.reportedPrompt, window: session ? host.window(session) : undefined }), model: last.model, at: last.at, output: last.output } : null,
      skills: installed
        .map((s) => {
          const l = loaded.get(s.name) ?? 0
          const i = inlined.get(s.name) ?? 0
          return { name: String(s.name).slice(0, 80), description: String(s.description ?? "").slice(0, 160), source: String(s.source?.kind ?? s.source ?? s.provider ?? "").slice(0, 40), loaded: l, inlined: i, used: l + i }
        })
        .sort((a, b) => b.loaded - a.loaded || b.used - a.used || a.name.localeCompare(b.name)),
      mcp: host.mcp().map((m) => ({ id: m.id, state: m.state, tools: m.tools, error: m.error ? String(m.error).slice(0, 200) : null, used: usedMcp.get(m.id) ?? 0 })),
      used: used ?? { skills: [], mcp: [], connectors: [], kriya: [] },
    }
  }
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

/** A ChangesError is the person's to fix (400); anything else is ours (500), logged */
export async function answer(route, request, log = () => {}) {
  try {
    return reply(await route(request))
  } catch (error) {
    if (error instanceof ChangesError) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't measure this session's context; see the terminal for details." }, 500)
  }
}

export function apply(ctx) {
  // The latest text of every named section, for telling Kriya's guidance and skills apart in a sent prompt
  const sections = new Map()
  ctx.on("system-prompt/assemble", async (assembly, context, next) => {
    const result = await next()
    collectSections(sections, result)
    return result
  })
  const engineOn = process.env.KRIYA_CONTEXT_ENGINE === "on"
  const cwdOf = (id) => ctx.sessions.get(id)?.header?.cwd
  const tracker = engineOn
    ? cacheTracker({
        sections,
        onEvent: (id, event) => {
          const cwd = cwdOf(id)
          if (process.env.KRIYA_RUN_RECORD === "on" && cwd) record(cwd, id, "cache", { ...event, engine: "context-engine" })
        },
      })
    : undefined
  // Child sessions (subagents, builders, side children) count on their parent's line, from their own usage
  const engine = tracker && {
    request: (id, options) => tracker.request(id, options),
    usage: (id, usage) => {
      tracker.usage(id, usage)
      const parent = ctx.sessions.get(id)?.header?.parentSession
      if (parent) tracker.child(String(parent), usage)
    },
  }
  ctx.on("llm/stream", meterStream(sections, engine))

  const route = handler({
    live: (id) => ctx.sessions.get(id),
    // The token meter's window for the session's model (the projection DSH keeps), when there is one
    window: (session) => {
      const w = ctx.get("sessionProjections")?.snapshot(session, ["contextPressure"])?.values?.contextPressure?.contextWindow
      return Number.isSafeInteger(w) && w > 0 ? w : undefined
    },
    // In the session's agent scope: the profile mounts project and personal skill folders per agent
    // (agent preset), so an unscoped list showed only Kriya's own and missed what the model is offered
    skills: async (cwd, id) => {
      const agent = id ? ctx.get("agents")?.get?.(id) : undefined
      return (await ctx.get("skills")?.list({ cwd: cwd ?? process.cwd(), ...(agent && { scope: agent }) })) ?? []
    },
    mcp: () => {
      try {
        return serverStatus()
      } catch {
        return []
      }
    },
    ...(tracker && { engine: (id, session, installed, last) => engineView({ id, session, installed, last, tracker }) }),
  })
  const log = (error) => ctx.logger("kriya-context").warn(error)
  // Harness 3.1 compact-controls: the tab asks for its Compaction card only when told it exists; off, this answer is as before
  const served = process.env.KRIYA_COMPACT_CONTROLS === "on" ? async (request) => ({ ...(await route(request)), compactControls: true }) : route
  ctx.effect(() => ctx.connection.fetch.register({ path: ROUTE, methods: ["GET"], requestBody: "buffered", fetch: (request) => answer(served, request, log) }))
  // HX12: the person's "Use these checkers" (the same confirmation `kriya diagnostics use` records); diagnostics on only
  if (process.env.KRIYA_DIAGNOSTICS === "on") {
    const confirm = diagnosticsRoute({ cwdOf })
    ctx.effect(() => ctx.connection.fetch.register({ path: DIAGNOSTICS_ROUTE, methods: ["POST"], requestBody: "buffered", fetch: (request) => answer(confirm, request, log) }))
  }
}

export const DIAGNOSTICS_ROUTE = "/api/kriya.diagnostics"

/** POST { session, use: boolean }: confirms (or clears) this project's detected checkers; the person's click only */
export function diagnosticsRoute({ cwdOf, home }) {
  return async (request) => {
    let body
    try {
      body = JSON.parse(await request.text())
    } catch {
      throw new ChangesError("Send JSON.")
    }
    const cwd = typeof body?.session === "string" && body.session.length <= 200 ? cwdOf(body.session) : undefined
    if (!cwd) throw new ChangesError("Which session?")
    if (typeof body.use !== "boolean") throw new ChangesError("Say use: true or false.")
    const checkers = body.use ? detectCheckers(cwd).map((c) => c.id) : []
    confirmChecker(cwd, checkers, home)
    return diagnosticsState(cwd, home)
  }
}

/** The engine block of the Context tab: cache, breaks, forecast, side and child lines, skills off, diagnostics */
export function engineView({ id, session, installed, last, tracker, home, env = process.env }) {
  const cwd = session?.header?.cwd
  const cache = tracker.view(id)
  let runs = []
  try {
    runs = cwd ? runsFrom(projectRecords(cwd, home)) : []
  } catch {
    runs = []
  }
  const cls = modelClass({ model: last?.model, provider: last?.provider })
  const f = forecast({ mode: env.KRIYA_WORK || "default", cls, runs, price: servedTierPrice(last?.model, env) })
  let side = 0
  try {
    side = readSide(id, home).reduce((n, e) => n + (Number.isSafeInteger(e.tokens) ? e.tokens : 0), 0)
  } catch {
    side = 0
  }
  let off = new Map()
  try {
    off = cwd ? offFor(cwd) : new Map()
  } catch {
    off = new Map()
  }
  // H4-26: this session's run record added up; the tab shows the biggest tools, `kriya usage --session --json` all
  let went
  try {
    went = cwd && env.KRIYA_RUN_RECORD === "on" ? readSession(cwd, id, { home, servers: readServers(home).map((s) => s.id) }) : undefined
  } catch {
    went = undefined
  }
  return {
    ...(went?.requests && { went: { ...went, tools: went.tools.slice(0, 8), lost: went.lost.map((l) => ({ ...l, why: causeText(l.cause) })) } }),
    cache,
    forecast: { ...f, mode: env.KRIYA_WORK || "default", cls, spentInput: cache.spent?.input ?? null, spentOutput: cache.spent?.output ?? null },
    spend: { side, children: cache.children },
    skillsOff: skillSavings(installed, off),
    toolSearch: (() => {
      try {
        return searchState()
      } catch {
        return null
      }
    })(),
    ...(env.KRIYA_DIAGNOSTICS === "on" && cwd && { diagnostics: diagnosticsState(cwd, home) }),
  }
}
