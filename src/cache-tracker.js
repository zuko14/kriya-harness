import { createHash } from "node:crypto"

// Shared cache meter and cache-break detector (Harness 3.0 HX11, HXR-40;
// PERFORMANCE_ENGINE §3.1, UX_SPEC §10): used by both the web Context tab
// (plugins/context) and headless `kriya run` (plugins/loop waveDEngines when
// kriya-context is absent). A stable section that changes mid-session is a
// `cache:break`; a tool list that only gained tools is one `cache:expose` per
// tool (HXS-6). Late sections change by design and aren't flagged.

// Exact Kriya section names that change by design (a substring match also skipped stable DSH sections such as tool:workflow)
export const VOLATILE = /^kriya:(?:loop-state|anchor|digest|repo-map|work|memory)$/
export const MAX_BREAKS = 50
export const MAX_SECTIONS = 400
const MAX_SESSIONS = 200
const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value ?? null)).digest("hex").slice(0, 16)

/** Records the latest text of each named system-prompt section in a bounded Map */
export function collectSections(sections, result) {
  for (const s of result?.sections ?? []) {
    if (typeof s?.name !== "string" || typeof s.text !== "string") continue
    sections.delete(s.name)
    sections.set(s.name, s.text)
    if (sections.size > MAX_SECTIONS) sections.delete(sections.keys().next().value)
  }
}

/**
 * @param {{ sections: Map<string, string>, onEvent?: (sessionId: string, event: { event: "break" | "expose", section?: string, tool?: string }) => void }} host
 */
export function cacheTracker({ sections, onEvent = () => {} }) {
  const sessions = new Map()
  const of = (id) => {
    // LRU: a busy long session is never evicted by many short ones
    const s = sessions.get(id) ?? { sections: new Map(), tools: null, requests: 0, last: null, cached: 0, input: 0, reported: false, breaks: [], children: 0, spentIn: 0, spentOut: 0 }
    sessions.delete(id)
    sessions.set(id, s)
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value)
    return s
  }
  const note = (id, s, event) => {
    s.breaks.push({ ...event, at: Date.now(), request: s.requests })
    if (s.breaks.length > MAX_BREAKS) s.breaks.shift()
    onEvent(id, event)
  }
  return {
    request(id, options) {
      const s = of(id)
      s.requests++
      s.last = null
      // DSH sends the system prompt as options.system; older callers as system messages
      const system = (typeof options?.system === "string" ? options.system : "") + (options?.messages ?? []).filter((m) => m?.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("")
      for (const [name, text] of sections) {
        if (VOLATILE.test(name)) continue
        const probe = String(text ?? "").split("{{")[0]
        if (probe.length < 40 || !system.includes(probe)) continue
        const h = hash(text)
        const before = s.sections.get(name)
        s.sections.set(name, h)
        if (before !== undefined && before !== h) note(id, s, { event: "break", section: name })
      }
      const tools = new Map((options?.tools ?? []).map((t) => [String(t?.name), hash([t?.description, t?.parameters ?? t?.inputSchema])]))
      if (s.tools) {
        const added = [...tools.keys()].filter((n) => !s.tools.has(n))
        // An exposure (tool search, HXS-6) also shortens tool_search's own list: part of the same expose
        const changed = [...s.tools].some(([n, h]) => (tools.has(n) ? tools.get(n) !== h && !(n === "tool_search" && added.length) : true))
        if (changed) note(id, s, { event: "break", section: "tools" })
        else for (const tool of added) note(id, s, { event: "expose", tool })
      }
      s.tools = tools
    },
    usage(id, usage) {
      const s = of(id)
      const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
      const reported = Object.hasOwn(usage ?? {}, "cacheReadTokens")
      const input = n(usage?.inputTokens) + n(usage?.cacheReadTokens) + n(usage?.cacheWriteTokens)
      s.last = reported ? { cached: n(usage.cacheReadTokens), input } : { cached: null, input }
      s.spentIn += input
      s.spentOut += n(usage?.outputTokens)
      if (reported) {
        s.reported = true
        s.cached += n(usage.cacheReadTokens)
        s.input += input
      }
    },
    child(parentId, usage) {
      const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
      of(parentId).children += n(usage?.inputTokens) + n(usage?.cacheReadTokens) + n(usage?.cacheWriteTokens) + n(usage?.outputTokens)
    },
    view(id) {
      const s = sessions.get(id)
      if (s) {
        sessions.delete(id)
        sessions.set(id, s)
      }
      const share = (cached, input) => (cached === null || !input ? null : Math.round((cached / input) * 1000) / 10)
      if (!s) return { request: null, session: null, breaks: [], requests: 0, children: 0, spent: { input: 0, output: 0 } }
      return {
        request: s.last ? { cached: s.last.cached, input: s.last.input, percent: share(s.last.cached, s.last.input) } : null,
        session: s.reported ? { cached: s.cached, input: s.input, percent: share(s.cached, s.input) } : null,
        breaks: s.breaks.slice(-20).reverse(),
        requests: s.requests,
        children: s.children,
        spent: { input: s.spentIn, output: s.spentOut },
      }
    },
  }
}
