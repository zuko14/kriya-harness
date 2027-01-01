import { createUserMessage } from "@deepseek-ai/dsh-llm"

import { LARGE_WINDOW_NOTE, CompactError, DSH_DEFAULTS, effectiveSettings, focusNote, FOCUS_CHARS, PRESETS, RETAIN, sanitizeFocus, saveCompact, THRESHOLD } from "../../src/compact-controls.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"

// Compaction controls, node half (Harness 3.1, switch compact-controls; Kriya-Tavi REAUDIT HXR-67).
// `/compact-focus <what to keep>` and the Context tab's "Compact now with focus" run DSH's own manual
// compaction (ctx.compaction.compactNow, as /compact does) and then add the person's focus as a verbatim
// note through Agent.inject: compactNow takes no instructions, so the focus reaches the model on the next
// step, right after DSH's checkpoint. DSH's /compact is never shadowed. The route serves and saves the
// person's settings (src/compact-controls.js); auto, threshold and retain apply on next start
// (HXD-25, approved 2026-12-20). Off unless KRIYA_COMPACT_CONTROLS=on (the row is disabled).

export const name = "kriya-compact-controls"
// compaction is looked up per agent: in the Web UI it lives in each agent preset's own scope (isolate:
// compaction, REAUDIT HXR-67), so a root-level inject would leave this plugin pending there forever
export const inject = ["commands"]
export const ROUTE = "/api/kriya.context.compact"
export const COMMAND = "compact-focus"
export const SCOPE_NOTE =
  "Auto-compact, threshold and retain apply on next start (Kriya's presets and headless kriya run; DSH's standard and ptc presets keep DSH defaults). Project settings apply when Kriya starts from that project folder. Compact now with a focus works today. " + LARGE_WINDOW_NOTE

const note = (text) => createUserMessage({ content: [{ type: "text", text }], source: { kind: "kriya-compact-controls", form: "notice", summary: "compaction focus" } })

/** One manual compaction with a focus, apart from DSH so tests drive it with their own agent and compaction */
export async function compactWithFocus({ compaction, agent, focus, signal, commandId, runCompact, onDone = () => {} }) {
  if (!agent) throw new CompactError("This session isn't open: open it, then compact.")
  const text = sanitizeFocus(focus)
  // The Web UI's presets isolate compaction in their own group (REAUDIT HXR-74): there DSH's own scoped /compact
  // runs it, through the documented commands.execute, and its result says whether anything was compacted
  if (typeof compaction?.compactNow !== "function" && typeof runCompact === "function") {
    const run = await runCompact(agent, signal ?? new AbortController().signal)
    if (!run) throw new CompactError("This session has no /compact, so it can't compact now.")
    if (run.result.kind === "error") throw new CompactError(run.result.text)
    const compacted = run.result.sourceEventSeq !== undefined
    if (compacted && text) agent.inject(note(focusNote(text)))
    onDone({ via: "command", compacted, focus: compacted && Boolean(text) })
    const said = run.result.text ?? (compacted ? "Compacted." : "No compactable history yet.")
    return { compacted, focus: compacted && Boolean(text), text: `${said}${compacted ? (text ? " Your focus is kept as a note after the checkpoint." : "") : " The focus wasn't added."}` }
  }
  if (typeof compaction?.compactNow !== "function") throw new CompactError("Compaction isn't loaded for this session, so it can't compact now.")
  const result = await compaction.compactNow(agent, signal ?? new AbortController().signal, commandId)
  if (result === null) {
    onDone({ compacted: 0, focus: false })
    return { compacted: 0, tokens: 0, focus: false, text: "No compactable history yet; the focus wasn't added." }
  }
  if (text) agent.inject(note(focusNote(text)))
  onDone({ compacted: result.shadowedSeqs.length, tokens: result.shadowedTokenCount, focus: Boolean(text) })
  return {
    compacted: result.shadowedSeqs.length,
    tokens: result.shadowedTokenCount,
    focus: Boolean(text),
    text: `Compacted ${result.shadowedSeqs.length} history items (~${result.shadowedTokenCount} tokens).${text ? " Your focus is kept as a note after the checkpoint." : ""}`,
  }
}

/** The route, apart from DSH so tests call it directly */
export function compactRoute({ home = kriyaHome(), cwdOf, agentOf, compaction, compactionOf = () => compaction, runCompact, onDone }) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  const sessionOf = (value) => {
    const id = typeof value === "string" ? value : ""
    if (!id || id.length > 200) throw new CompactError("Which session?")
    return id
  }
  return async (request) => {
    try {
      if (request.method === "GET") {
        const session = new URL(request.url).searchParams.get("session")
        const cwd = session && session.length <= 200 ? cwdOf(session) : undefined
        return reply({ settings: effectiveSettings(cwd, home), project: Boolean(cwd), applied: true, scope: SCOPE_NOTE, defaults: DSH_DEFAULTS, presets: PRESETS, limits: { threshold: THRESHOLD, retain: RETAIN, focus: FOCUS_CHARS } })
      }
      const body = JSON.parse((await request.text()) || "{}")
      if (body.action === "save") {
        const cwd = body.scope === "project" ? cwdOf(sessionOf(body.session)) : undefined
        if (body.scope === "project" && !cwd) throw new CompactError("This session's folder isn't known.")
        saveCompact(body.settings ?? {}, { scope: body.scope, cwd, home })
        return reply({ settings: effectiveSettings(cwd, home), saved: true, applied: true, scope: SCOPE_NOTE })
      }
      if (body.action === "compact") {
        const session = sessionOf(body.session)
        const agent = agentOf(session)
        const done = await compactWithFocus({ compaction: compactionOf(agent), agent, focus: body.focus, runCompact, onDone: (e) => onDone?.(session, e) })
        return reply(done)
      }
      throw new CompactError("Unknown action.")
    } catch (error) {
      if (error instanceof CompactError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      // DSH's ManualCompactionError: busy, cancelled, summary, …; its message is DSH's own and safe to show
      if (error?.name === "ManualCompactionError" || typeof error?.code === "string") return reply({ error: error.code === "busy" ? "Kriya can compact only while the agent is idle: wait for the turn to finish." : String(error.message).slice(0, 300) }, 409)
      return reply({ error: "Kriya couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx, env = process.env) {
  for (const seam of ["commands", "on"]) if (!ctx?.[seam]) throw new Error(`kriya-compact-controls: the DSH seam ctx.${seam} is missing; compaction controls can't load.`)
  // The agent's own compaction (Web UI presets) first, else the root's (headless profiles)
  const compactionOf = (agent) => agent?.ctx?.get?.("compaction") ?? ctx.get("compaction")
  // DSH's own /compact for this agent (its preset's scoped one in the Web UI), never a copy of it
  const runCompact = typeof ctx.commands.execute === "function" ? (agent, signal) => ctx.commands.execute(agent, "/compact", [], signal) : undefined
  const home = kriyaHome()
  const rec = env.KRIYA_RUN_RECORD === "on"
  const cwdById = (id) => ctx.get("agents")?.get?.(id)?.session?.header?.cwd ?? ctx.get("sessions")?.get?.(id)?.header?.cwd
  const recordDone = (id, event) => {
    const cwd = cwdById(id)
    if (rec && cwd) record(cwd, id, "compact", { engine: "compact-controls", ...event })
  }
  // Silent-failure guard: the engine is there for each lead session
  const told = new Set()
  ctx.on("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = agent?.session?.header?.cwd
    if (!rec || !id || !cwd || told.has(id) || agent.session.header?.delegationDepth) return
    told.add(id)
    record(cwd, id, "engine", { engine: "compact-controls", applied: true })
  })
  ctx.commands.register({
    name: COMMAND,
    description: "Compact older history now, then keep your focus as a note (DSH's /compact takes no arguments)",
    input: { hint: "<what to keep in view>" },
    handler: async ({ agent, rawInput = "", signal, commandId }) => {
      try {
        const focus = sanitizeFocus(rawInput) || effectiveSettings(agent?.session?.header?.cwd, home).defaultFocus.value
        if (!focus) return { kind: "error", text: `Usage: /${COMMAND} <what to keep in view> (at most ${FOCUS_CHARS} characters), or set a default focus in the Context tab.` }
        const done = await compactWithFocus({ compaction: compactionOf(agent), agent, focus, signal, commandId, runCompact, onDone: (e) => recordDone(agent.session.id, e) })
        return { kind: "success", text: done.text }
      } catch (error) {
        if (error instanceof CompactError) return { kind: "error", text: error.message }
        if (error?.code === "busy") return { kind: "error", text: "Compaction is unavailable while the agent is working; try again when it's idle." }
        if (signal?.aborted) return { kind: "error", text: "Compaction cancelled." }
        if (typeof error?.code === "string") return { kind: "error", text: String(error.message).slice(0, 300) }
        throw error
      }
    },
  })
  const route = compactRoute({ home, cwdOf: cwdById, agentOf: (id) => ctx.get("agents")?.get?.(id), compactionOf, runCompact, onDone: recordDone })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: route })))
}
