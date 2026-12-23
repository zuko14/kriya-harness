import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { projectsOf } from "../mission/index.js"
import { commandsOf, hookPayload, hooksFor, HooksError, LIMITS, loadHooks, parsePromptDecision, personalHooksFile, pluginHooksFiles, projectHooksFile, PROMPT_CALLS_PER_TURN, PROMPT_SYSTEM, promptInput, runHooks } from "../../src/hooks.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { windowsCommand } from "../../src/strict.js"
import { trust, untrust } from "../../src/trust.js"
import { hooksV2 } from "./v2.js"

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

export const text = (s) => createUserMessage({ content: [{ type: "text", text: s }], source: { kind: "kriya-hooks", form: "notice", summary: "hook" } })

/** The page's route: every hooks file of the open projects and the person's, with its commands */
export function hooksRoute({ projects = () => [], recent = [], home = kriyaHome(), v2 = false } = {}) {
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
      for (const p of projects().filter((x) => x.directory)) for (const f of loadHooks(projectRoot(p.directory), home, { v2 }).filter((x) => x.scope === "project")) files.push({ ...f, project: p.title })
      for (const f of loadHooks(null, home, { v2 })) files.push({ ...f, project: null })
      return reply({ files: files.map(({ parsed, ...f }) => ({ ...f, commands: parsed ? commandsOf(parsed) : [], unsupported: parsed?.unsupported ?? [] })), recent, ...(v2 && { v2: true }) })
    } catch (error) {
      if (error instanceof HooksError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Hooks couldn't do that; see the terminal." }, 500)
    }
  }
}

/** What a refusal covers, in the words the model reads after the hook's own reason */
const onlyThis = (tool) =>
  `Only this ${tool} call was refused; the rest of the task is still wanted. Don't repeat it or get around the rule another way: carry on with every part the rule doesn't cover, and say at the end what was refused and why.`

export function apply(ctx, env = process.env) {
  for (const seam of ["on", "shell", "shellEnv", "tools"]) if (!ctx?.[seam]) throw new Error(`kriya-hooks: the DSH seam ctx.${seam} is missing; hooks can't load.`)
  // Hooks v2 recursion guard: a Kriya started by one of the person's hook commands (only v2 sets this) runs no hooks
  if (env.KRIYA_HOOKS_SUBCALL === "1") {
    ctx.logger?.("kriya-hooks")?.warn?.("Started from a hook: hooks are off in this run so a hook can't start itself again.")
    return
  }
  const home = kriyaHome()
  const rec = env.KRIYA_RUN_RECORD === "on"
  // Hooks v2 (switch hooks-v2, REAUDIT HXR-68): off, every line below runs exactly as v1
  const v2 = env.KRIYA_HOOKS_V2 === "on"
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
    const spec = ctx.shell.resolve({ command: windowsCommand(line, { shell: ctx.shell.pwshPath, policy }), workdir: cwdOf(agent), timeoutMs, ...(stdin !== undefined && { stdin }), dshEnv: ctx.shellEnv.collect(exec ?? { agent }), ...(policy !== undefined && { sandboxPolicy: policy }) })
    const result = await (await ctx.shell.execute(spec)).result()
    return { exitCode: result.timedOut ? null : result.exitCode, timedOut: result.timedOut, stdout: result.stdout.text, stderr: result.stderr.text }
  }
  const files = (agent) => loadHooks(projectRoot(cwdOf(agent)), home, { v2 })
  const note = (agent, kind, fields) => rec && cwdOf(agent) && record(cwdOf(agent), agent.session.id, kind, fields)
  const failures = (agent, event, r) => r.failed.length && note(agent, "hooks", { event, failed: r.failed.length, timedOut: r.failed.filter((f) => f.timedOut).length })
  // v2: prompt hooks (a bounded model call with no tools and no session id, deny-only, PROMPT_CALLS_PER_TURN a turn) and the
  // subcall marker in every command's environment; v1: neither, so runHooks gets exactly v1's options
  const turns = new WeakMap()
  const promptRunner = (agent) => async (hook, payload) => {
    const turn = turns.get(agent) ?? { n: 0 }
    turns.set(agent, turn)
    if (++turn.n > PROMPT_CALLS_PER_TURN) throw Object.assign(new Error(`more than ${PROMPT_CALLS_PER_TURN} prompt hooks this turn`), { capped: true })
    const llm = ctx.get("llm")
    if (!llm?.stream) throw new Error("the model service isn't loaded")
    const header = agent?.session?.requestHeader?.()?.config
    const provider = header?.provider ?? agent?.options?.provider
    const allowed = String(env.KRIYA_ALLOWED_TIERS ?? "").split(",").filter(Boolean)
    const model = provider === "kriya" && (!allowed.length || allowed.includes(hook.model)) ? hook.model : (header?.model ?? agent?.options?.model)
    if (!provider || !model) throw new Error("no model to ask yet (send a message first)")
    let text = ""
    const signal = AbortSignal.timeout(hook.timeout * 1000)
    for await (const chunk of llm.stream({ provider, model, system: PROMPT_SYSTEM, messages: [{ role: "user", content: [{ type: "text", text: promptInput(hook, payload) }] }], maxTokens: 300, signal })) {
      if (chunk?.type === "text-delta") text += chunk.text
      else if (chunk?.type === "finish" && (chunk.reason?.kind === "error" || chunk.reason?.kind === "aborted")) throw Object.assign(new Error(String(chunk.reason.failure?.message ?? `the model call ${chunk.reason.kind === "aborted" ? "was stopped" : "failed"}`).slice(0, 120)), { timedOut: signal.aborted })
      if (text.length > 4000) break
    }
    const answer = parsePromptDecision(text)
    note(agent, "hooks", { type: "prompt", event: payload.hook_event_name, decision: answer.decision, model })
    return answer
  }
  const extras = (agent) => (v2 ? { prompt: promptRunner(agent), subcall: true } : {})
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
    const r = await runHooks(list, { payload: hookPayload({ event: "PreToolUse", session: agent.session.id, cwd: cwdOf(agent), tool: exec.name, input: exec.arguments }), path: exec.arguments?.file_path, run: runner(agent, exec), limit: LIMITS.reason, ...extras(agent) })
    failures(agent, "PreToolUse", r)
    if (r.blocked) {
      note(agent, "hooks", { event: "PreToolUse", blocked: exec.name })
      remember({ event: "PreToolUse", tool: exec.name, blocked: r.blocked })
      // Block only: a hook can deny a call, never allow one (HXD-12). Models read a bare refusal as the end of the job (R4-09)
      return { kind: "deny", reason: `A hook of yours blocked this: ${r.blocked}\n${onlyThis(exec.name)}` }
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
    const r = await runHooks(list, { payload: hookPayload({ event: "PostToolUse", session: agent.session.id, cwd: cwdOf(agent), tool: exec.name, input: exec.arguments, output }), path: exec.arguments?.file_path, run: runner(agent, exec), limit: LIMITS.post, ...extras(agent) })
    failures(agent, "PostToolUse", r)
    // Exit 2 after a tool ran: the tool can't be undone, but the objection reaches the model and the Hooks page
    if (r.blocked) remember({ event: "PostToolUse", tool: exec.name, held: r.blocked })
    const shown = [r.text, r.blocked && `A hook objected to this result (exit 2): ${r.blocked}`].filter(Boolean).join("\n")
    if (!shown) return decision
    note(agent, "hooks", { event: "PostToolUse", chars: shown.length, ...(r.blocked && { blocked: true }) })
    if (Object.hasOwn(decision, "value")) return decision
    const content = decision.content ?? result?.content ?? []
    return { ...decision, content: [...content, { type: "text", text: `Hook output:\n${shown}` }] }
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
    // Counted as started only once its first message got through (a held one starts it again next time)
    const starting = !started.has(sid)
    if (starting) {
      const list = hooksFor(all, "SessionStart")
      if (list.length) {
        const r = await runHooks(list, { payload: hookPayload({ event: "SessionStart", session: sid, cwd: cwdOf(agent) }), run: runner(agent), limit: LIMITS.start, ...extras(agent) })
        failures(agent, "SessionStart", r)
        if (r.text) messages = [text(`Session start (your hooks):\n${r.text}`), ...messages]
      }
    }
    const prompts = hooksFor(all, "UserPromptSubmit")
    if (!prompts.length) {
      if (starting) started.add(sid)
      return messages === decision.messages ? decision : { ...decision, messages }
    }
    const out = []
    for (const m of messages) {
      out.push(m)
      if (m?.source?.kind !== "user") continue
      const prompt = (Array.isArray(m.content) ? m.content : []).filter((p) => p?.type === "text").map((p) => p.text).join("\n")
      const r = await runHooks(prompts, { payload: hookPayload({ event: "UserPromptSubmit", session: sid, cwd: cwdOf(agent), prompt }), run: runner(agent), limit: LIMITS.prompt, ...extras(agent) })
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
    if (starting) started.add(sid)
    return { ...decision, messages: out }
  })
  const stopped = new Map()
  ctx.on("agent/turn-stopping", async ({ agent, turn }) => {
    if (v2) turns.delete(agent)
    if (!agent || !cwdOf(agent) || stopped.get(agent) === turn) return
    const list = hooksFor(files(agent), "Stop")
    if (!list.length) return
    const r = await runHooks(list, { payload: hookPayload({ event: "Stop", session: agent.session.id, cwd: cwdOf(agent) }), run: runner(agent), limit: LIMITS.stop, ...extras(agent) })
    failures(agent, "Stop", r)
    if (!r.blocked) return
    // Once a turn, like the Swarm nudge
    stopped.set(agent, turn)
    note(agent, "hooks", { event: "Stop", continued: true })
    agent.steer(text(`Your hook asks for more before you finish:\n${r.blocked.slice(0, LIMITS.stop)}`))
  })
  if (v2) hooksV2(ctx, { files, cwdOf, runner, extras, note, failures, remember })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: hooksRoute({ projects: () => projectsOf(ctx.get("workspaceRegistry")), recent, home, v2 }) })))
}
