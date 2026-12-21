import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { parseModeFile } from "./custom-modes.js"
import { kriyaHome } from "./paths.js"

// Named subagents (Harness 3.0 HX7, HXD-07; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §3). Five built-ins and the person's own definitions in Claude Code's
// format (.kriya/agents/*.md in the project, ~/.kriya/agents/*.md personal). A definition only ever
// narrows: its tools are mapped to Kriya's names and then cut to the parent's belt (never more), a
// child can't start a child (depth 1), and a definition can't name hooks, MCP servers, permissions
// or approvals (refused whole, never partly applied). .claude/agents is read only by
// `kriya agents import`, after showing each file.

export const NAME = /^[a-z][a-z0-9-]{0,39}$/
export const BODY_CHARS = 8000
export const RESULT_CHARS = 4000
export const TASK_CHARS = 4000

const EXPLORE = ["read", "grep", "glob", "code_outline", "code_impact"]
/** Tools that change nothing: an agent holding only these runs beside others (parallel-safe) */
export const READ_ONLY = Object.freeze(new Set(["read", "grep", "glob", "code_outline", "code_impact", "web_fetch", "web_search", "api_lookup", "api_changes", "api_version"]))

/** The built-ins (AGENTS §3.1). Reviewer has no shell: no read-only shell exists for an in-process child (HXR-30) */
export const BUILTINS = Object.freeze({
  explore: { name: "explore", description: "Maps the files and symbols that answer a question", tools: EXPLORE, model: "worker", returns: "A file map for the question: paths and symbols, one line each.", body: "Find where things are. Read only what you need; don't explain the code at length." },
  planner: { name: "planner", description: "Writes a decision-complete plan for a change", tools: EXPLORE, model: "head", returns: "A plan: the goal, the files to change, the steps in order, how each is checked, and the risks.", body: "Plan only; change nothing. Every step names its files and how it is checked." },
  reviewer: { name: "reviewer", description: "Reviews code or a change and lists findings with file:line", tools: EXPLORE, model: "head", returns: "Findings, each as `path:line: problem (why it matters)`, most severe first, or \"No findings.\"", body: "Review for correctness first, then safety, then clarity. Cite the exact file and line of each finding." },
  tester: { name: "tester", description: "Runs the tests and reports what fails", tools: ["read", "grep", "glob", "bash"], model: "worker", returns: "Which tests fail and the first failing assertion of each, or \"All tests pass.\" with the command run.", body: "Run the project's tests; don't change files. Report failures exactly as the runner printed them." },
  docs: { name: "docs", description: "Updates documentation (docs/** and *.md only)", tools: ["read", "grep", "glob", "edit", "write"], model: "worker", paths: ["docs/**", "*.md", "**/*.md"], returns: "The doc files you changed, one line each on what changed.", body: "Change only documentation files. Keep the existing style." },
})

/** Claude Code tool names → Kriya's (an unknown name is dropped and listed) */
export const CLAUDE_TOOLS = Object.freeze({ Read: "read", Grep: "grep", Glob: "glob", LS: "glob", Bash: "bash", Edit: "edit", MultiEdit: "edit", Write: "write", WebFetch: "web_fetch", WebSearch: "web_search" })
const KRIYA_TOOLS = new Set([...Object.values(CLAUDE_TOOLS), ...EXPLORE])

/** What a definition's frontmatter may hold; anything in FORBIDDEN refuses the file */
export const FIELDS = Object.freeze(["name", "description", "tools", "model", "isolation", "paths", "color"])
export const FORBIDDEN = Object.freeze(["hooks", "mcpServers", "mcp", "permissions", "permissionMode", "approvals", "approval", "allowedTools", "disallowedTools", "env"])
export const MODELS = Object.freeze(["inherit", "budget", "balanced", "escalation", "head", "worker"])

export class AgentError extends Error {}

const list = (value) => (Array.isArray(value) ? value : String(value ?? "").split(",")).map((s) => String(s).trim()).filter(Boolean)

/**
 * One definition file, checked. Throws AgentError with the reason (the whole file is refused).
 * @returns {{ name: string, description: string, tools: string[], dropped: string[], model: string, isolation?: "worktree", paths?: string[], body: string }}
 */
export function parseAgent(text, { file = "", offered = [] } = {}) {
  let parsed
  try {
    parsed = parseModeFile(text)
  } catch (error) {
    throw new AgentError(error.message)
  }
  const { front, body } = parsed
  const forbidden = Object.keys(front).filter((k) => FORBIDDEN.includes(k))
  if (forbidden.length) throw new AgentError(`${forbidden.join(", ")} can't be set in an agent definition`)
  const unknown = Object.keys(front).filter((k) => !FIELDS.includes(k))
  if (unknown.length) throw new AgentError(`unknown field${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`)
  const name = String(front.name ?? file.replace(/\.md$/, "")).trim()
  if (!NAME.test(name)) throw new AgentError(`"${name}" isn't a valid agent name (lowercase letters, digits and -)`)
  if (body.length > BODY_CHARS) throw new AgentError(`the body is over ${BODY_CHARS} characters`)
  const tools = []
  const dropped = []
  for (const t of list(front.tools)) {
    const mapped = CLAUDE_TOOLS[t] ?? (KRIYA_TOOLS.has(t) ? t : undefined)
    if (mapped) {
      if (!tools.includes(mapped)) tools.push(mapped)
    } else dropped.push(t)
  }
  const model = String(front.model ?? "inherit")
  const isolation = front.isolation === undefined ? undefined : String(front.isolation)
  if (isolation !== undefined && isolation !== "worktree" && isolation !== "none") throw new AgentError(`isolation is "worktree" or "none", not "${isolation}"`)
  return {
    name,
    description: String(front.description ?? "").slice(0, 200),
    // No tools named: explore's read set (a definition never gets a wider default)
    tools: front.tools === undefined ? [...EXPLORE] : tools,
    dropped,
    model: MODELS.includes(model) || offered.includes(model) ? model : "inherit",
    ...(isolation === "worktree" && { isolation: "worktree" }),
    ...(front.paths !== undefined && { paths: list(front.paths).slice(0, 20) }),
    body,
  }
}

const mdFiles = (dir) => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
  } catch {
    return []
  }
}

/**
 * Built-ins, then personal, then project definitions; a custom one can't take a built-in's name.
 * @returns {{ agents: Map<string, any>, skipped: { file: string, reason: string }[] }}
 */
export function loadAgents(cwd, { home = kriyaHome(), offered = [] } = {}) {
  const agents = new Map(Object.entries(BUILTINS).map(([k, v]) => [k, { ...v, builtIn: true, dropped: [] }]))
  const skipped = []
  for (const [dir, scope] of [[join(home, "agents"), "personal"], [join(cwd, ".kriya", "agents"), "project"]])
    for (const file of mdFiles(dir)) {
      const path = join(dir, file)
      try {
        const def = parseAgent(readFileSync(path, "utf8"), { file, offered })
        if (BUILTINS[def.name]) throw new AgentError(`"${def.name}" is a built-in agent`)
        agents.set(def.name, { ...def, scope, file: path })
      } catch (error) {
        skipped.push({ file: path, reason: error.message })
      }
    }
  return { agents, skipped }
}

/** The tools a child may use: its own, cut to the parent's belt (never wider; HXT-AG-03) */
export const allowedTools = (def, parentTools) => def.tools.filter((t) => parentTools.includes(t))

/** Whether an agent runs beside others: every tool it may use changes nothing */
export const parallelSafe = (tools) => tools.every((t) => READ_ONLY.has(t))

/** A result as the parent gets it: at most RESULT_CHARS, said when cut */
export function capResult(text) {
  const value = String(text ?? "").trim()
  return value.length <= RESULT_CHARS ? value : `${value.slice(0, RESULT_CHARS - 80)}\n… (cut at ${RESULT_CHARS} characters; the full answer is in the Agents panel)`
}

/** The model a child asks for: a level the launcher named, a tier the picker offers, else the parent's own */
export function resolveModel(model, env = process.env) {
  const offered = (env.KRIYA_ALLOWED_TIERS ?? "").split(",").filter(Boolean)
  if (model === "head") return env.KRIYA_ORCHESTRA_HEAD || undefined
  if (model === "worker") return env.KRIYA_ORCHESTRA_WORKER || undefined
  if (model === "inherit" || !model) return undefined
  return offered.includes(model) || (env.KRIYA_OWN_MODEL_IDS ?? "").split(",").includes(model) || model === env.KRIYA_LOCAL_MODEL_ID ? model : undefined
}

/** The child's prompt: its guidance (data from a definition), the task, the files, what to return */
export function agentPrompt(def, task, files = []) {
  const text = String(task ?? "").trim()
  if (!text) throw new AgentError("Give the agent a task.")
  if (text.length > TASK_CHARS) throw new AgentError(`A task is at most ${TASK_CHARS} characters.`)
  return [
    `You are the "${def.name}" agent: ${def.description || "a named helper"}.`,
    def.body,
    def.paths?.length ? `You may change only these paths: ${def.paths.join(", ")}.` : "",
    "",
    `Task: ${text}`,
    files.length ? `Files: ${files.slice(0, 20).join(", ")}` : "",
    "",
    `Return: ${def.returns ?? "a short answer to the task."} Your answer goes back to the agent that asked, cut at ${RESULT_CHARS} characters.`,
  ]
    .filter((l, i, all) => l || all[i - 1])
    .join("\n")
}

/** Whether `file` (project-relative) matches one of `globs` (`**` any depth, `*` within a segment) */
export function pathAllowed(file, globs) {
  const rel = String(file ?? "").replaceAll("\\", "/").replace(/^\.\//, "")
  const regex = (g) => g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\//g, "\u0001").replace(/\*\*/g, "\u0002").replace(/\*/g, "[^/]*").replace(/\u0001/g, "(?:.*/)?").replace(/\u0002/g, ".*")
  return globs.some((g) => new RegExp(`^${regex(g)}$`).test(rel))
}

/**
 * A read/write lock per parent: read-only agents share it; an agent that writes waits for it alone.
 * @returns {{ acquire: (key: any, write: boolean) => Promise<() => void>, state: (key: any) => { readers: number, writer: boolean } }}
 */
export function agentLocks() {
  const locks = new Map()
  const of = (key) => {
    if (!locks.has(key)) locks.set(key, { readers: 0, writer: false, queue: [] })
    return locks.get(key)
  }
  const pump = (key, l) => {
    while (l.queue.length) {
      const next = l.queue[0]
      if (l.writer || (next.write && l.readers)) break
      l.queue.shift()
      if (next.write) l.writer = true
      else l.readers += 1
      next.go()
      if (next.write) break
    }
    if (!l.readers && !l.writer && !l.queue.length) locks.delete(key)
  }
  return {
    acquire(key, write) {
      const l = of(key)
      return new Promise((go) => {
        l.queue.push({ write, go })
        pump(key, l)
      }).then(() => {
        let released = false
        return () => {
          if (released) return
          released = true
          if (write) l.writer = false
          else l.readers -= 1
          pump(key, l)
        }
      })
    },
    state: (key) => ({ readers: locks.get(key)?.readers ?? 0, writer: locks.get(key)?.writer ?? false }),
  }
}

/** `kriya agents import --from <dir>`: each Claude Code definition, what it becomes and what was dropped */
export function planAgentImport(from, to, { offered = [] } = {}) {
  return mdFiles(from).map((file) => {
    let text = ""
    try {
      // An unreadable file (permissions, a folder named .md) is that file's problem, not the whole import's
      text = readFileSync(join(from, file), "utf8")
      const def = parseAgent(text, { file, offered })
      const problem = BUILTINS[def.name] ? `"${def.name}" is a built-in agent` : undefined
      return { name: def.name, from: join(from, file), to: join(to, `${def.name}.md`), text, def, dropped: def.dropped, problem, exists: existsSync(join(to, `${def.name}.md`)) }
    } catch (error) {
      return { name: file.replace(/\.md$/, ""), from: join(from, file), to: null, text, dropped: [], problem: error.message, exists: false }
    }
  })
}
