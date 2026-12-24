// The Context tab (owner, 2026-12-05: "like Claude Code's context panel": messages, MCP tools,
// system tools, system prompt, skills and memory files, and what was used). Measured from the
// request DSH actually sends (the documented llm/stream waterfall, plugins/context), never from
// model text. Sizes are characters, shown as estimated tokens (4 characters each); when the
// provider reports the prompt's real token count, the estimate is scaled to it and says so.

export const CHARS_PER_TOKEN = 4
const MAX_SESSIONS = 200

/** Category ids in display order, with their labels */
export const CATEGORIES = Object.freeze([
  ["system", "System prompt"],
  ["kriya", "Kriya guidance"],
  ["systemTools", "System tools"],
  ["kriyaTools", "Kriya tools"],
  ["mcpTools", "MCP tools"],
  ["skills", "Skills"],
  ["memory", "Memory files"],
  ["messages", "Messages"],
  ["toolResults", "Tool results"]
])

const KRIYA_TOOL = /^(kriya_|browser_|web_browse_|rea_|repo_|gh_|pr_|api_|release_|supabase_|deploy|provider_|render_|vercel_|schedule_|session_|(?:web_search|web_fetch|code_outline|code_impact|ci_logs|issue_read|show_it_works|what_changed)$)/
// Kriya's own guidance sections (plugins/*: systemPrompt.section names)
const KRIYA_SECTION = /^(kriya|tool:kriya|tool:browser|tool:rea)/
const SKILL_SECTION = /^kriya:router$/

/** Characters of every string in a value (text, arguments, results), keys, ids and pictures aside */
export function textSize(value, depth = 0) {
  if (typeof value === "string") return value.length
  if (!value || typeof value !== "object" || depth > 8 || value.type === "image") return 0
  let n = 0
  if (Array.isArray(value)) for (const v of value) n += textSize(v, depth + 1)
  else for (const [k, v] of Object.entries(value)) if (k !== "id" && k !== "toolCallId" && k !== "source" && k !== "type") n += textSize(v, depth + 1)
  return n
}

const schemaSize = (t) => (t?.name?.length ?? 0) + (t?.description?.length ?? 0) + JSON.stringify(t?.parameters ?? {}).length

/** Which category a tool schema's size counts in */
export function toolCategory(name) {
  const n = String(name ?? "")
  if (n === "skill") return "skills"
  if (n.startsWith("mcp__")) return "mcpTools"
  return KRIYA_TOOL.test(n) ? "kriyaTools" : "systemTools"
}

/**
 * One request's composition, by category, in characters. `total` is counted apart from the categories, so that a split
 * that counts something twice shows (src/session-usage.js); `tools` and `results` are the same characters by tool.
 * @param {{ messages?: any[], system?: string, tools?: any[] }} options DSH's GenerateOptions
 * @param {Map<string, string>} sections the latest assembled section texts by name (system-prompt/assemble)
 */
export function composition(options, sections = new Map()) {
  const c = Object.fromEntries(CATEGORIES.map(([id]) => [id, 0]))
  const tools = { count: 0, deferred: 0, mcpServers: new Map() }
  let systemText = typeof options?.system === "string" ? options.system : ""
  // Kriya's changing text sent as DSH runtime context (src/late-text.js)
  const late = { kriya: 0, skills: 0 }
  let total = 0
  let images = 0
  const sent = {}
  const results = {}
  const callers = new Map()
  for (const m of options?.messages ?? []) {
    const size = textSize(m?.content)
    if (m?.role !== "system") total += size
    for (const b of Array.isArray(m?.content) ? m.content : []) {
      if (b?.type === "image") images++
      if (b?.type === "tool-call") callers.set(String(b.id), String(b.name))
    }
    if (m?.role === "system") systemText += typeof m.content === "string" ? m.content : (m.content ?? []).map((b) => b?.text ?? "").join("")
    else if (m?.source?.kind === "agent-instructions") c.memory += size
    else if (m?.source?.kind === "skill-catalog") c.skills += size
    else if (m?.source?.kind === "runtime-context") {
      c.messages += size
      for (const s of Array.isArray(m.source.sections) ? m.source.sections : []) {
        const to = SKILL_SECTION.test(s?.name) ? "skills" : KRIYA_SECTION.test(s?.name) ? "kriya" : undefined
        if (!to || typeof s.text !== "string") continue
        late[to] += s.text.length
        c.messages -= s.text.length
      }
    }
    else if (m?.role === "tool") {
      c.toolResults += size
      const by = callers.get(String(m.toolCallId)) ?? "other"
      results[by] = (results[by] ?? 0) + size
    }
    else c.messages += size
  }
  // Sections found in the sent prompt: Kriya's guidance and the router's skills; the rest is DSH's own
  let kriya = 0
  let skills = 0
  for (const [name, text] of sections) {
    const probe = String(text ?? "").split("{{")[0]
    if (probe.length < 40 || !systemText.includes(probe)) continue
    if (SKILL_SECTION.test(name)) skills += text.length
    else if (KRIYA_SECTION.test(name)) kriya += text.length
  }
  kriya = Math.min(kriya, systemText.length)
  skills = Math.min(skills, systemText.length - kriya)
  c.kriya = kriya + late.kriya
  c.skills += skills + late.skills
  c.system = systemText.length - kriya - skills
  total += systemText.length
  for (const t of options?.tools ?? []) {
    tools.count++
    if (t?.deferLoading) {
      tools.deferred++
      continue
    }
    const size = schemaSize(t)
    c[toolCategory(t?.name)] += size
    sent[String(t?.name)] = size
    total += size
    if (String(t?.name).startsWith("mcp__")) {
      const server = String(t.name).split("__")[1] || "mcp"
      tools.mcpServers.set(server, (tools.mcpServers.get(server) ?? 0) + 1)
    }
  }
  return { chars: c, total, images, tools: sent, results, toolCount: tools.count, deferredTools: tools.deferred, mcpServers: [...tools.mcpServers].map(([name, count]) => ({ name, count })) }
}

/**
 * Rows for the tab: estimated tokens per category, scaled to the provider's reported prompt when known.
 * @param {ReturnType<typeof composition>} comp
 * @param {{ reportedPrompt?: number, window?: number }} [figures]
 */
export function breakdown(comp, { reportedPrompt, window } = {}) {
  const total = Object.values(comp.chars).reduce((a, b) => a + b, 0)
  const estimated = Math.ceil(total / CHARS_PER_TOKEN)
  const reported = Number.isSafeInteger(reportedPrompt) && reportedPrompt > 0 ? reportedPrompt : undefined
  const used = reported ?? estimated
  const scale = total ? used / total : 0
  const rows = CATEGORIES.map(([id, label]) => ({ id, label, tokens: Math.round(comp.chars[id] * scale) })).filter((r) => r.tokens > 0)
  const win = Number.isSafeInteger(window) && window > 0 ? window : undefined
  return {
    used,
    reported: Boolean(reported),
    window: win,
    percent: win ? Math.min(100, Math.round((used / win) * 1000) / 10) : undefined,
    free: win ? Math.max(0, win - used) : undefined,
    rows: rows.map((r) => ({ ...r, percent: win ? Math.round((r.tokens / win) * 1000) / 10 : used ? Math.round((r.tokens / used) * 1000) / 10 : 0 })),
    tools: comp.toolCount,
    deferredTools: comp.deferredTools,
    mcpServers: comp.mcpServers
  }
}

// The latest request of each session, in memory (a view of this run, not a record)
const latest = new Map()

/** Records one request; keeps the newest MAX_SESSIONS sessions */
export function recordRequest(sessionId, entry) {
  const id = String(sessionId)
  latest.delete(id)
  latest.set(id, { ...entry, at: Date.now() })
  if (latest.size > MAX_SESSIONS) latest.delete(latest.keys().next().value)
}

/** Adds the provider's reported usage to the session's latest request */
export function recordUsage(sessionId, usage) {
  const e = latest.get(String(sessionId))
  if (!e || !usage) return
  const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
  // DSH's inputTokens are uncached input; the prompt the model saw also includes cached reads and writes
  e.reportedPrompt = n(usage.inputTokens) + n(usage.cacheReadTokens) + n(usage.cacheWriteTokens) || undefined
  e.output = n(usage.outputTokens)
}

export const latestRequest = (sessionId) => latest.get(String(sessionId))

/** Tests */
export const _resetMeter = () => latest.clear()
