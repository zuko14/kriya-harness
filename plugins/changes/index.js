import { ChangesError, fileDiff, listChanges } from "../../src/changes.js"
import { listCheckpoints, restoreTree, sessionBase, snapshot, trackedRoot, treeChanges } from "../../src/checkpoints.js"
import { limitsText, lookFirst, reasonText } from "../../src/look-first.js"
import { checkpointBefore, forkPoint, rewindTimeline, turnsFromEvents } from "../../src/ux.js"

// The Changes tab, node half: routes on DSH's shared /api channel, inside
// Connection's fence (Host/Origin checks, the signed browser cookie, owner
// Peers only), as plugins/skills registers its own. The browser names a
// Session, never a folder: its folder comes from the Session's header, the
// way dsh-api-workspace-files resolves one, and a diff is only produced for a
// file git lists as changed there.

export const name = "kriya-changes"
export const inject = ["connection", "sessions"]

export const ROUTES = {
  list: "/api/kriya.changes",
  diff: "/api/kriya.changes.diff",
}

const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })

/**
 * The route handlers, separate from DSH so tests call them directly.
 * @param {(sessionId: string) => Promise<string | undefined>} folderOf a Session's folder
 * @param {(sessionId: string) => Promise<number | undefined>} [startOf] when it began (ms)
 */
export function handlers(folderOf, startOf = async () => undefined) {
  const folder = async (request) => {
    const id = new URL(request.url).searchParams.get("session")
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const cwd = await folderOf(id)
    if (!cwd) throw new ChangesError("That session isn't known here.")
    return { cwd, id, since: await startOf(id) }
  }
  // base and now are tree ids the diff route uses; the browser doesn't need them
  const shown = ({ base, now, ...rest }) => rest
  return {
    [ROUTES.list]: async (request) => {
      const { cwd, id, since } = await folder(request)
      return shown(await listChanges(cwd, id, since))
    },
    [ROUTES.diff]: async (request) => {
      const { cwd, id, since } = await folder(request)
      return fileDiff(cwd, new URL(request.url).searchParams.get("path"), id, since)
    },
  }
}

// Harness 3.0 Rewind (HX16, UX_SPEC §9), only with KRIYA_STEER=on: the session's checkpoints and turns on
// one time line; "Files only" restores a checkpoint the way kriya undo does (what it replaces is kept on
// refs/kriya/undone first); the conversation part is DSH's own fork, done by the browser. A ref is used
// only if it is one of this session's checkpoints in this session's folder.
export const REWIND_ROUTE = "/api/kriya.changes.rewind"

export function rewindHandler(folderOf, startOf = async () => undefined) {
  const mine = async (cwd, id, since) => {
    const root = (await trackedRoot(cwd))?.root
    if (!root) throw new ChangesError("Kriya doesn't track this folder, so there's nothing to rewind.")
    const checkpoints = (await listCheckpoints(root)).filter((c) => c.kind === "checkpoint" && (c.session === id || (Number.isFinite(since) && Date.parse(c.at) >= since)))
    return { root, checkpoints }
  }
  return async (request) => {
    let body
    try {
      body = JSON.parse((await request.text()) || "{}")
    } catch {
      throw new ChangesError("That request isn't JSON.")
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ChangesError("Send a JSON object.")
    const id = String(body.session ?? "")
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const cwd = await folderOf(id)
    if (!cwd) throw new ChangesError("That session isn't known here.")
    const { root, checkpoints } = await mine(cwd, id, await startOf(id))
    const turns = turnsFromEvents(body.events)
    if (body.action === "timeline") {
      return {
        items: rewindTimeline(checkpoints, turns).map((item) => (item.kind === "turn" ? { ...item, forkAt: forkPoint(turns, item.n) ?? null, checkpoint: checkpointBefore(checkpoints, turns, item.n)?.ref ?? null } : item)),
      }
    }
    const chosen = checkpoints.find((c) => c.ref === body.ref)
    if (!chosen) throw new ChangesError("That checkpoint isn't one of this session's.")
    if (body.action === "preview") {
      const current = await snapshot(root)
      return { label: chosen.label, at: chosen.at, files: current === chosen.tree ? [] : (await treeChanges(root, current, chosen.tree)).slice(0, 200) }
    }
    if (body.action === "restore") {
      const result = await restoreTree(root, chosen.tree, `before rewind to ${chosen.label}`)
      return { changed: result?.changed ?? 0, kept: result?.saved?.ref ?? null }
    }
    throw new ChangesError("Unknown action.")
  }
}

// Harness 4.0 H4-04, only with KRIYA_STEER=on: the changed files a reviewer should see first, in order of facts.
// Paths, line numbers and reasons; never a line's text. Kept per tree, so an open tab doesn't have it computed again.
export const LOOK_ROUTE = "/api/kriya.changes.look"

export function lookHandler(folderOf, startOf = async () => undefined) {
  const kept = new Map()
  return async (request) => {
    const id = new URL(request.url).searchParams.get("session")
    if (!id || id.length > 200) throw new ChangesError("Which session?")
    const cwd = await folderOf(id)
    if (!cwd) throw new ChangesError("That session isn't known here.")
    const tracked = await trackedRoot(cwd)
    const nothing = { files: [], limits: [] }
    if (!tracked) return nothing
    const from = tracked.shadow ? await sessionBase(tracked.root, id, await startOf(id)) : "HEAD"
    if (!from) return nothing
    const to = await snapshot(tracked.root)
    const key = `${tracked.root}\0${from}\0${to}`
    // Coverage can be written without a file changing, so an answer lasts seconds, not for good
    const seen = kept.get(tracked.root)
    if (seen?.key === key && Date.now() - seen.at < 15_000) return seen.answer
    const map = await lookFirst(tracked.root, { from, to })
    const files = map.files.slice(0, 10).map((f) => ({ path: f.path, status: f.status, text: reasonText(f) }))
    const answer = { files, limits: map.files.length || map.others ? limitsText(map, files.length) : [] }
    if (kept.size > 20) kept.clear()
    kept.set(tracked.root, { key, at: Date.now(), answer })
    return answer
  }
}

/** Runs one handler: a ChangesError is the person's to fix (400), anything else is ours (500). */
export async function answer(handler, request, log = () => {}) {
  try {
    return reply(await handler(request))
  } catch (error) {
    if (error instanceof ChangesError) return reply({ error: error.message }, 400)
    log(error)
    return reply({ error: "Kriya couldn't read the changes; see the terminal for details." }, 500)
  }
}

export function apply(ctx, env = process.env) {
  // DSH's workspace-changes is off in Kriya's bundle (HXR-180), and its file cards wait for this service. This one has
  // no summary for any turn, which DSH reads as one that is gone: no card. Goes when that row does
  ctx.provide("workspaceChanges", { summary: () => undefined, diff: async () => undefined })
  // A live Session's header, else the stored one (a Session not open now)
  const headerOf = async (id) => {
    const live = ctx.sessions.get(id)?.header
    const stored = live === undefined ? await ctx.get("sessionPersistence")?.stat(id) : undefined
    return live ?? stored?.header
  }
  const table = handlers(
    async (id) => (await headerOf(id))?.cwd,
    async (id) => (await headerOf(id))?.createdAt
  )
  const log = (error) => ctx.logger("kriya-changes").warn(error)
  for (const [path, handler] of Object.entries(table)) {
    ctx.effect(() =>
      ctx.connection.fetch.register({ path, methods: ["GET"], requestBody: "buffered", fetch: (request) => answer(handler, request, log) })
    )
  }
  if (env.KRIYA_STEER !== "on") return
  const rewind = rewindHandler(
    async (id) => (await headerOf(id))?.cwd,
    async (id) => (await headerOf(id))?.createdAt
  )
  const look = lookHandler(
    async (id) => (await headerOf(id))?.cwd,
    async (id) => (await headerOf(id))?.createdAt
  )
  ctx.effect(() => ctx.connection.fetch.register({ path: LOOK_ROUTE, methods: ["GET"], requestBody: "buffered", fetch: (request) => answer(look, request, log) }))
  ctx.effect(() => ctx.connection.fetch.register({ path: REWIND_ROUTE, methods: ["POST"], requestBody: "buffered", fetch: (request) => answer(rewind, request, log) }))
}
