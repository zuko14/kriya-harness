import { addAutomation, applyEntry, AutomationError, automationsBlocked, discardEntry, loadAutomations, overview, removeAutomation, runAutomation, showEntry, startTimer } from "../../src/automations.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"

// Automations, node half (Harness 3.0 HX10, HXD-09; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §7). The timer runs while the Kriya host runs (no new service); the page's
// route lists definitions and the review queue, and takes the person's clicks: add, remove, run now,
// apply (to a new branch kriya/auto-<id>), discard. Nothing here pushes, merges or deploys, and no
// agent tool reaches it. Off unless KRIYA_AUTOMATIONS=on.

export const name = "kriya-automations"
export const inject = []
export const ROUTE = "/api/kriya.automations"

/** The route: overview (GET); the person's actions (POST) */
export function automationsRoute({ home = kriyaHome(), env = process.env, run } = {}) {
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        const id = String(body.id ?? "")
        if (body.action === "add") return reply({ added: addAutomation({ name: body.name, project: body.project, schedule: body.schedule, mode: body.mode, prompt: body.prompt, budget: body.budget === undefined ? undefined : Number(body.budget) }, home) })
        if (body.action === "remove") return (removeAutomation(id, home), reply({ removed: id }))
        if (body.action === "show") return reply({ entry: showEntry(id, home) })
        if (body.action === "apply") return reply({ branch: await applyEntry(id, { home }) })
        if (body.action === "discard") return (discardEntry(id, home), reply({ discarded: id }))
        if (body.action === "run") {
          const blocked = automationsBlocked(env)
          if (blocked) return reply({ error: `Automations can't run: ${blocked}.` }, 400)
          const def = loadAutomations(home).automations.find((a) => a.id === id)
          if (!def) return reply({ error: `There's no automation ${id}.` }, 404)
          // In the background: the page polls the queue
          // A failure (no git, a broken worktree) goes to the project's run record, as the timer's do
          runAutomation(def, { home, env, ...(run && { run }) }).catch((error) => {
            try {
              record(def.project, `automation-${def.id}`, "skip", { engine: "automations", reason: String(error?.message ?? error).slice(0, 300) }, { home })
            } catch {}
          })
          return reply({ started: id })
        }
        return reply({ error: "Unknown action." }, 400)
      }
      return reply({ ...overview(home), blocked: automationsBlocked(env) })
    } catch (error) {
      if (error instanceof AutomationError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Automations couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx) {
  for (const seam of ["inject", "effect"]) if (!ctx?.[seam]) throw new Error(`kriya-automations: the DSH seam ctx.${seam} is missing; automations can't load.`)
  // The web host only: never inside an automation's own child, never in headless runs or editors
  if (process.env.KRIYA_AUTOMATION_CHILD === "1" || ctx.get?.("profileContext")?.name !== "kriya") return
  // The timer: one tick a minute, each occurrence once; engine and skip events in the project's run record
  ctx.effect(() => startTimer(), "kriya-automations: timer")
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: automationsRoute() })))
}
