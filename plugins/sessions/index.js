import { readdirSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { dropSpend } from "../../src/connector-spend.js"
import { dropNotes } from "../../src/decisions.js"
import { dropSent } from "../../src/egress.js"
import { kriyaHome } from "../../src/paths.js"
import { dropBinding } from "../../src/video-session.js"
import { running as remoteControl } from "../remote/index.js"

// Delete session: DSH keeps sessions for good and offers archive only, so
// this removes one for it, through the seams it has: archive (which stops any
// work and closes the session), remove its folder under the Kriya home with
// its subagents' folders, then drop the archive mark. DSH's search index
// reconciles a missing log by itself. This can't be undone, so the menu asks.

export const name = "kriya-sessions"
export const inject = ["connection", "sessions"]
export const ROUTE = "/api/kriya.session.delete"

const ID = /^[\w-]{1,100}$/
// Coalesce concurrent deletes for the same (root, sessionId) so a second caller waits for the
// first instead of racing into "That session isn't known here." or running rmSync/archive twice.
// Cleared in finally. Note (HXR-60): do NOT emit fake session/disposed events here; DSH's
// dsh-session-projection-cache flushes back to disk on session/disposed.
const inFlight = new Map()

/** The session's folders: sessions/<project>/<id>, the id being "session-<uuid>" (DSH's layout, pinned by tests/sessions.test.js) */
export function sessionFolders(id, root = join(kriyaHome(), "sessions")) {
  const found = []
  // No sessions folder yet (or a project folder removed meanwhile): nothing found, never a crash
  const list = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
  }
  for (const project of list(root)) {
    if (!project.isDirectory()) continue
    for (const entry of list(join(root, project.name)))
      if (entry.isDirectory() && entry.name === id) found.push(join(root, project.name, entry.name))
  }
  return found
}

async function runDelete(id, host) {
  const stored = await host.list()
  if (!stored.some((s) => s.header.id === id)) throw new RangeError("That session isn't known here.")
  // Its subagents' sessions, at any depth
  const ids = [id]
  for (let i = 0; i < ids.length; i++)
    for (const s of stored) if (s.header.origin === "subagent" && s.header.parentSession === ids[i] && !ids.includes(s.header.id)) ids.push(s.header.id)
  if (!sessionFolders(id, host.root).length) throw new RangeError("This session has no history on disk yet.")
  await host.archive(id)
  await host.forget?.(id)
  for (const one of ids) {
    for (const dir of sessionFolders(one, host.root)) rmSync(dir, { recursive: true, force: true })
    dropNotes(one, host.root ? dirname(host.root) : undefined)
    dropSent(one, host.root ? dirname(host.root) : undefined)
    dropSpend(one, host.root ? dirname(host.root) : undefined)
    dropBinding(one, host.root ? dirname(host.root) : undefined)
  }
  await host.unarchive(id)
  return { deleted: ids.length }
}

/**
 * @param {string} id
 * @param {{ list: () => Promise<Array<{ header: any }>>, archive: (id: string) => Promise<unknown>, unarchive: (id: string) => Promise<unknown>, forget?: (id: string) => unknown, root?: string }} host
 */
export async function deleteSession(id, host) {
  if (!ID.test(id)) throw new RangeError("Which session?")
  const key = `${resolve(host.root ?? join(kriyaHome(), "sessions"))}\0${id}`
  const active = inFlight.get(key)
  if (active) return active
  const task = runDelete(id, host)
  inFlight.set(key, task)
  try {
    return await task
  } finally {
    if (inFlight.get(key) === task) inFlight.delete(key)
  }
}

export function apply(ctx) {
  const reply = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } })
  const registry = () => ctx.get("workspaceRegistry")
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTE,
        methods: ["POST"],
        requestBody: "buffered",
        fetch: async (request) => {
          const body = await request.json().catch(() => null)
          try {
            return reply(
              await deleteSession(String(body?.session ?? ""), {
                list: () => ctx.get("sessionPersistence").list(),
                archive: (id) => registry().archiveSession(id, { stopActivity: true }),
                unarchive: (id) => registry().unarchiveSession(id),
                forget: (id) => remoteControl.current?.forget(id),
              })
            )
          } catch (error) {
            if (error instanceof RangeError) return reply({ error: error.message }, 400)
            ctx.logger("kriya-sessions").warn(error)
            return reply({ error: "Kriya Harness couldn't delete this session; see the terminal for details." }, 500)
          }
        },
      }),
    "kriya-sessions: route"
  )
}
