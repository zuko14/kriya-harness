import { worktreeHome } from "../../src/worktree-home.js"
import { join, sep } from "node:path"

import { automationsBlocked } from "../../src/automations.js"
import { awakeHere, AwakeError, saveAwake } from "../../src/awake.js"
import { acceptPhase, acceptTests, CampaignError, campaignsDir, cancelCampaign, changedTests, copiesDir, createCampaign, editPhase, finishPhase, listCampaigns, pauseCampaign, phaseDiff, phaseText, PlanError, readCampaign, readiness, readPlan, removeCampaign, retryPhase, runnerThere, saveBranch, saveDraft, seenCampaign, setLimits, shown, skipPhase, startCampaign, startCampaigns, stopPhase, usage } from "../../src/campaigns.js"
import { governorSettings } from "../../src/governor.js"
import { isLocalModel } from "../../src/lean.js"
import { kriyaHome } from "../../src/paths.js"
import { useShell } from "../../src/ready.js"
import { canonicalPath } from "../../src/skill-switches.js"
import { SwarmError } from "../../src/swarm.js"
import { VerifyError } from "../../src/verify.js"
import { workNames } from "../../src/work.js"

// Campaigns, node half (Harness 4.x Wave N8, H4-41, HXD-35; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// CAMPAIGNS_SPEC.md). The runner (src/campaigns.js) lives as long as the Kriya host; the page's route shows every
// campaign and takes the person's clicks. No agent tool reaches it. The computer is kept awake (src/awake.js) while a
// phase or a session's turn runs, not while one waits for the person. Off unless KRIYA_AUTOMATIONS=on.

export const name = "kriya-campaigns"
export const inject = []
export const ROUTE = "/api/kriya.campaigns"
const DIFF_CHARS = 400_000

const ACTIONS = {
  read: (b, { home }) => readPlan({ project: b.project, text: b.text, file: b.file, phases: b.phases }, home),
  create: (b, { home }) => ({ id: createCampaign({ project: b.project, title: b.title, goal: b.goal, text: b.text, file: b.file, phases: b.phases, goalOnly: b.goalOnly, limits: b.limits }, home).id }),
  save: (b, { home }) => ({ id: saveDraft(b.id, { title: b.title, goal: b.goal, limits: b.limits, phases: b.phases }, home).id }),
  ready: async (b, { home, env }) => ({ ready: await readiness(readCampaign(b.id, home), { home, env }) }),
  start: async (b, { home, env }) => ({ started: (await startCampaign(b.id, { home, env })).id }),
  pause: (b, { home }) => (pauseCampaign(b.id, true, home), {}),
  resume: (b, { home }) => (pauseCampaign(b.id, false, home), {}),
  cancel: (b, { home }) => (cancelCampaign(b.id, home), {}),
  remove: (b, { home }) => removeCampaign(b.id, home),
  seen: (b, { home }) => (seenCampaign(b.id, home), {}),
  limits: (b, { home }) => (setLimits(b.id, b.limits, home), {}),
  branch: (b, { home }) => saveBranch(b.id, home),
  retry: (b, { home }) => (retryPhase(b.id, b.phase, { note: b.note, clean: b.clean === true, ...Object.fromEntries(["minutes", "tokens", "micro"].filter((k) => b[k] !== undefined).map((k) => [k, b[k]])) }, home), {}),
  accept: (b, { home }) => (acceptPhase(b.id, b.phase, b.hash, home), {}),
  tests: async (b, { home }) => ({ tests: await changedTests(b.id, b.phase, home) }),
  acceptTests: async (b, { home }) => (await acceptTests(b.id, b.phase, Array.isArray(b.hashes) ? b.hashes : [], home), {}),
  done: (b, { home }) => (finishPhase(b.id, b.phase, home), {}),
  skip: (b, { home }) => (skipPhase(b.id, b.phase, home), {}),
  stop: (b, { home }) => (stopPhase(b.id, b.phase, home), {}),
  edit: (b, { home }) => (editPhase(b.id, b.phase, b.with ?? {}, home), {}),
  diff: async (b, { home }) => {
    const { text, ...rest } = await phaseDiff(b.id, b.phase, home)
    return { ...rest, text: text.slice(0, DIFF_CHARS), cut: text.length > DIFF_CHARS }
  },
  text: (b, { home }) => ({ text: phaseText(b.id, b.phase, b.what, home) }),
  awake: (b, { home, awake }) => {
    saveAwake({ ...(b.mode !== undefined && { mode: b.mode }), ...(b.floor !== undefined && { floor: Number(b.floor) }) }, home)
    awake.look()
    return { awake: awake.state() }
  },
}
// They change nothing a runner would have to look at
const QUIET = new Set(["read", "ready", "tests", "diff", "text", "awake", "seen"])

/** The route: every campaign, or one whole (GET, `?id=`); the person's actions (POST) */
export function campaignsRoute({ home = kriyaHome(), env = process.env, awake = awakeHere(), poke = () => {} } = {}) {
  return async (request) => {
    const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
    try {
      if (request.method === "POST") {
        const body = JSON.parse((await request.text()) || "{}")
        if (!body || typeof body !== "object" || !Object.hasOwn(ACTIONS, String(body.action))) return reply({ error: "Unknown action." }, 400)
        const out = await ACTIONS[body.action](body, { home, env, awake })
        if (!QUIET.has(body.action)) poke()
        return reply(out)
      }
      const id = new URL(request.url).searchParams.get("id")
      const use = await usage(home, env)
      const { campaigns, damaged } = listCampaigns(home)
      return reply({
        campaigns: campaigns.map((c) => shown(c, use, { home })),
        damaged,
        ...(id && !damaged.some((d) => d.id === id) && { one: shown(readCampaign(id, home), use, { whole: true, home }) }),
        blocked: automationsBlocked(env),
        runner: runnerThere(home),
        cap: isLocalModel(env.KRIYA_START_TIER) ? 1 : governorSettings(home).maxSessions,
        local: isLocalModel(env.KRIYA_START_TIER),
        counted: env.KRIYA_RUN_RECORD === "on",
        works: workNames(env),
        awake: awake.state(),
        now: Date.now(),
      })
    } catch (error) {
      if ([CampaignError, PlanError, AwakeError, VerifyError, SwarmError, SyntaxError].some((e) => error instanceof e)) return reply({ error: error.message }, 400)
      process.stderr.write(`kriya campaigns: ${error.message}\n`)
      return reply({ error: `Campaigns couldn't do that; see the terminal. Nothing in ${campaignsDir(home)} was changed by it.` }, 500)
    }
  }
}

/** Holds the computer awake while a session's turn runs, and lets go while it waits for the person's answer */
export function turnKeeper(awake) {
  const turns = new Map()
  const holdFor = (id) => turns.set(id, awake.hold("a session"))
  const letGo = (id) => (turns.get(id)?.(), turns.delete(id))
  return {
    event(session, event) {
      const id = String(session?.id ?? "")
      const type = String(event?.type ?? "")
      if (!id) return
      if (type === "turn/start" || (type === "approval/decided" && turns.has(id))) letGo(id), holdFor(id)
      // Kept in the list: the answer takes it up again
      else if (type === "approval/asked" && turns.has(id)) turns.get(id)()
      else if (type === "turn/end") letGo(id)
    },
    stop() {
      for (const id of [...turns.keys()]) letGo(id)
    },
  }
}

/**
 * The sessions of tries that have ended leave the sidebar's list: archived, so they can still be opened, never deleted
 * (removing the campaign does that). One that still runs is left alone.
 * shortcut: the archive marks of a removed campaign's sessions stay in DSH's list, a few bytes each; drop them if it grows
 * @param {{ list: () => Promise<Array<{ header: any }>>, archived: () => readonly string[], archive: (id: string) => Promise<unknown> }} host
 */
export async function tidySessions(host, home = kriyaHome()) {
  const running = listCampaigns(home).campaigns.flatMap((c) => [...(c.status === "planning" ? [join(copiesDir(c.id, home), "plan-1")] : []), ...c.phases.filter((p) => p.state === "running").map((p) => join(copiesDir(c.id, home), `${p.id}-${p.runs.length}`))])
  const under = (dir, path) => canonicalPath(path).startsWith(canonicalPath(dir) + sep)
  const already = new Set(host.archived())
  let n = 0
  for (const { header } of await host.list()) {
    if (already.has(header.id) || !header.cwd || !(under(join(home, "phases"), header.cwd) || under(join(worktreeHome(home), "phases"), header.cwd)) || running.some((dir) => under(dir, header.cwd))) continue
    await host.archive(header.id)
    n++
  }
  return n
}

export function apply(ctx) {
  for (const seam of ["inject", "effect", "on"]) if (!ctx?.[seam]) throw new Error(`kriya-campaigns: the DSH seam ctx.${seam} is missing; Campaigns can't load.`)
  // The web host only: never inside a phase, an automation, a headless run or an editor
  if (process.env.KRIYA_AUTOMATION_CHILD === "1" || ctx.get?.("profileContext")?.name !== "kriya") return
  const awake = awakeHere()
  const keeper = turnKeeper(awake)
  ctx.on("session/event", (session, event) => keeper.event(session, event))
  ctx.inject(["shell"], (host) => useShell(host))
  let camp
  let tidy = async () => {}
  const tidied = () => void tidy().catch((error) => process.stderr.write(`kriya campaigns: a phase's session stays in the list: ${error.message}\n`))
  ctx.inject(["workspaceRegistry", "sessionPersistence"], (host) => {
    tidy = () => tidySessions({ list: () => host.sessionPersistence.list(), archived: () => host.workspaceRegistry.archivedSessionIds, archive: (id) => host.workspaceRegistry.archiveSession(id) })
    tidied()
  })
  ctx.effect(() => {
    camp = startCampaigns({ awake, ended: tidied })
    return async () => {
      keeper.stop()
      await camp.stop()
    }
  }, "kriya-campaigns: runner")
  ctx.inject(["connection"], (web) => web.effect(() => web.connection.fetch.register({ path: ROUTE, methods: ["GET", "POST"], requestBody: "buffered", fetch: campaignsRoute({ awake, poke: () => camp?.poke() }) })))
}
