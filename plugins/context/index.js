import { ChangesError } from "../../src/changes.js"
import { breakdown, composition, latestRequest, recordRequest, recordUsage } from "../../src/context-meter.js"
import { usageOf } from "../../src/usage.js"
import { serverStatus } from "../my-mcp/index.js"

// The Context tab, node half (owner, 2026-12-05): what the open session's latest request was made
// of (system prompt, Kriya's guidance, system, Kriya and MCP tools, skills, memory files, messages,
// tool results), how full the model's window is, the skills installed and which ones were used, the
// MCP servers and which tools ran. Measured from the request DSH sends, through two documented
// seams: system-prompt/assemble (named sections) and llm/stream (each request, and the provider's
// reported usage). Read-only; nothing is added to any prompt, no request is changed.

export const name = "kriya-context"
export const inject = ["connection", "sessions", "systemPrompt"]
export const ROUTE = "/api/kriya.context"
const MAX_SECTIONS = 400
const MAX_SKILLS = 200

/** Wraps one request's stream: records its composition, then the usage the provider reports */
export function meterStream(sections) {
  return function (options, next) {
    const id = options?.sessionId
    // Auxiliary calls (compaction, titles) aren't the session's context
    if (id && !options.purpose) {
      try {
        recordRequest(id, { comp: composition(options, sections), provider: options.provider, model: options.model })
      } catch {
        // Measuring never stops a request
      }
    }
    const stream = next()
    if (!id || options.purpose) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk?.type === "usage") recordUsage(id, chunk.usage)
        yield chunk
      }
    })()
  }
}

/**
 * The route handler, separate from DSH so tests call it directly.
 * @param {{ live: (id: string) => any, window: (session: any) => number | undefined, skills: (cwd: string | undefined) => Promise<any[]>, mcp: () => any[] }} host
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
      installed = (await host.skills(session?.header?.cwd)).slice(0, MAX_SKILLS)
    } catch {
      installed = []
    }
    const usedMcp = new Map((used?.mcp ?? []).map((m) => [m.name, m.count]))
    return {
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
    for (const s of result?.sections ?? []) {
      if (typeof s?.name !== "string" || typeof s.text !== "string") continue
      sections.delete(s.name)
      sections.set(s.name, s.text)
      if (sections.size > MAX_SECTIONS) sections.delete(sections.keys().next().value)
    }
    return result
  })
  ctx.on("llm/stream", meterStream(sections))

  const route = handler({
    live: (id) => ctx.sessions.get(id),
    // The token meter's window for the session's model (the projection DSH keeps), when there is one
    window: (session) => {
      const w = ctx.get("sessionProjections")?.snapshot(session, ["contextPressure"])?.values?.contextPressure?.contextWindow
      return Number.isSafeInteger(w) && w > 0 ? w : undefined
    },
    skills: async (cwd) => (await ctx.get("skills")?.list({ cwd: cwd ?? process.cwd() })) ?? [],
    mcp: () => {
      try {
        return serverStatus()
      } catch {
        return []
      }
    },
  })
  const log = (error) => ctx.logger("kriya-context").warn(error)
  ctx.effect(() => ctx.connection.fetch.register({ path: ROUTE, methods: ["GET"], requestBody: "buffered", fetch: (request) => answer(route, request, log) }))
}
