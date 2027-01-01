import { worktreeHome } from "../../src/worktree-home.js"
import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { defineTool } from "@deepseek-ai/dsh-tools"

import { agentLocks, AgentError, agentPrompt, allowedTools, capResult, loadAgents, parallelSafe, pathAllowed, resolveModel } from "../../src/agents.js"
import { kriyaHome } from "../../src/paths.js"
import { useShell } from "../../src/ready.js"
import { record, projectKey } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { addWorktree, applyPatch, claimRunDir, prepareWorktree, removeWorktrees, runChild, SwarmError, worktreeBase, worktreeDiff } from "../../src/swarm.js"

// Named subagents and the Agents panel, node half (Harness 3.0 HX7, HXD-07; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §3). `kriya_agent` starts a named
// child (spawn, depth 1) with every parent tool outside its allow-list masked before its first
// request; read-only agents run side by side, a writer runs alone (a lock per parent), and a
// path-limited or `isolation: worktree` agent runs like a Swarm part (own worktree, its paths
// checked by code, `git apply --check`). The parent gets at most 4,000 characters; the whole
// answer is in the Agents panel. The person can run one directly (`/agent @explore …` or the
// panel's own box); the main agent sees nothing until they press Send to main. Off unless
// KRIYA_AGENTS=on (the row is disabled).

export const name = "kriya-agents"
export const inject = ["tools", "commands"]
export const ROUTE = "/api/kriya.agents"
const MAX_SESSIONS = 100
const MAX_NODES = 60
const FULL_CHARS = 20_000
const AGENT_MS = 20 * 60_000

const remember = (map, key, value, max = MAX_SESSIONS) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value)
}

/** `@explore where is billing tested?` (or `explore …`): the agent's name and the task */
export function parseMention(text) {
  const m = /^\s*@?([a-z][a-z0-9-]{0,39})\s+([\s\S]+)$/.exec(String(text ?? ""))
  return m ? { agent: m[1], task: m[2].trim() } : null
}

/**
 * The engine, apart from apply so tests drive it with a stub or the real DSH.
 * @param {any} ctx a plugin context (tools, on, get)
 */
export function agentsEngine(ctx, { env = process.env, home = kriyaHome(), runProcess = runChild, now = Date.now } = {}) {
  const locks = agentLocks()
  // Parents whose next child is a named agent, with the tools to hide
  const pending = new Map()
  // Every named child: agent id → its record
  const named = new Map()
  // The tree, per main session: session id → { lead, nodes: Map(agent id → node) }
  const trees = new Map()
  const agents = () => ctx.get("agents")
  const treeOf = (session) => {
    if (!trees.has(session)) remember(trees, session, { lead: null, nodes: new Map() })
    return trees.get(session)
  }
  const sessionOfChild = (agent) => {
    for (const [session, tree] of trees) if (tree.lead && agents()?.isOwnedBy(agent.id, tree.lead)) return session
    return undefined
  }
  ctx.on("agent/created", ({ agent }) => {
    for (const [parent, mask] of pending)
      if (agents()?.isOwnedBy(agent.id, parent)) {
        agent.ctx.tools.restrict({ deny: mask.deny })
        // restrict() hides global tools only; a scoped registration up the agent chain (Kriya's bash) stays
        // visible, so the allowed set is also enforced at execution, for this agent alone
        const allowed = new Set(mask.run.tools)
        agent.ctx.tools.guard((exec) => (allowed.has(exec.name) ? undefined : `@${mask.run.name} may use only ${[...allowed].join(", ") || "no tools"}.`))
        pending.delete(parent)
        remember(named, String(agent.id), mask.run, 200)
        mask.run.agentId = String(agent.id)
        break
      }
    const id = String(agent.id)
    const session = sessionOfChild(agent)
    if (session) {
      const tree = treeOf(session)
      const run = named.get(id)
      if (tree.nodes.size < MAX_NODES) tree.nodes.set(id, { id, parent: String(tree.lead.id), label: run ? `@${run.name}` : String(agent.label ?? agent.session?.header?.title ?? "child").slice(0, 80), kind: run ? "named" : "child", status: "running", started: now(), model: run?.model ?? agent.options?.model, tokens: 0 })
      return
    }
    const own = agent?.session?.id
    if (typeof own === "string" && !treeOf(own).lead) treeOf(own).lead = agent
  })
  ctx.on("agent/status", (event) => {
    const id = String(event?.agent?.id ?? "")
    for (const tree of trees.values()) {
      const node = tree.nodes.get(id)
      if (node) {
        node.status = event.status === "idle" ? "done" : String(event.status ?? "running")
        if (event.status === "idle") node.ended = now()
      }
    }
  })
  ctx.on("tools/result", (exec) => {
    const id = String(exec?.agent?.id ?? "")
    for (const tree of trees.values()) {
      const node = tree.nodes.get(id)
      if (node) node.last = String(exec.name ?? "").slice(0, 60)
    }
  })

  /** Runs a named agent for `parent`; resolves with { text (capped), full, status } */
  async function run({ parent, agent: name, task, files = [], by = "agent" }) {
    const session = parent?.session?.id
    const cwd = parent?.session?.header?.cwd
    if (typeof session !== "string" || !cwd) throw new AgentError("Named agents need a session.")
    // Depth 1: a named agent's own child is refused here and by DSH's maxDepth
    if (named.has(String(parent.id))) throw new AgentError("A named agent can't start another agent.")
    const { agents: defs } = loadAgents(cwd, { home })
    const def = defs.get(name)
    if (!def) throw new AgentError(`No agent "${name}". Agents here: ${[...defs.keys()].join(", ")}.`)
    const parentTools = ctx.tools.schemas(parent).map((s) => s.name)
    const tools = allowedTools(def, parentTools)
    const prompt = agentPrompt(def, task, files)
    const record_ = { id: randomUUID().slice(0, 8), name: def.name, task: String(task).slice(0, 300), by, tools, model: resolveModel(def.model, env) ?? "inherit", state: "queued", started: now() }
    const tree = treeOf(session)
    tree.runs = [...(tree.runs ?? []), record_].slice(-30)
    const log = (kind, fields) => env.KRIYA_RUN_RECORD === "on" && record(cwd, session, kind, fields, { home })
    log("agent", { agent: def.name, by, tools: tools.length, write: !parallelSafe(tools) })
    // A path-limited or worktree agent runs like a Swarm part; anything else in this process
    if (def.isolation === "worktree" || (def.paths?.length && !parallelSafe(tools)))
      return worktreeRun({ def, prompt, cwd, files, record_ }).catch((error) => {
        // Refused before it started (no paths, no git): the panel shows it failed, not queued forever
        if (record_.state === "queued") Object.assign(record_, { state: "failed", error: String(error?.message ?? error).slice(0, 200), ended: now() })
        throw error
      })
    const release = await locks.acquire(parent, !parallelSafe(tools))
    record_.state = "running"
    const subagents = ctx.get("subagents")
    if (!subagents) {
      release()
      throw new AgentError("Named agents need DSH's subagents, which aren't loaded here.")
    }
    // restrict() takes global tool names only (an agent-scoped one such as DSH's `subagent` throws); depth 1 covers those
    pending.set(parent, { deny: ctx.tools.schemas().map((s) => s.name).filter((t) => !tools.includes(t)), run: record_ })
    const stop = new AbortController()
    let activation
    try {
      activation = await subagents.startActivation({
        provider: "spawn",
        label: `@${def.name}`,
        request: { prompt: [{ type: "text", text: prompt }], parent, signal: stop.signal, maxDepth: 1, ...(record_.model !== "inherit" && { agentOptions: { model: record_.model } }) },
        signal: stop.signal,
        delivery: "caller",
      })
    } catch (error) {
      release()
      record_.state = "failed"
      record_.error = `@${def.name} couldn't start: ${String(error?.message ?? error).slice(0, 200)}`
      throw new AgentError(record_.error)
    } finally {
      pending.delete(parent)
    }
    record_.dispose = () => activation.dispose().catch(() => {})
    const timer = setTimeout(record_.dispose, AGENT_MS)
    timer.unref?.()
    try {
      const result = await activation.result
      const full = (result?.output ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("").trim()
      record_.full = full.slice(0, FULL_CHARS)
      record_.state = result?.stopReason === "aborted" || result?.stopReason === "cancelled" ? "stopped" : "done"
      return { text: capResult(full), full: record_.full, status: record_.state }
    } catch (error) {
      record_.state = "failed"
      record_.error = String(error?.message ?? error).slice(0, 200)
      throw error
    } finally {
      clearTimeout(timer)
      record_.ended = now()
      delete record_.dispose
      release()
    }
  }

  /** A writer in its own worktree (Swarm's helpers): its paths checked by code, applied with --check */
  async function worktreeRun({ def, prompt, cwd, files, record_ }) {
    const root = projectRoot(cwd)
    const globs = def.paths?.length ? def.paths : files.length ? files : null
    if (!globs) throw new AgentError(`@${def.name} runs in a worktree and needs the files it may change (files).`)
    let base
    try {
      ;({ base } = await worktreeBase(root, `@${def.name}`))
    } catch (error) {
      throw new AgentError(error instanceof SwarmError ? error.message : String(error))
    }
    const dir = join(worktreeHome(home), "agents-runs", projectKey(root), record_.id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    claimRunDir(dir)
    const tree = join(dir, "tree")
    record_.state = "running"
    try {
      await addWorktree(root, tree, base)
      const ready = await prepareWorktree(root, tree, base, { dir, home, env })
      const child = await runProcess({ cwd: tree, prompt: `${prompt}${ready.words}`, env: ready.env })
      const { changed, outside, patch } = await worktreeDiff(tree, ready.base, (f) => pathAllowed(f, globs))
      let status = child.stopped ? "stopped" : child.code !== 0 ? "failed" : outside.length ? "out of scope" : !changed.length ? "no change" : "applied"
      if (status === "applied")
        try {
          await applyPatch(root, join(dir, "agent.patch"), patch)
        } catch (error) {
          status = "conflict"
          child.output = `${child.output ?? ""}\n${error.message}`
        }
      record_.state = status === "applied" || status === "no change" ? "done" : "failed"
      record_.full = `${status}: ${changed.length} file(s)${outside.length ? `; outside its paths: ${outside.slice(0, 8).join(", ")} (not applied)` : ""}${ready.note ? `\n${ready.note}` : ""}\n${String(child.output ?? "").slice(-1500)}`
      return { text: capResult(record_.full), full: record_.full, status }
    } finally {
      record_.ended = now()
      await removeWorktrees(root, [tree], dir)
    }
  }

  /** The panel's tree for one session: the lead, then children (named ones with their runs) */
  function tree(session) {
    const t = trees.get(session)
    if (!t) return { lead: null, children: [], runs: [] }
    return {
      lead: t.lead ? { id: String(t.lead.id), label: "Lead", model: t.lead.options?.model ?? null } : null,
      children: [...t.nodes.values()].map((n) => ({ ...n, elapsed: (n.ended ?? now()) - n.started })),
      runs: (t.runs ?? []).map(({ dispose, ...r }) => ({ ...r, stoppable: Boolean(dispose), elapsed: (r.ended ?? now()) - r.started })),
    }
  }

  function stop(session, id) {
    const r = trees.get(session)?.runs?.find((x) => x.id === id)
    if (!r?.dispose) return false
    r.dispose()
    return true
  }

  return { run, tree, stop, leadOf: (session) => trees.get(session)?.lead ?? null, named }
}

/** kriya_agent: the parent's way to a named agent */
export function agentTool(engine) {
  return defineTool({
    name: "kriya_agent",
    description:
      "Ask a named agent to do one focused job and return a short answer: explore (find files and symbols), planner (a plan), reviewer (findings with file:line), tester (run the tests, report failures), docs (update docs), or a custom agent of this project. Read-only agents can run at the same time; an agent that writes runs alone. The answer is at most 4,000 characters.",
    parameters: {
      agent: { type: "string", required: true, description: "The agent's name, e.g. explore." },
      task: { type: "string", required: true, description: "The job, complete on its own: the agent sees nothing else of this conversation." },
      files: { type: "array", items: { type: "string" }, description: "Files the job is about (and, for a worktree agent, the only ones it may change)." },
    },
    output: {
      schema: { type: "object", additionalProperties: true, properties: { answer: { type: "string", required: true } } },
      render: (_args, value) => [{ type: "text", text: value.answer }],
    },
    execute: async (args, exec) => {
      try {
        const result = await engine.run({ parent: exec.agent, agent: String(args.agent ?? "").replace(/^@/, ""), task: args.task, files: Array.isArray(args.files) ? args.files.map(String) : [] })
        return { answer: `@${args.agent} (${result.status}):\n${result.text}` }
      } catch (error) {
        if (error instanceof AgentError) return { answer: `kriya_agent: ${error.message}` }
        throw error
      }
    },
    presentCall: (args) => ({ card: "generic", title: `@${args.agent}`, kind: "execute", rawInput: String(args.task ?? "").slice(0, 160) }),
  })
}

/** The panel's route: the tree (GET); run an agent for the person, or stop one (POST) */
export function agentsRoute(engine) {
  return async (request) => {
    const url = new URL(request.url, "http://local")
    const session = url.searchParams.get("session") ?? ""
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(session)) return reply({ error: "Which session?" }, 400)
    if (request.method === "POST") {
      let body
      try {
        body = JSON.parse((await request.text()) || "{}")
      } catch {
        return reply({ error: "Not JSON." }, 400)
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Send a JSON object." }, 400)
      if (body.action === "stop") return reply({ stopped: engine.stop(session, String(body.id ?? "")) })
      const mention = parseMention(body.text)
      if (!mention) return reply({ error: "Name an agent first, e.g. @explore where is billing tested?" }, 400)
      const lead = engine.leadOf(session)
      if (!lead) return reply({ error: "Open this session and send a message first; then its agents can run." }, 400)
      // Runs on; the panel polls the tree for its answer
      engine.run({ parent: lead, agent: mention.agent, task: mention.task, by: "person" }).catch(() => {})
      return reply({ started: mention.agent })
    }
    return reply(engine.tree(session))
  }
}

export function apply(ctx) {
  for (const seam of ["tools", "commands", "on"]) if (!ctx?.[seam]) throw new Error(`kriya-agents: the DSH seam ctx.${seam} is missing; named agents can't load.`)
  const engine = agentsEngine(ctx)
  // A worktree agent's copy is set up through DSH's shell (H4-16)
  ctx.inject?.(["shell"], (host) => useShell(host))
  ctx.tools.register(agentTool(engine))
  ctx.commands.register({
    name: "agent",
    description: "Run a named agent yourself: /agent @explore where is billing tested? (the main agent doesn't see it)",
    input: { hint: "@name <task>" },
    recordInput: false,
    handler: ({ agent, rawInput = "" }) => {
      const mention = parseMention(rawInput)
      if (!mention) return { kind: "error", text: "Usage: /agent @explore where is billing tested?" }
      engine.run({ parent: agent, agent: mention.agent, task: mention.task, by: "person" }).catch((error) => ctx.logger("kriya-agents").warn(String(error?.message ?? error)))
      return { kind: "success", text: `@${mention.agent} is working; its answer appears in the Agents panel, with Send to main.` }
    },
  })
  // Silent-failure guard: the engine says it's there at each session start, or why it can't work
  ctx.on("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = agent?.session?.header?.cwd
    if (process.env.KRIYA_RUN_RECORD !== "on" || typeof id !== "string" || !cwd || engine.named.has(String(agent.id)) || engine.leadOf(id) !== agent) return
    record(cwd, id, ctx.get("subagents") ? "engine" : "skip", { engine: "agents", ...(!ctx.get("subagents") && { reason: "DSH subagents aren't loaded" }) })
  })
  const route = agentsRoute(engine)
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: route })))
}
