import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { projectsOf } from "../mission/index.js"
import { commandsOf, hookPayload, hooksFor, HooksError, LIMITS, loadHooks, personalHooksFile, pluginHooksFiles, projectHooksFile, runHooks } from "../../src/hooks.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { trust, untrust } from "../../src/trust.js"

// Hooks, node half (Harness 3.0 HX14, HXD-12; Kriya-Tavi docs/kriya-harness/upgrade_3.0/CONNECTIVITY.md
// §1). PreToolUse on tools/pre-execute (exit 2 denies; it never allows), PostToolUse on
// tools/post-execute ("Hook output"), UserPromptSubmit and SessionStart on agent/pre-step (the person's
// new messages; the first step), Stop on agent/turn-stopping (one more message, once a turn). Every
// command runs through ctx.shell with the session's sandbox policy, as kriya_verify runs a check. Files
// are re-read and re-hashed on every event, so an edit (the agent's too) stops them at once. Tool repair
// (HX11) replies on post-execute, so PreToolUse sees the model's own call (HXR-37). Off unless KRIYA_HOOKS=on.

export const name = "kriya-hooks"
export const inject = ["tools", "shell", "shellEnv"]
export const ROUTE = "/api/kriya.hooks"
const RECENT = 30

const text = (s) => createUserMessage({ content: [{ type: "text", text: s }], source: { kind: "kriya-hooks", form: "notice", summary: "hook" } })

/** The page's route: every hooks file of the open projects and the person's, with its commands */
export function hooksRoute({ projects = () => [], recent = [], home = kriyaHome() } = {}) {
  const known = () => [...projects().filter((p) => p.directory).map((p) => projectHooksFile(projectRoot(p.directory))), personalHooksFile(home), ...pluginHooksFiles(home)]
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        const file = String(body.file ?? "")
        // Only a file this page listed: never a path from anywhere else
        if (!known().includes(file)) return reply({ error: "That isn't one of your hooks files." }, 400)
        if (body.action === "trust") return reply({ trusted: trust(file, home) })
        if (body.action === "untrust") return (untrust(file, home), reply({ ok: true }))
        return reply({ error: "Unknown action." }, 400)
      }
      const files = []
      for (const p of projects().filter((x) => x.directory)) for (const f of loadHooks(projectRoot(p.directory), home).filter((x) => x.scope === "project")) files.push({ ...f, project: p.title })
      for (const f of loadHooks(null, home)) files.push({ ...f, project: null })
      return reply({ files: files.map(({ parsed, ...f }) => ({ ...f, commands: parsed ? commandsOf(parsed) : [], unsupported: parsed?.unsupported ?? [] })), recent })
    } catch (error) {
      if (error instanceof HooksError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Hooks couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx, env = process.env) {
  for (const seam of ["on", "shell", "shellEnv", "tools"]) if (!ctx?.[seam]) throw new Error(`kriya-hooks: the DSH seam ctx.${seam} is missing; hooks can't load.`)
  const home = kriyaHome()
  const rec = env.KRIYA_RUN_RECORD === "on"
  const recent = []
  const remember = (entry) => {
    recent.unshift({ at: new Date().toISOString(), ...entry })
    recent.length = Math.min(recent.length, RECENT)
  }
  const sandboxPolicy = ctx.shell.sandboxMode === undefined ? undefined : ctx.get("sandboxPolicy")
  const cwdOf = (agent) => agent?.session?.header?.cwd
  // Exactly as kriya_verify and diagnostics run a command: ctx.shell, the session's folder and sandbox policy
  const runner = (agent, exec) => async (line, { timeoutMs, stdin }) => {
    const policy = sandboxPolicy?.resolve({ session: agent.session })
    const spec = ctx.shell.resolve({ command: line, workdir: cwdOf(agent), timeoutMs, ...(stdin !== undefined && { stdin }), dshEnv: ctx.shellEnv.collect(exec ?? { agent }), ...(policy !== undefined && { sandboxPolicy: policy }) })
    const result = await (await ctx.shell.execute(spec)).result()
    return { exitCode: result.timedOut ? null : result.exitCode, timedOut: result.timedOut, stdout: result.stdout.text, stderr: result.stderr.text }
  }
  const files = (agent) => loadHooks(projectRoot(cwdOf(agent)), home)
  const note = (agent, kind, fields) => rec && cwdOf(agent) && record(cwdOf(agent), agent.session.id, kind, fields)
  const failures = (agent, event, r) => r.failed.length && note(agent, "hooks", { event, failed: r.failed.length, timedOut: r.failed.filter((f) => f.timedOut).length })
  // Silent-failure guard: once a session, the hooks it will run, or why none
  const told = new Set()
  ctx.on("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    if (!id || told.has(id) || !cwdOf(agent)) return
    told.add(id)
    const all = files(agent)
    const trusted = all.filter((f) => f.trusted)
    if (trusted.length) note(agent, "engine", { engine: "hooks", files: trusted.length })
    for (const f of all.filter((x) => !x.trusted)) note(agent, "skip", { engine: "hooks", reason: f.error ? `hooks file refused: ${f.error}` : "hooks:untrusted (changed since you trusted it, or never trusted: kriya hooks trust)", scope: f.scope })
    if (!all.length) note(agent, "skip", { engine: "hooks", reason: "no hooks file (.kriya/hooks.json or ~/.kriya/hooks.json)" })
  })
  ctx.on("tools/pre-execute", async (exec, next) => {
    const agent = exec.agent
    if (!agent || !cwdOf(agent)) return next()
    const list = hooksFor(files(agent), "PreToolUse", exec.name)
    if (!list.length) return next()
    const r = await runHooks(list, { payload: hookPayload({ event: "PreToolUse", session: agent.session.id, cwd: cwdOf(agent), tool: exec.name, input: exec.arguments }), path: exec.arguments?.file_path, run: runner(agent, exec), limit: LIMITS.reason })
    failures(agent, "PreToolUse", r)
    if (r.blocked) {
      note(agent, "hooks", { event: "PreToolUse", blocked: exec.name })
      remember({ event: "PreToolUse", tool: exec.name, blocked: r.blocked })
      // Block only: a hook can deny a call, never allow one (HXD-12)
      return { kind: "deny", reason: `A hook of yours blocked this: ${r.blocked}` }
    }
    return next()
  })
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next()
    const agent = exec.agent
    if (!agent || !cwdOf(agent) || decision?.kind !== "accept") return decision
    const list = hooksFor(files(agent), "PostToolUse", exec.name)
    if (!list.length) return decision
    const output = (decision.content ?? result?.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("\n")
    const r = await runHooks(list, { payload: hookPayload({ event: "PostToolUse", session: agent.session.id, cwd: cwdOf(agent), tool: exec.name, input: exec.arguments, output }), path: exec.arguments?.file_path, run: runner(agent, exec), limit: LIMITS.post })
    failures(agent, "PostToolUse", r)
    if (!r.text) return decision
    note(agent, "hooks", { event: "PostToolUse", chars: r.text.length })
    if (Object.hasOwn(decision, "value")) return decision
    const content = decision.content ?? result?.content ?? []
    return { ...decision, content: [...content, { type: "text", text: `Hook output:\n${r.text}` }] }
  })
  // UserPromptSubmit and SessionStart: at the step that takes the person's message in
  const started = new Set()
  ctx.on("agent/pre-step", async (event, next) => {
    const decision = await next()
    const agent = event?.agent
    if (decision?.kind !== "enter" || !agent || !cwdOf(agent)) return decision
    let messages = decision.messages
    const all = files(agent)
    const sid = agent.session.id
    if (!started.has(sid)) {
      started.add(sid)
      const list = hooksFor(all, "SessionStart")
      if (list.length) {
        const r = await runHooks(list, { payload: hookPayload({ event: "SessionStart", session: sid, cwd: cwdOf(agent) }), run: runner(agent), limit: LIMITS.start })
        failures(agent, "SessionStart", r)
        if (r.text) messages = [text(`Session start (your hooks):\n${r.text}`), ...messages]
      }
    }
    const prompts = hooksFor(all, "UserPromptSubmit")
    if (!prompts.length) return messages === decision.messages ? decision : { ...decision, messages }
    const out = []
    for (const m of messages) {
      out.push(m)
      if (m?.source?.kind !== "user") continue
      const prompt = (Array.isArray(m.content) ? m.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n")
      const r = await runHooks(prompts, { payload: hookPayload({ event: "UserPromptSubmit", session: sid, cwd: cwdOf(agent), prompt }), run: runner(agent), limit: LIMITS.prompt })
      failures(agent, "UserPromptSubmit", r)
      if (r.blocked) {
        // Held: the message never reaches the model; the person sees why on the Hooks page and in the terminal
        out.pop()
        note(agent, "hooks", { event: "UserPromptSubmit", held: true })
        remember({ event: "UserPromptSubmit", held: r.blocked })
        ctx.logger?.("kriya-hooks")?.warn?.(`A hook held your message: ${r.blocked}`)
      } else if (r.text) out.push(text(`Context from your hooks:\n${r.text}`))
    }
    if (!out.some((m) => m?.source?.kind === "user") && messages.some((m) => m?.source?.kind === "user")) return { kind: "reject" }
    return { ...decision, messages: out }
  })
  const stopped = new Map()
  ctx.on("agent/turn-stopping", async ({ agent, turn }) => {
    if (!agent || !cwdOf(agent) || stopped.get(agent) === turn) return
    const list = hooksFor(files(agent), "Stop")
    if (!list.length) return
    const r = await runHooks(list, { payload: hookPayload({ event: "Stop", session: agent.session.id, cwd: cwdOf(agent) }), run: runner(agent), limit: LIMITS.stop })
    failures(agent, "Stop", r)
    if (!r.blocked) return
    // Once a turn, like the Swarm nudge
    stopped.set(agent, turn)
    note(agent, "hooks", { event: "Stop", continued: true })
    agent.steer(text(`Your hook asks for more before you finish:\n${r.blocked.slice(0, LIMITS.stop)}`))
  })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: hooksRoute({ projects: () => projectsOf(ctx.get("workspaceRegistry")), recent, home }) })))
}

