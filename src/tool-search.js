import { defineTool } from "@deepseek-ai/dsh-tools"

// Tool search (Harness 3.0 HX11, switch tool-search; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §3.2, HXD-13): when the person's MCP
// servers add more than 15 tools or 8,000 characters of schemas, those tools aren't sent with every
// request; `tool_search(query)` lists them by name and one line, and returns the full schemas of up
// to 5 matches, which are registered and callable from the next request (HXS-6: DSH offers a tool
// registered mid-session on the next request, inserted in name order: one `cache:expose` per
// exposure). Kriya's own and DSH's core tools are never deferred: only mcp__ tools come here.

export const MAX_TOOLS = 15
export const MAX_CHARS = 8000
export const MAX_RESULTS = 5
export const TOOL_NAME = "tool_search"
/** Set by plugins/my-mcp while it runs: loads a deferred tool called by name before it was found (src/tool-repair.js asks) */
// Built-ins stay registered. Only the lead's smart-lean visibility mask can change.
export const hiddenByLead = new WeakMap()
export const waiting = { load: undefined }

/** Characters a tool's schema costs on every request */
export const schemaChars = (t) => String(t?.name ?? "").length + String(t?.description ?? "").length + JSON.stringify(t?.inputSchema ?? t?.parameters ?? {}).length

/** Whether the person's MCP tools are deferred: more than MAX_TOOLS, or more than MAX_CHARS of schemas */
export function shouldDefer(tools) {
  const mcp = tools.filter((t) => String(t?.name).startsWith("mcp__"))
  return mcp.length > MAX_TOOLS || mcp.reduce((n, t) => n + schemaChars(t), 0) > MAX_CHARS
}

const firstLine = (text) => String(text ?? "").split(/\n|(?<=\.)\s/)[0].replace(/\s+/g, " ").trim().slice(0, 100)

/** The catalogue line for one deferred tool */
export const catalogLine = (t) => `${t.name}: ${firstLine(t.description) || "(no description)"}`

const words = (text) => String(text ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)

/**
 * Up to `limit` tools matching the query: whole words of the name count three, of the description one;
 * an exact name wins. Ties keep catalogue order.
 */
export function searchTools(catalog, query, limit = MAX_RESULTS) {
  const q = String(query ?? "").trim().toLowerCase()
  if (!q) return []
  const exact = catalog.find((t) => t.name.toLowerCase() === q)
  if (exact) return [exact]
  const terms = new Set(words(q))
  return catalog
    .map((t, i) => {
      const name = words(t.name.replace(/^mcp__/, ""))
      const desc = new Set(words(t.description))
      let score = 0
      for (const w of terms) score += (name.includes(w) ? 3 : 0) + (desc.has(w) ? 1 : 0)
      return { t, i, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, Math.min(limit, MAX_RESULTS))
    .map((x) => x.t)
}

/** The description of tool_search: what it does, then every deferred tool by name and one line */
export function searchDescription(catalog) {
  return [
    `Find a tool among ${catalog.length} more tools from the person's MCP servers that aren't loaded yet. Returns the full schemas of up to ${MAX_RESULTS} matching tools; they can be called from your next step.`,
    "Not loaded yet:",
    ...catalog.map(catalogLine),
  ].join("\n")
}

/**
 * The tool_search tool. `host.catalog()` is the deferred tools ({ name, description, inputSchema });
 * `host.expose(names)` registers them and returns the names newly registered.
 */
export function searchTool(host) {
  return defineTool({
    name: TOOL_NAME,
    description: host.description ?? searchDescription(host.catalog()),
    parameters: {
      query: { type: "string", required: true, description: "What the tool should do, or its name." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { report: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    execute: async (args, exec) => {
      const belt = hiddenByLead.get(exec?.agent)
      const found = searchTools([...host.catalog(), ...(belt?.tools ?? [])], args.query)
      if (!found.length) return { report: `No tool matches "${String(args.query).slice(0, 80)}". The tools not loaded yet are listed in this tool's description.` }
      const local = found.filter(t => belt?.tools.includes(t))
      const remote = found.filter(t => !local.includes(t))
      const added = remote.length ? await host.expose(remote.map(t => t.name), exec) : []
      if (local.length) {
        const shown = belt.reveal(local.map(t => t.name))
        if (local.some(t => !shown.includes(t.name))) return { report: "The current work mode or policy still hides this tool." }
        added.push(...local.map(t => t.name))
      }
      const lines = found.map((t) => `${t.name}${added.includes(t.name) ? "" : " (already callable)"}\n${String(t.description ?? "").slice(0, 2000)}\nParameters: ${JSON.stringify(t.inputSchema ?? { type: "object" })}`)
      return { report: `Callable from your next step:\n\n${lines.join("\n\n")}` }
    },
    presentCall: (args) => ({ card: "generic", title: "Tool search", kind: "search", rawInput: String(args.query ?? "").slice(0, 120) }),
  })
}
