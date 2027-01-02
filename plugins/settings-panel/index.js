import { createHash } from "node:crypto"
import { basename, join } from "node:path"
import { BudgetError, localBrowser, PRESETS, resolveBudget, activeLimits, capRevision, commitBudget, withBudgetLock, validLimits, VARIABLES } from "../../src/budget-settings.js"
import { OwnModelsError, ownFile, readOwn, setDailyCap } from "../../src/own-models.js"
import { dailyCap, parseCap, spendGuard } from "../../src/spend.js"
import { budgetRoot } from "../../src/skill-switches.js"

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

function budgetView(cwd, home, env, sessionId) {
  const path = budgetRoot(cwd)
  const { project: override, ...state } = resolveBudget(path, { home, env })
  const file = ownFile(home)
  let own
  try {
    own = readOwn(file,{strict:true})
  } catch(e) {
    if (!(e instanceof OwnModelsError)) throw e
    state.damaged = true
    state.error = state.error || e.message
    own = {}
  }
  const globalCap = own.dailyCapMicroUsd ?? null
  const projectCap = own.projectCaps?.[state.key] ?? null
  const cap = dailyCap({ env, file, project: state.key })
  const today = spendGuard({ file: join(home, "own-spend.json") }).today()
  const revision = createHash("sha256").update(JSON.stringify([capRevision(home), state.savedRevision, state.key, state.global, override, globalCap, projectCap])).digest("hex")
  return {
    ...state, active:activeLimits(sessionId), revision, override, presets: PRESETS, variables: VARIABLES, off: env.KRIYA_BUDGET === "off",
    project: { name: basename(path) || path, path },
    spend: { ...cap, globalCap, projectCap, today },
  }
}

async function budgetRequest(request, query, { env, home, projects, session, reply }) {
  if (!["GET","POST"].includes(request.method)) return reply({ error: "Use GET or POST." }, 405)
  if (!localBrowser(request) || request.headers.get("x-kriya-budget") !== "1")
    return reply({ error: "Budget settings require the local signed-in browser." }, 403)
  const bad = error => reply({ error }, 400)
  if (query.get("budget") !== "1" || [...query.keys()].some(k => !["budget", "session", "project"].includes(k) || query.getAll(k).length > 1) ||
      (query.has("project") && query.has("session"))) return bad("Choose one workspace.")
  const cwd = query.has("session") ? await session(query.get("session"))
    : query.has("project") ? projects().find(p => p.id === query.get("project"))?.directory : process.cwd()
  if (!cwd) return bad("Open the project again before editing its limits.")
  const snapshot = () => budgetView(cwd, home, env, query.get("session"))
  if (request.method === "GET") return withBudgetLock(home, () => reply(snapshot()))
  const raw = await request.text()
  if (raw.length > 4096) return bad("Budget request too large.")
  let body
  try { body = JSON.parse(raw) } catch { return bad("Invalid budget request.") }
  const reset = body?.action === "reset"
  const capOnly = body?.action === "cap"
  const allowed = ["action","scope","revision", ...(reset ? [] : capOnly ? ["cap"] : ["settings","cap"])]
  if (!["global","project"].includes(body?.scope) || (capOnly ? !Object.hasOwn(body,"cap") : !reset && (body.action !== "save" || !validLimits(body.settings))) ||
      Object.keys(body).some(k => !allowed.includes(k)) ||
      typeof body.revision !== "string") return bad("Check the limits, scope and warning percentage.")
  try {
    return withBudgetLock(home, () => {
      const view = snapshot()
      if (view.damaged) return reply({ error: view.error }, 409)
      if (view.revision !== body.revision) return reply({ error: "Limits changed elsewhere. Reload before saving." }, 409)
      const key = body.scope === "project" ? view.key : null
      const changeCap = Object.hasOwn(body, "cap") || (reset && key && view.spend.projectCap !== null)
      const cap = body.cap == null ? null : parseCap(body.cap)
      if (body.cap != null && (typeof body.cap !== "string" || cap === null)) return bad("Enter a positive USD amount up to 1000 with at most six decimal places.")
      if (changeCap && view.spend.from === "shell") return bad("KRIYA_DAILY_CAP_USD controls the limit for this launch.")
      if (key && cap && view.spend.globalCap && cap > view.spend.globalCap) return bad("A project can only tighten the global daily limit.")
      const writeCap = changeCap ? ()=>setDailyCap(cap,ownFile(home),key) : undefined
      if (capOnly) writeCap()
      else commitBudget(home, key, reset ? null : body.settings, writeCap)
      return reply(snapshot())
    })
  } catch (e) {
    return reply({ error: e instanceof BudgetError ? e.message : "Could not save all limits. Reload to review the saved values." }, 409)
  }
}

export function settingsRoute({ env = process.env, home = kriyaHome(), projects = () => [], session = () => null } = {}) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  return async (request) => {
    try {
      const query = new URL(request.url).searchParams
      if (query.has("budget")) return await budgetRequest(request, query, { env, home, projects, session, reply })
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
  const session = async id => {
    if (!/^[\w-]{1,128}$/.test(id)) return null
    const header = ctx.get("sessions")?.get(id)?.header ?? (await ctx.get("sessionPersistence")?.stat(id))?.header
    return header?.origin === "subagent" || header?.delegationDepth ? null : header?.cwd
  }
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: settingsRoute({ env, home, session, projects: () => projectsOf(ctx.get("workspaceRegistry")) }) })))
}
