import { createActivityStore } from "../../src/activity-ui.js"
import { planStatus, stepLabel } from "../../src/loop.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { swarmBoard } from "../../src/swarm.js"
import { currentVerdict, readProgress } from "../../src/verify.js"
import { summarizeCheckFailure } from "../loop/index.js"

// Kriya Harness live step checklist & collapsible activity UI, node half
// (switch `activity-ui`, KRIYA_ACTIVITY_UI). Strictly default-off: when the
// switch is off, the bundle row is disabled so no listener or route mounts.
// Observe-only: wraps no request/prompt/approval/tool return value.

export const name = "kriya-activity-ui"
export const inject = []
export const ROUTE = "/api/kriya.activity"

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

export function activityRoutes({ store, folderOf = async () => undefined } = {}) {
  return {
    [ROUTE]: async (request) => {
      if (request.method !== "GET") return reply({ error: "Method not allowed." }, 405)
      const session = String(new URL(request.url).searchParams.get("session") ?? "")
      if (!session || session.length > 200 || !/^[A-Za-z0-9_-]{1,200}$/.test(session)) {
        return reply({ error: "Which session?" }, 400)
      }
      try {
        const cwd = await folderOf(session)
        const snap = await store.snapshot(session, { cwd })
        if (!snap) return reply({ error: "That session isn't known here." }, 404)
        return reply(snap)
      } catch {
        return reply({ error: "Kriya couldn't read activity for this session." }, 500)
      }
    },
  }
}

export function apply(ctx, env = process.env) {
  for (const seam of ["on", "inject", "effect"]) {
    if (typeof ctx?.[seam] !== "function") {
      throw new Error(`kriya-activity-ui: the DSH seam ctx.${seam} is missing; activity UI can't load.`)
    }
  }
  const home = kriyaHome()
  const cwdOf = (id) => ctx.get("sessions")?.get?.(id)?.header?.cwd
  const store = createActivityStore({
    cwdOf,
    ownerOf: (childId, leadId) => Boolean(ctx.get("agents")?.isOwnedBy?.(childId, leadId)),
    planOf: (cwd, id) => planStatus(cwd, id),
    progressOf: (cwd, id) => readProgress(projectRoot(cwd), id),
    verdictOf: (cwd, id) => currentVerdict(cwd, id),
    swarmOf: swarmBoard,
    summarize: summarizeCheckFailure,
    labelForStep: stepLabel,
    recordEngine: (cwd, id) => record(cwd, id, "engine", { engine: "activity-ui" }, { home }),
    env,
  })
  ctx.effect(() => () => store.dispose(), "kriya-activity-ui: store")
  ctx.on("agent/created", (event) => store.created(event))
  ctx.on("agent/status", (event) => store.status(event))
  ctx.on("agent/assistant-stream", (event) => store.assistantStream(event))
  ctx.on("tools/pre-execute", (exec, next) => {
    try {
      store.preExecute(exec)
    } catch {
      // Activity view must never interrupt tool execution
    }
    return next()
  })
  ctx.on("tools/result", (exec, result) => {
    try {
      store.toolResult(exec, result)
    } catch {
      // Activity view must never interrupt tool results
    }
  })
  ctx.on("llm/stream", (options, next) => {
    const id = options?.sessionId
    const cwd = id && cwdOf(id)
    const stream = next()
    if (!id || options?.purpose) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk?.type === "usage") {
          try {
            store.usage(id, chunk.usage, cwd)
          } catch {
            // Observe-only metering
          }
        }
        yield chunk
      }
    })()
  })
  ctx.on("session/event", (session, event) => store.sessionEvent(session, event))
  ctx.on("session/disposed", (session) => store.disposed(session))

  const folderOf = async (id) => cwdOf(id) ?? (await ctx.get("sessionPersistence")?.stat?.(id))?.header?.cwd
  const routes = activityRoutes({ store, folderOf })
  ctx.inject(["connection"], (web) => {
    for (const [path, fetch] of Object.entries(routes)) {
      web.effect(() => web.connection.fetch.register({ path, methods: ["GET"], requestBody: "buffered", fetch }))
    }
  })
}
