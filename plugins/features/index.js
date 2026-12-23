import { instructionsFile } from "../../src/plugins-compat.js"
import { projectRoot } from "../../src/skill-switches.js"
import { mergedOn, SWITCHES } from "../../src/modes.js"
import { featureMatrix } from "../../src/features.js"
import { record, recordedPath } from "../../src/runrecord.js"

// Harness 3.0 features (Kriya-Tavi docs/kriya-harness/upgrade_3.0/ARCHITECTURE.md):
// the run record v3 (switch run-record, src/runrecord.js). Its row is disabled
// unless KRIYA_RUN_RECORD=on, so off, this file never loads. Observe-only: the
// listeners read DSH's events (session start, each tool's final outcome, usage
// chunks, agent spans) and never change a request, a tool result or a prompt.

export const name = "kriya-features"
export const inject = ["sessions"]

const TARGET_KEYS = ["file_path", "path", "filePath"]
const SILENT = new Set(["best-of-n", "swarm2"])

/** The switches on in this process, by flag */
export const switchesOn = (env = process.env) => SWITCHES.filter(([, variable]) => env[variable] === "on").map(([flag]) => flag)

/** What a tool's final outcome is recorded as: name, the project file it acted on, exit, size; never its content */
export function toolEvent(exec, result, cwd) {
  let args = exec?.arguments
  if (typeof args === "string") {
    try {
      args = JSON.parse(args)
    } catch {
      args = undefined
    }
  }
  const target = args && typeof args === "object" ? TARGET_KEYS.map((k) => args[k]).find((v) => typeof v === "string") : undefined
  const value = result?.value && typeof result.value === "object" ? result.value : {}
  const bytes = (result?.content ?? []).reduce((n, block) => n + (typeof block?.text === "string" ? Buffer.byteLength(block.text) : 0), 0)
  return {
    name: String(exec?.name ?? ""),
    ...(target && { path: recordedPath(cwd, target) }),
    ok: result?.isError !== true,
    ...(result?.isError && result.error?.code && { code: String(result.error.code) }),
    ...(Number.isInteger(value.exitCode) && { exit: value.exitCode }),
    ...(typeof value.status === "string" && { status: value.status }),
    bytes,
  }
}

/**
 * The recorder, apart from DSH so tests drive it: `cwdOf(sessionId)` finds a
 * session's folder. @returns the listeners DSH calls
 */
export function recorder({ cwdOf, write = record, env = process.env }) {
  const started = new Set()
  const start = (id, cwd, model) => {
    if (started.has(id)) return
    started.add(id)
    if (started.size > 500) started.delete(started.keys().next().value)
    write(cwd, id, "session", {
      model,
      mode: env.KRIYA_APPROVAL && env.KRIYA_SANDBOX ? `${env.KRIYA_SANDBOX}/${env.KRIYA_APPROVAL}` : undefined,
      work: env.KRIYA_WORK,
      standalone: env.KRIYA_STANDALONE === "on" || undefined,
      switches: switchesOn(env),
    })
    // Silent-failure guard (CHANGE_IMPACT §5): a 3.0 switch that is on but can't work here says why, once a session
    // Engines that have no hook of their own to say why they're inert (the others record their own skip, once)
    for (const row of featureMatrix({ env })) if (row.state === "unavailable" && SILENT.has(row.switch)) write(cwd, id, "skip", { engine: row.switch, reason: row.reason })
    // Claude Code compatibility (HX14, HXS-9): DSH loads CLAUDE.md when AGENTS.md is missing; say which file it was
    if (mergedOn("KRIYA_CC_COMPAT", env)) write(cwd, id, "engine", { engine: "cc-compat", instructions: instructionsFile(projectRoot(cwd)) ?? "none" })
    // The governor lives in the launcher's relay: this host either has one (its own or a parent's) or says why not
    if (env.KRIYA_GOVERNOR === "on") {
      const relay = env.KRIYA_GOVERNOR_RELAY || env.KRIYA_GOVERNOR_URL
      write(cwd, id, relay ? "engine" : "skip", { engine: "governor", ...(relay ? { child: Boolean(env.KRIYA_GOVERNOR_URL) } : { reason: "no local relay (KRIYA_RELAY=off)" }) })
    }
  }
  return {
    stream(options, next) {
      const id = options?.sessionId
      const cwd = id && cwdOf(id)
      const stream = next()
      // Auxiliary calls (titles, compaction) aren't the session's work
      if (!cwd || options.purpose) return stream
      start(id, cwd, options.model)
      return (async function* () {
        for await (const chunk of stream) {
          if (chunk?.type === "usage") write(cwd, id, "usage", { model: options.model, ...chunk.usage })
          yield chunk
        }
      })()
    },
    result(exec, result) {
      const session = exec?.agent?.session
      const cwd = session?.header?.cwd
      if (typeof session?.id !== "string" || !cwd) return
      write(cwd, session.id, "tool", { agent: String(exec.agent.id), ...toolEvent(exec, result, cwd) })
    },
    agent({ agent }, kind) {
      const session = agent?.session
      const cwd = session?.header?.cwd
      if (typeof session?.id !== "string" || !cwd) return
      write(cwd, session.id, kind, { agent: String(agent.id) })
    },
  }
}

export function apply(ctx) {
  const r = recorder({ cwdOf: (id) => ctx.sessions.get(id)?.header?.cwd })
  ctx.on("llm/stream", (options, next) => r.stream(options, next))
  ctx.on("tools/result", (exec, result) => void r.result(exec, result))
  ctx.on("agent/created", (event) => r.agent(event, "agent:start"))
  ctx.on("agent/status", (event) => {
    if (event?.status === "idle") r.agent(event, "agent:idle")
  })
}
