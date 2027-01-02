import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { proposeKit, confirmKit, rebindKit } from "./video-kit.js"
import { preflight, confirmImport } from "./video-bridges.js"
import { cleanupCopies, planPack, stagePack, promotePack } from "./video-pack.js"
import { mediaPath } from "./video-footage.js"
import { one, projectFolder, VideoError } from "./video-store.js"

// Keep the measured objects (including their WeakMap identity) and staging
// locations server-side. A browser cannot self-certify a decode or supply a path.
export function deliveryActions(home) {
  const entries = new Map()
  function keep(kind, project, value) {
    if (entries.size >= 32) entries.delete(entries.keys().next().value)
    const id = randomUUID()
    entries.set(id, { kind, project, value })
    return { id, [kind]: value }
  }
  function get(kind, project, id) {
    const entry = entries.get(id)
    if (entry?.kind !== kind || entry.project !== project) throw new VideoError("Missing or expired Video review. Run it again.")
    return entry
  }
  function hydrate(input) {
    const preflights = Object.fromEntries(Object.entries(input.preflights ?? {}).map(([path, id]) =>
      [path, get("report", input.project, id).value]))
    return { ...input, preflights }
  }
  const actions = {
    "kit.propose": b => proposeKit(b, home),
    "kit.confirm": ({ proposal, approval }) => confirmKit(proposal, approval, home),
    "kit.rebind": b => rebindKit(b, home),
    "otio.preflight": async ({ project, approved, otio, master, sourceRoot, sourceMap, fonts, policy }) => {
      const { folder } = one("projects", project, home)
      const path = mediaPath(folder, master).path
      if (projectFolder(folder, home) !== folder || realpathSync.native(path) !== path || typeof sourceRoot !== "string")
        throw new VideoError("Choose a local project master and one source root.")
      const report = await preflight({ approved, otio, master: path, sourceMap, fonts, policy, roots: { [sourceRoot]: folder } })
      return keep("report", project, report)
    },
    "otio.confirm": ({ project, id, build, observation, omissions }) => {
      const entry = get("report", project, id)
      entry.value = confirmImport(entry.value, { build, observation, omissions })
      return { id, report: entry.value }
    },
    "pack.cleanup": b => cleanupCopies(b, home),
    "pack.plan": ({ input }) => {
      const plan = planPack(Array.isArray(input) ? input.map(hydrate) : hydrate(input), home)
      delete plan.stage
      return keep("plan", plan.project, plan)
    },
    "pack.stage": async ({ project, id, paths }) => {
      const { value } = get("plan", project, id)
      const stage = await stagePack(value, paths, home, value.stage)
      return { id, stage, receipts: value.receiptHashes }
    },
    "pack.promote": async ({ project, id, confirmed }) => {
      const { value } = get("plan", project, id)
      if (confirmed !== true || !value.stage) throw new VideoError("Review and confirm this staged delivery first.")
      const version = await promotePack(value, value.stage, home)
      entries.delete(id)
      return { version }
    },
  }
  return Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, async body => {
    try {
      return await action(body)
    } catch (error) {
      if (error.code === "UNSUPPORTED_PLATFORM" || error instanceof VideoError) throw error
      throw new VideoError(error.code || error instanceof TypeError ? "Check the selected files and Video inputs." : error.message)
    }
  }]))
}
