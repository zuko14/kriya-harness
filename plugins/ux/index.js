import { projectsOf } from "../mission/index.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { addressMessage, approvePlan, buildModes, diffCommentsMessage, featuresPage, parsePlan, planCommentsMessage, planVersions, readFindings, recordFindings, recordPlan, saveFeature, UxError } from "../../src/ux.js"
import { workOf } from "../../src/work.js"

// The Harness 3.0 interface consolidation, node half (HX16; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/UX_SPEC.md §3, §7, §8, §11). At the end of a lead agent's turn
// (agent/turn-stopping, observe only: it never adds a message or decides anything for the turn), a
// Design answer holding the whole plan is kept as the next version and a Review or Security answer's
// findings are checked by code (a file:line that doesn't exist is dropped and counted). The routes
// serve the Plan and Findings tabs and the Kriya features page; they build the person's messages, and
// the browser sends them through DSH's own session API as the person's prompt. Off unless KRIYA_STEER=on.

export const name = "kriya-ux"
export const inject = []
export const ROUTES = { ux: "/api/kriya.ux", features: "/api/kriya.features" }

// `null`, an array or a number is a bad request (400), not a crash (500)
const objectBody = (text) => {
  const body = JSON.parse(text || "{}")
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new UxError("Send a JSON object.")
  return body
}
const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
const isLead = (agent) => agent && !agent.session?.header?.delegationDepth

/** The turn-end recorder, apart from apply so tests drive it with their own events */
export function uxRecorder({ home = kriyaHome(), env = process.env, mode = workOf } = {}) {
  const texts = new WeakMap()
  const told = new Set()
  const done = new WeakMap()
  return {
    created({ agent }) {
      const id = agent?.session?.id
      const cwd = agent?.session?.header?.cwd
      if (!isLead(agent) || !id || !cwd || told.has(id) || env.KRIYA_RUN_RECORD !== "on") return
      told.add(id)
      if (told.size > 500) told.delete(told.keys().next().value)
      record(cwd, id, "engine", { engine: "steer" }, { home })
    },
    stream({ agent, frame }) {
      if (!isLead(agent)) return
      if (frame?.type === "start") texts.set(agent, "")
      else if (frame?.type === "chunk" && frame.chunk?.type === "text-delta") texts.set(agent, (texts.get(agent) ?? "") + frame.chunk.text)
    },
    stopping({ agent, turn }) {
      if (!isLead(agent) || done.get(agent) === turn) return undefined
      done.set(agent, turn)
      const which = mode(agent)
      const text = texts.get(agent)
      const id = agent.session?.id
      const cwd = agent.session?.header?.cwd
      if (!text || !id || !cwd) return undefined
      if (which === "design") return { plan: recordPlan(id, text, { home }) }
      if (which === "review" || which === "security") return { findings: recordFindings(id, which, projectRoot(cwd), text, { home }) }
      return undefined
    },
  }
}

/** The routes, apart from DSH so tests call them directly */
export function uxRoutes({ home = kriyaHome(), env = process.env, folderOf = async () => undefined, isRunning = () => false, workspaceOf = () => undefined } = {}) {
  const sessionOf = (value) => {
    const id = String(value ?? "")
    if (!id || id.length > 200) throw new UxError("Which session?")
    return id
  }
  const version = (session, v) => {
    const found = planVersions(session, home).find((x) => x.v === Number(v))
    if (!found) throw new UxError("That plan version isn't here.")
    return found
  }
  const guard = (handler) => async (request) => {
    try {
      return reply(await handler(request))
    } catch (error) {
      if (error instanceof UxError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Kriya couldn't do that; see the terminal." }, 500)
    }
  }
  return {
    [ROUTES.ux]: guard(async (request) => {
      if (request.method === "GET") {
        const params = new URL(request.url).searchParams
        const session = sessionOf(params.get("session"))
        // The steer hint polls only this
        if (params.get("only") === "running") return { running: isRunning(session) }
        return {
          running: isRunning(session),
          plans: planVersions(session, home).map((v) => ({ ...v, sections: parsePlan(v.text), approve: approvePlan(v) })),
          findings: readFindings(session, home),
          modes: buildModes(),
        }
      }
      const body = objectBody(await request.text())
      if (body.action === "diff-comments") return { message: diffCommentsMessage(body.comments) }
      const session = sessionOf(body.session)
      if (body.action === "comments") return { message: planCommentsMessage(version(session, body.v), body.comments) }
      if (body.action === "approve") return approvePlan(version(session, body.v))
      if (body.action === "address") {
        const findings = readFindings(session, home)
        const cwd = await folderOf(session)
        if (!findings || !cwd) throw new UxError("No findings to address in this session.")
        const workspaceId = workspaceOf(cwd)
        if (!workspaceId) throw new UxError("This session's folder isn't a project open in Kriya Harness.")
        return { message: addressMessage(String(body.group), findings.findings), workspaceId }
      }
      throw new UxError("Unknown action.")
    }),
    [ROUTES.features]: guard(async (request) => {
      if (request.method === "POST") {
        const body = objectBody(await request.text())
        const saved = saveFeature(String(body.switch ?? ""), body.on, home)
        return { saved, note: "Saved for this computer: it applies the next time Kriya Harness starts." }
      }
      return featuresPage({ env, home })
    }),
  }
}

export function apply(ctx, env = process.env) {
  for (const seam of ["on", "inject"]) if (typeof ctx?.[seam] !== "function") throw new Error(`kriya-ux: the DSH seam ctx.${seam} is missing; the interface can't load.`)
  const home = kriyaHome()
  const recorder = uxRecorder({ home, env })
  const running = new Map()
  ctx.on("agent/created", (event) => recorder.created(event))
  ctx.on("agent/assistant-stream", (event) => recorder.stream(event))
  ctx.on("agent/turn-stopping", (event) => {
    try {
      recorder.stopping(event)
    } catch (error) {
      ctx.logger?.("kriya-ux")?.warn?.(error)
    }
  })
  ctx.on("agent/status", (event) => {
    const id = event?.agent?.session?.id
    if (typeof id !== "string" || !isLead(event.agent)) return
    running.set(id, event.status !== "idle")
    if (running.size > 500) running.delete(running.keys().next().value)
  })
  const folderOf = async (id) => ctx.get("sessions")?.get?.(id)?.header?.cwd ?? (await ctx.get("sessionPersistence")?.stat?.(id))?.header?.cwd
  const workspaceOf = (cwd) => projectsOf(ctx.get("workspaceRegistry")).find((p) => p.directory && projectRoot(p.directory) === projectRoot(cwd))?.id
  const routes = uxRoutes({ home, env, folderOf, workspaceOf, isRunning: (id) => running.get(id) === true })
  ctx.inject(["connection"], (web) => {
    for (const [path, fetch] of Object.entries(routes)) web.effect(() => web.connection.fetch.register({ path, methods: ["GET", "POST"], requestBody: "buffered", fetch }))
  })
}
