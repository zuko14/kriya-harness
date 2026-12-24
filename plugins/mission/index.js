import { listCampaigns, waitingFor } from "../../src/campaigns.js"
import { readdirSync, readFileSync, statSync } from "node:fs"
import nodePath, { join } from "node:path"

import { turnError } from "../../src/activity-ui.js"
import { governorSettings, governorStateFile, saveGovernorSettings } from "../../src/governor.js"
import { attention, canStart, checkTask, insights, MissionError, remember, stateOf, summary, taskQueue } from "../../src/mission.js"
import { readRecord, record, redact, runsDir } from "../../src/runrecord.js"
import { projectRoot } from "../../src/skill-switches.js"
import { readProgress } from "../../src/verify.js"
import { modeOf, workNames, workOf } from "../../src/work.js"

// Mission Control, node half (Harness 3.0 HX9; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §6, UX_SPEC §6, §12). Observe-only: it reads DSH's session feed
// (approval/asked and decided, questions), agent status, tool results and token counts, and the
// workspace registry; it changes no request, prompt or tool. New tasks are created by the browser
// through DSH's own session API (each session's immutable cwd is its sandbox root, HXF-04); past
// the cap (governor.json maxSessions, default 3) they wait in a queue here and are handed out one
// at a time. Notifications are the browser's (badge, title count, OS notifications only with the
// person's opt-in on this computer, never with content). Off unless KRIYA_MISSION=on.

/** `cwd` is `dir` or a folder inside it, by the platform's own rules (`C:\a\b` in `C:\a`; never `/ab` in `/a`) */
export const underFolder = (cwd, dir, path = nodePath) => {
  const rel = path.relative(dir, cwd)
  return rel === "" || (!/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel))
}

export const name = "kriya-mission"
export const inject = ["tools"]
export const ROUTE = "/api/kriya.mission"
const TOOL_CHARS = 60

/** The board's source of truth: one card per session, fed by DSH's events; bounded */
export function missionBoard({ now = Date.now, home } = {}) {
  const cards = new Map()
  const leads = new Map()
  const queue = taskQueue({ now })
  const cardOf = (session) => cards.get(session)
  const touch = (agent) => {
    const id = agent?.session?.id
    if (typeof id !== "string") return null
    let c = cards.get(id)
    if (!c) c = remember(cards, id, { session: id, cwd: agent.session.header?.cwd ?? null, started: now(), ran: false, status: "idle", tokens: 0, waiting: null, since: null, error: null, last: null, model: agent.options?.model ?? null, local: null })
    if (!leads.has(id)) remember(leads, id, agent)
    return c
  }
  return {
    cards,
    queue,
    /** `isOwnedBy(agent, lead)`: DSH's ownership check; children (builders, side, named agents) get no card */
    created({ agent }, isOwnedBy = () => false) {
      for (const lead of leads.values()) if (agent !== lead && isOwnedBy(agent, lead)) return
      touch(agent)
    },
    status(event) {
      const c = cardOf(event?.agent?.session?.id)
      if (!c || leads.get(c.session) !== event.agent) return
      const was = c.status
      c.status = String(event.status ?? "idle")
      // Elapsed is the latest piece of work, not the time since the session was opened
      if (c.status !== "idle" && (was === "idle" || !c.ran)) c.started = now()
      if (c.status !== "idle") c.ran = true
      c.ended = c.status === "idle" ? now() : null
    },
    event(session, event) {
      const c = cardOf(session?.id)
      if (!c) return
      const type = String(event?.type ?? "")
      // A turn the model or the network cut short isn't "idle": the person has to see why
      if (type === "turn/start") c.error = null
      else if (type === "turn/end") c.error = event.data?.reason?.kind === "error" ? redact(String(turnError(event.data.reason.error?.message) || "The turn stopped with an error.")).slice(0, 200) : null
      if (type === "approval/asked") (c.waiting = "approval"), (c.since = now())
      else if (type === "approval/decided") (c.waiting = null), (c.since = null)
      else if (/^(user-)?questions?\/(asked|ask)/.test(type)) (c.waiting = "question"), (c.since = now())
      else if (/^(user-)?questions?\/(answered|decided|resolved|cancelled)/.test(type)) (c.waiting = null), (c.since = null)
    },
    /** DSH asks through a waterfall, with no session event: the question is open until its answer settles */
    async question(agent, ask) {
      const c = cardOf(agent?.session?.id)
      if (!c || leads.get(c.session) !== agent) return ask()
      const since = now()
      ;(c.waiting = "question"), (c.since = since)
      try {
        return await ask()
      } finally {
        if (c.waiting === "question" && c.since === since) (c.waiting = null), (c.since = null)
      }
    },
    tool(exec) {
      const c = cardOf(exec?.agent?.session?.id)
      if (c) c.last = String(exec.name ?? "").slice(0, TOOL_CHARS)
    },
    usage(sessionId, usage) {
      const c = cardOf(sessionId)
      if (c) c.tokens += (usage?.inputTokens ?? 0) + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0) + (usage?.outputTokens ?? 0)
    },
    /** The cards as the page shows them: project, mode, model, state, elapsed, tokens, verdict, last tool */
    view(projects = []) {
      return [...cards.values()].map((c) => {
        const lead = leads.get(c.session)
        let verdict = null
        try {
          const run = c.cwd && lead ? readProgress(projectRoot(c.cwd), String(lead.id)).runs.at(-1) : null
          verdict = run?.status ?? null
        } catch {}
        const project = projects.find((p) => p.directory && c.cwd && underFolder(c.cwd, p.directory))
        return {
          session: c.session,
          project: project?.title ?? (c.cwd ? c.cwd.split(/[\\/]/).pop() : "?"),
          workspaceId: project?.id ?? null,
          mode: (lead && workOf(lead)) ?? null,
          model: lead?.options?.model ?? c.model,
          local: c.local,
          state: stateOf({ status: c.status, verdict, waiting: c.waiting, error: c.error }),
          error: c.error,
          since: c.since,
          // A session opened and never used has nothing to show yet
          ran: c.ran || c.tokens > 0 || verdict !== null,
          ended: c.ended ?? null,
          elapsed: c.ran ? (c.ended ?? now()) - c.started : 0,
          tokens: c.tokens,
          verdict,
          last: c.last,
        }
      })
    },
  }
}

/** The workspaces DSH's registry holds, as { id, title, directory } */
export function projectsOf(registry) {
  try {
    return (registry?.list() ?? []).slice(0, 100).map((w) => ({ id: String(w.id), title: String(w.title ?? w.name ?? w.id).slice(0, 80), directory: w.directory ?? w.path ?? w.cwd ?? null }))
  } catch {
    return []
  }
}

const governorState = (home) => {
  try {
    const s = JSON.parse(readFileSync(governorStateFile(home), "utf8"))
    return Date.now() - s.at < 30_000 ? s : null
  } catch {
    return null
  }
}

// Insights from the run records (HX13), recomputed at most once a minute per Kriya home; counts only
const insightCache = new Map()
const oldestToNewest = (folder) =>
  readdirSync(folder)
    .map((file) => {
      try {
        return [file, statSync(join(folder, file)).mtimeMs]
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => a[1] - b[1])
    .map(([file]) => file)
export function recordInsights(home, now = Date.now()) {
  const hit = insightCache.get(home)
  if (hit && now - hit.at < 60_000) return hit.value
  const sessions = []
  try {
    const dir = runsDir(home)
    // The 200 most recently written run records of each project (names sort by session id, not by time)
    for (const project of readdirSync(dir).slice(0, 200))
      for (const file of oldestToNewest(join(dir, project)).slice(-200)) sessions.push(readRecord(join(dir, project, file)))
  } catch {}
  insightCache.delete(home)
  insightCache.set(home, { at: now, value: insights(sessions) })
  if (insightCache.size > 20) insightCache.delete(insightCache.keys().next().value)
  return insightCache.get(home).value
}

/** The route: the board (GET); a new task, a claimed start, settings (POST) */
export function missionRoute({ board, projects, env = process.env, home }) {
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    const settings = governorSettings(home)
    const list = projects()
    const cards = board.view(list)
    const free = canStart(cards, settings.maxSessions)
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Send a JSON object." }, 400)
        if (body.action === "task") {
          const task = checkTask(body, list, workNames(env))
          if (free && !board.queue.next(true)) return reply({ start: task })
          const queued = board.queue.add(task)
          return reply({ queued: queued.id, note: "Queued: starts when one finishes." })
        }
        if (body.action === "claim") {
          const task = free ? board.queue.claim(String(body.id ?? "")) : null
          return reply(task ? { start: task } : { start: null })
        }
        // The person's: a queued task tried again or taken off; and a claimed one its browser couldn't start
        if (body.action === "retry") return reply({ retried: board.queue.retry(String(body.id ?? "")) })
        if (body.action === "remove") return reply({ removed: Boolean(board.queue.claim(String(body.id ?? ""))) })
        if (body.action === "failed") return reply({ queued: board.queue.putBack(checkTask(body, list, workNames(env)), body.error).id })
        if (body.action === "settings") {
          const patch = {}
          if (body.maxSessions !== undefined) patch.maxSessions = Number(body.maxSessions)
          if (body.notifications !== undefined) patch.notifications = body.notifications === true
          return reply({ settings: saveGovernorSettings(patch, home) })
        }
        return reply({ error: "Unknown action." }, 400)
      }
      const g = env.KRIYA_GOVERNOR === "on" ? governorState(home) : null
      // H4-41: how many phases of campaigns need the person; the page says it and leads there, the board's own count stays
      const campaigns = env.KRIYA_AUTOMATIONS === "on" ? listCampaigns(home).campaigns.reduce((n, c) => n + waitingFor(c), 0) : 0
      return reply({ cards, campaigns, attention: attention(cards), summary: summary(cards, settings.maxSessions, g), projects: list.map(({ directory, ...p }) => p), modes: workNames(env), modeLabels: Object.fromEntries(workNames(env).map((m) => [m, modeOf(m, env)?.label ?? m])), queue: board.queue.list(), next: board.queue.next(free), settings, insights: env.KRIYA_RUN_RECORD === "on" ? recordInsights(home) : [], governor: g && { rpm: g.rpm, ceiling: g.ceiling, inFlight: g.inFlight, queued: g.queued, limited: g.limited, bypassed: g.bypassed } })
    } catch (error) {
      if (error instanceof MissionError || error instanceof SyntaxError || /governor setting|can't be/.test(error.message)) return reply({ error: error.message }, 400)
      process.stderr.write(`kriya mission: ${error.message}\n`)
      return reply({ error: "The Run board couldn't be read; see the terminal." }, 500)
    }
  }
}

export function apply(ctx) {
  for (const seam of ["on", "tools"]) if (!ctx?.[seam]) throw new Error(`kriya-mission: the DSH seam ctx.${seam} is missing; Mission Control can't load.`)
  const board = missionBoard()
  ctx.on("agent/created", (e) => {
    const fresh = e?.agent?.session?.id && !board.cards.has(e.agent.session.id)
    board.created(e, (agent, lead) => Boolean(ctx.get("agents")?.isOwnedBy(agent.id, lead)))
    // Silent-failure guard: the engine says it's there once per session, or why it can't work
    const cwd = e?.agent?.session?.header?.cwd
    if (fresh && process.env.KRIYA_RUN_RECORD === "on" && cwd) {
      const why = process.env.KRIYA_GOVERNOR !== "on" ? "needs --governor" : !ctx.get("workspaceRegistry") ? "no workspace registry in this profile (Mission Control is the web app's)" : null
      record(cwd, e.agent.session.id, why ? "skip" : "engine", { engine: "mission", ...(why && { reason: why }) })
    }
  })
  ctx.on("agent/status", (e) => board.status(e))
  ctx.on("session/event", (session, event) => board.event(session, event))
  // Prepended: the listener that shows the question answers it and never calls next()
  ctx.on("user-questions/request", (request, next) => board.question(request?.agent, next), { prepend: true })
  ctx.on("tools/result", (exec) => board.tool(exec))
  ctx.on("llm/stream", (options, next) => {
    const stream = next()
    if (!options?.sessionId || options.purpose || !board.cards.has(options.sessionId)) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk?.type === "usage") board.usage(options.sessionId, chunk.usage)
        yield chunk
      }
    })()
  })
  const route = missionRoute({ board, projects: () => projectsOf(ctx.get("workspaceRegistry")) })
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: route })))
}
