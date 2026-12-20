import { projectsOf } from "../mission/index.js"
import { kriyaHome } from "../../src/paths.js"
import { record } from "../../src/runrecord.js"
import { filterRows, GROUPS, projectSettings, resetSettings, saveSetting, SettingsError, settingsRows } from "../../src/settings-panel.js"

// The Settings page, node half (Harness 3.1, switch settings-panel). One route: GET every switch grouped
// (search `q`, chip `state`) and the chosen project's read-only settings; POST saves one SAVED_SWITCHES
// switch or resets to defaults after the person typed "reset". Nothing here trusts hooks or MCP servers,
// changes skills or starts anything. Off unless KRIYA_SETTINGS_PANEL=on (the row is disabled).

export const name = "kriya-settings-panel"
export const inject = []
export const ROUTE = "/api/kriya.settings"

export function settingsRoute({ env = process.env, home = kriyaHome(), projects = () => [] } = {}) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  return async (request) => {
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        if (body.action === "save") return reply({ saved: saveSetting(String(body.switch ?? ""), body.on, home), note: "Saved for this computer: it applies the next time Kriya Harness starts." })
        if (body.action === "reset") return reply(resetSettings(body.confirm, home))
        throw new SettingsError("Unknown action.")
      }
      const url = new URL(request.url)
      const rows = settingsRows({ env, home })
      const shown = filterRows(rows, { q: url.searchParams.get("q") ?? "", state: url.searchParams.get("state") ?? "" })
      const list = projects().filter((p) => p.directory)
      const chosen = list.find((p) => p.id === url.searchParams.get("project")) ?? list[0]
      return reply({
        standalone: env.KRIYA_STANDALONE === "on",
        total: rows.length,
        groups: GROUPS.map(([id, title, note]) => ({ id, title, note, rows: shown.filter((r) => r.group === id) })).filter((g) => g.rows.length),
        projects: list.map(({ id, title }) => ({ id, title })),
        project: chosen ? { id: chosen.id, title: chosen.title, ...projectSettings(chosen.directory, { env, home }) } : null,
      })
    } catch (error) {
      if (error instanceof SettingsError || error instanceof SyntaxError) return reply({ error: error.message }, 400)
      return reply({ error: "Kriya couldn't do that; see the terminal." }, 500)
    }
  }
}

export function apply(ctx, env = process.env) {
  if (typeof ctx?.inject !== "function") throw new Error("kriya-settings-panel: the DSH seam ctx.inject is missing; the Settings page can't load.")
  const home = kriyaHome()
  const told = new Set()
  ctx.on?.("agent/created", ({ agent }) => {
    const id = agent?.session?.id
    const cwd = agent?.session?.header?.cwd
    if (env.KRIYA_RUN_RECORD !== "on" || !id || !cwd || told.has(id) || agent.session.header?.delegationDepth) return
    told.add(id)
    record(cwd, id, "engine", { engine: "settings-panel" })
  })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: settingsRoute({ env, home, projects: () => projectsOf(ctx.get("workspaceRegistry")) }) })))
}
