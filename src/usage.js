// What a session used (owner, 2026-12-05: "what skills are used, what MCP tools are used, the
// connectors", shown beside the work like Claude Code's desktop app). Counted from tool executions
// in this process, never from model text: a skill counts when the skill tool loaded it or the harness
// inlined it, an MCP server when one of its tools ran. A builder's calls count for its lead's session.
// In memory: a view of this run, not a record (the ledger and receipts are the record).

const owners = new Map()
const sessions = new Map()
const MAX_NAMES = 40

/** A builder, scout or reviewer works for its lead's session */
export const linkChild = (child, lead) => {
  owners.set(String(child), owners.get(String(lead)) ?? String(lead))
  if (owners.size > 2000) owners.delete(owners.keys().next().value)
}
const rootOf = (id) => owners.get(String(id)) ?? String(id)

const CONNECTOR = /^(supabase_|deploy|provider_|render_|vercel_|repo_|gh_|github_)/

/** The kind and label of one call, or undefined for the everyday tools (read, edit, bash…) */
export function classifyCall(name, args) {
  const n = String(name ?? "")
  if (n === "skill") return typeof args?.name === "string" && args.name ? ["skills", args.name.slice(0, 80)] : undefined
  if (n.startsWith("mcp__")) return ["mcp", n.split("__")[1] || "mcp"]
  if (n.startsWith("browser_")) return ["mcp", "Kriya browser"]
  if (n === "web_search" || n === "web_fetch") return ["connectors", "Web"]
  if (CONNECTOR.test(n)) return ["connectors", n.replace(/_.*$/, "")]
  if (n.startsWith("kriya_")) return ["kriya", n]
  return undefined
}

const bucket = (id) => {
  const key = rootOf(id)
  const s = sessions.get(key) ?? { skills: new Map(), mcp: new Map(), connectors: new Map(), kriya: new Map() }
  // Least recently used first out past 500 sessions: one in use is always the newest
  sessions.delete(key)
  sessions.set(key, s)
  if (sessions.size > 500) sessions.delete(sessions.keys().next().value)
  return s
}

/** One executed call by an agent */
export function noteCall(agentId, name, args) {
  const hit = classifyCall(name, args)
  if (!hit) return
  const map = bucket(agentId)[hit[0]]
  if (map.size >= MAX_NAMES && !map.has(hit[1])) return
  map.set(hit[1], (map.get(hit[1]) ?? 0) + 1)
}

/** A skill the harness put in an agent's prompt itself (router, briefing) */
export function noteInlined(agentId, skill) {
  const map = bucket(agentId).skills
  const label = `${String(skill).slice(0, 80)} (inlined)`
  if (map.size < MAX_NAMES || map.has(label)) map.set(label, (map.get(label) ?? 0) + 1)
}

/** The session's use, most used first, or null before anything counted */
export function usageOf(id) {
  const s = sessions.get(rootOf(id))
  if (!s) return null
  const list = (map) =>
    [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }))
  const out = {
    skills: list(s.skills),
    mcp: list(s.mcp),
    connectors: list(s.connectors),
    kriya: list(s.kriya)
  }
  return Object.values(out).some((l) => l.length) ? out : null
}

/** Tests */
export const _reset = () => (owners.clear(), sessions.clear())
