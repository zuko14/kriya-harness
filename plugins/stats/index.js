import { join } from "node:path"

import { activityDir, activityProject, ledgerHere } from "../../src/activity-ledger.js"
import { BY, caveats, csv, readLedger, report, StatsError } from "../../src/activity-stats.js"
import { ownFile } from "../../src/own-models.js"
import { kriyaHome } from "../../src/paths.js"
import { dailyCap, spendGuard } from "../../src/spend.js"
import { listCampaigns } from "../../src/campaigns.js"
import { projectsOf } from "../mission/index.js"

// Activity & cost, node half (Harness 4.x H4-40, switch run-record; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// ACTIVITY_COST_SPEC.md): the page's route. It only reads: the ledger plugins/features and the relay write
// (src/activity-ledger.js), today's count against the person's daily limit (src/spend.js) and the workspace registry's
// project names. A table leaves out names and money unless the person ticked them. Off unless KRIYA_RUN_RECORD=on.

export const name = "kriya-stats"
export const inject = []
export const ROUTE = "/api/kriya.stats"
const ASKS = ["range", "from", "to", "measure", ...BY]

/** The projects open here, by the ledger's key: today's name for each */
export function namesOf(projects) {
  const names = new Map()
  for (const p of projects) {
    try {
      if (p.directory) names.set(activityProject(p.directory).project, p.title)
    } catch {
      // A folder that is gone keeps the name it was last written with
    }
  }
  return names
}

export function statsRoute({ projects = () => [], home = kriyaHome(), env = process.env, now = Date.now, unsaved = () => ledgerHere().unsaved() } = {}) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  return async (request) => {
    try {
      const params = new URL(request.url).searchParams
      const ask = Object.fromEntries(ASKS.filter((k) => params.has(k)).map((k) => [k, params.get(k)]))
      const names = namesOf(projects())
      const at = now()
      const ledger = await readLedger(home, at)
      if (params.get("export") === "csv") {
        const table = csv(ledger, { ...ask, now: at, names }, { names: params.get("names") === "1", money: params.get("money") === "1" })
        return new Response(table, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store" } })
      }
      ledger.health.unsaved = unsaved()
      const camps = new Map(listCampaigns(home).campaigns.map((c) => [c.id, c]))
      const out = report(ledger, { ...ask, now: at, names, campaigns: new Map([...camps].map(([id, c]) => [id, c.title])), limit: params.get("rows") === "all" ? undefined : 12 })
      // A campaign's checks run outside its sessions, so what it says of them comes from its own record
      for (const row of out.by.campaign.rows) if (camps.has(row.key)) row.phases = [camps.get(row.key).phases.filter((p) => p.state === "done").length, camps.get(row.key).phases.length]
      const cap = dailyCap({ env, file: ownFile(home) })
      const spent = spendGuard({ file: join(home, "own-spend.json"), now: () => new Date(at) }).today()
      return reply({ ...out, caveats: caveats(out), limit: cap.microUsd === null ? null : { cap: cap.microUsd, spent: spent.damaged ? null : spent.microUsd, unpriced: spent.unpriced }, file: activityDir(home) })
    } catch (error) {
      if (error instanceof StatsError) return reply({ error: error.message }, 400)
      process.stderr.write(`kriya stats: ${error.message}\n`)
      return reply({ error: "Activity couldn't be read; see the terminal." }, 500)
    }
  }
}

export function apply(ctx) {
  if (!ctx?.inject) throw new Error("kriya-stats: the DSH seam ctx.inject is missing; Activity & cost can't load.")
  const route = statsRoute({ projects: () => projectsOf(ctx.get("workspaceRegistry")) })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET"], requestBody: "buffered", fetch: route })))
}
