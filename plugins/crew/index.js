import { crewBoard, CrewError, progressByProject, setPin } from "../../src/crew.js"
import { liveBuild } from "../../src/loop.js"
import { kriyaHome } from "../../src/paths.js"

// Crew, node half (Kriya-Tavi docs/kriya-harness/crew/CREW.md): two routes
// inside Connection's fence, as plugins/runstrip. GET reads the loop's ledger
// only. POST is the person's own click pinning a project's lead role: never
// an agent tool, and only for a project already in the ledger.

export const name = "kriya-crew"
export const inject = ["connection", "agents"]

export const ROUTES = { board: "/api/kriya.crew", pin: "/api/kriya.crew.pin" }

/** @param {{ running: () => string[], liveOf?: (id: string) => any, home?: string }} host */
export function handlers(host) {
  const liveOf = host.liveOf ?? liveBuild
  const home = () => host.home ?? kriyaHome()
  return {
    async board() {
      const live = new Map()
      for (const id of host.running()) {
        const record = liveOf(id)
        if (record) live.set(id, record)
      }
      return crewBoard({ home: home(), live })
    },
    async pin(request) {
      if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) throw new CrewError("Send JSON.")
      const body = (await request.json().catch(() => null)) ?? {}
      const root = body.root
      if (!progressByProject(home(), Infinity).some((p) => p.root === root)) throw new CrewError("That project isn't one Kriya has worked in here.")
      const pins = setPin(root, body.role ?? null, home())
      return { root, pin: pins[root] ?? null }
    },
  }
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

export async function answer(route, request, log = () => {}) {
  try {
    return reply(await route(request))
  } catch (error) {
    if (error instanceof CrewError) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't read this; see the terminal for details." }, 500)
  }
}

export function apply(ctx) {
  const routes = handlers({ running: () => [...(ctx.agents.list?.() ?? [])].map((a) => String(a.id)) })
  const log = (error) => ctx.logger("kriya-crew").warn(error)
  const register = (path, method, route) => ctx.effect(() => ctx.connection.fetch.register({ path, methods: [method], requestBody: "buffered", fetch: (request) => answer(route, request, log) }))
  register(ROUTES.board, "GET", routes.board)
  register(ROUTES.pin, "POST", routes.pin)
}
