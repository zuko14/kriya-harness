import { lstatSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unwatchFile, watchFile } from "node:fs"
import { dirname, extname, join, resolve, sep } from "node:path"

import { kriyaHome, PACKAGE_ROOT, writeAtomic } from "./paths.js"
import { otherScript } from "./words.js"

// Skills turned off, per project or everywhere, so their catalog entries stop
// costing tokens on every request. Nothing is moved or edited: a provider at
// rank 0 (below every root DSH scans, 100+, and Kriya's own, 100) reports each
// turned-off name with both invocation surfaces off, so it wins the duplicate
// name under the registry's own rules and the catalog, the `skill` tool and
// `/name` all leave it out. Turning it back on removes that entry.

/** A skill name as DSH accepts it: kebab-case. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const switchesFile = () => join(kriyaHome(), "skill-switches.json")

/** The folder a project is keyed by: the nearest ancestor with .git (DSH's own rule), else the folder. */
export function projectRoot(cwd) {
  const start = resolve(cwd)
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return safeRealpath(dir)
    if (dirname(dir) === dir) return safeRealpath(start)
  }
}

// Budget identity follows the repository only for a reciprocal Git worktree
// registration. A project-supplied gitdir string alone cannot select a budget.
export function budgetRoot(cwd) {
  const root = projectRoot(cwd)
  const file = join(root, ".git")
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat || stat.isDirectory()) return root
  if (!stat.isFile() || stat.size > 16384) throw Error("Cannot establish budget ownership")
  const line = /^gitdir: (.+)$/.exec(readFileSync(file, "utf8").trimEnd())
  if (!line) throw Error("Invalid Git project identity")
  const dir = realpathSync.native(resolve(root, line[1]))
  const main = dirname(dirname(dirname(dir)))
  if (dirname(dir) !== join(main, ".git", "worktrees")) return root
  const back = readFileSync(join(dir, "gitdir"), "utf8").trimEnd()
  if (realpathSync.native(resolve(dir, back)) !== realpathSync.native(file))
    throw Error("Cannot establish worktree budget ownership")
  return safeRealpath(main)
}

// Windows: one folder has several spellings (8.3 short names such as RUNNER~1,
// any letter case). The native resolver gives the one canonical spelling, so the
// CLI and the agent's process key a project the same way. Elsewhere: as before
export function safeRealpath(path) {
  try {
    return process.platform === "win32" ? realpathSync.native(path) : realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Resolves `target` canonically even when the leaf (or tail directories) don't exist yet,
 * by canonicalizing the nearest existing ancestor and re-joining the missing tail.
 * Ensures Windows 8.3 short paths (e.g. `RUNNER~1`) and symlinks match `projectRoot(cwd)`.
 */
export function canonicalPath(target) {
  const abs = resolve(target)
  const tail = []
  let cur = abs
  while (!existsSync(cur)) {
    const parent = dirname(cur)
    if (parent === cur) return abs
    tail.unshift(cur.slice(parent.length + (parent.endsWith("/") || parent.endsWith("\\") ? 0 : 1)))
    cur = parent
  }
  return tail.length ? join(safeRealpath(cur), ...tail) : safeRealpath(cur)
}

/** The saved key for `root`: on Windows, one that differs only in letter case counts as the same folder. */
const keyFor = (projects, root) => (process.platform === "win32" ? (Object.keys(projects).find((k) => k.toLowerCase() === root.toLowerCase()) ?? root) : root)

const names = (value) => (Array.isArray(value) ? value.filter((n) => typeof n === "string" && SKILL_NAME.test(n)) : [])

const lastGood = new Map()
export function readSwitches() {
  const file = switchesFile()
  try {
    const raw = JSON.parse(readFileSync(switchesFile(), "utf8"))
    const projects = {}
    for (const [root, list] of Object.entries(raw?.projects ?? {})) if (names(list).length) projects[root] = names(list)
    const on = {}
    for (const [root, list] of Object.entries(raw?.on ?? {})) if (names(list).length) on[root] = names(list)
    const value = { everywhere: names(raw?.everywhere), projects, ...(Object.keys(on).length && { on }) }
    const valid = list => Array.isArray(list) && names(list).length === list.length
    const group = obj => obj && typeof obj === "object" && !Array.isArray(obj) && Object.values(obj).every(valid)
    if (!valid(raw?.everywhere) || !group(raw.projects === undefined ? {} : raw.projects) || !group(raw.on === undefined ? {} : raw.on)) {
      if (lastGood.has(file)) throw new Error("Invalid switches")
      return value
    }
    lastGood.set(file, structuredClone(value))
    return value
  } catch (error) {
    if (error.code === "ENOENT") lastGood.delete(file)
    else process.emitWarning("Skill switches unreadable. Using last known settings where available.")
    return structuredClone(lastGood.get(file) ?? { everywhere: [], projects: {} })
  }
}

function writeSwitches(switches) {
  const file = switchesFile()
  mkdirSync(dirname(file), { recursive: true })
  writeAtomic(file, JSON.stringify({ version: 1, ...switches }, null, 2) + "\n")
  lastGood.set(file, structuredClone(switches))
}

/* H4-25: Kriya's editing skills, about a third of its list, stay out of a project with nothing to edit */

/** The names of the editing skills that ship with Kriya Harness (Kriya serves the same ones) */
export const editingSkills = (() => {
  let ids
  return () => {
    try {
      ids ??= JSON.parse(readFileSync(join(PACKAGE_ROOT, "kriya-skills", "index.json"), "utf8")).items.filter((s) => s.editing && SKILL_NAME.test(s.id)).map((s) => s.id)
    } catch {
      return []
    }
    return ids
  }
})()

const MEDIA = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mts", ".mp3", ".wav", ".m4a", ".aac", ".flac", ".kriya-edit"])
const NOT_FOOTAGE = new Set(["node_modules", "dist", "build", "target", "vendor", "__pycache__"])
const VIDEO_WORDS = /\b(videos?|footage|reels?|clips?|manim|motion[- ]canvas|film\w*|movies?|podcasts?|vlogs?|montage|b-?roll|subtitles?|captions?|voice-?over|soundtrack|youtube|tiktok|instagram|mp4|mov|wav|mp3|editing studio|kriya edit)\b/i
// Entries looked at, not the whole tree. shortcut: footage past the first 2,000 entries isn't seen; asking for a video, or `kriya skills on`, brings the skills back
const LOOK = 2000

/** A video or a sound file in the folder, the nearest first */
function hasMedia(root) {
  const folders = [root]
  let left = LOOK
  for (const dir of folders) {
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      // Not ours to read
    }
    for (const e of entries) {
      if (left-- <= 0) return false
      if (MEDIA.has(extname(e.name).toLowerCase())) return true
      if (e.isDirectory() && !e.name.startsWith(".") && !NOT_FOOTAGE.has(e.name)) folders.push(join(dir, e.name))
    }
  }
  return false
}

/** An Editing Studio project saved inside the folder, from Studio's own list */
function hasStudio(root) {
  try {
    return JSON.parse(readFileSync(join(kriyaHome(), "edit", "projects.json"), "utf8")).some((p) => typeof p?.file === "string" && canonicalPath(p.file).startsWith(root + sep))
  } catch {
    return false
  }
}

// Once a project is one to edit in, it stays one: the skill list never shrinks under a session
const LOOK_AGAIN_MS = 30_000
const editing = new Map()
function isEditing(root) {
  const seen = editing.get(root)
  if (seen && (seen.yes || Date.now() - seen.at < LOOK_AGAIN_MS)) return seen.yes
  const yes = hasMedia(root) || hasStudio(root)
  editing.set(root, { yes, at: Date.now() })
  if (editing.size > 500) editing.delete(editing.keys().next().value)
  return yes
}

/** What a message of the person's says about the project: one that names a video, or is in a script the words can't judge, opens the editing skills */
export function noteEditing(cwd, text) {
  if (!cwd || !(VIDEO_WORDS.test(text) || otherScript(text))) return
  const root = projectRoot(cwd)
  if (editing.get(root)?.yes) return
  editing.set(root, { yes: true, at: Date.now() })
  for (const invalidate of listeners) invalidate()
}

/** The editing skills left out of `cwd`, for the terminal: whatever switches a session here will have */
export function leftOut(cwd) {
  const root = projectRoot(cwd)
  const switches = readSwitches()
  const off = [...(switches.projects[keyFor(switches.projects, root)] ?? []), ...switches.everywhere]
  return isEditing(root) ? [] : autoOff(root, switches).filter((n) => !off.includes(n))
}
const autoOff = (root, { on = {} }) => editingSkills().filter((n) => !on[keyFor(on, root)]?.includes(n))

/** Each turned-off name for `cwd`: "here" (this project), "everywhere", or "auto" (an editing skill, nothing here to edit). */
export function offFor(cwd, env = process.env) {
  const switches = readSwitches()
  const root = projectRoot(cwd)
  const off = new Map()
  if (env.KRIYA_CONTEXT_ENGINE === "on" && (env.KRIYA_EDIT === "on" || env.KRIYA_LEAN === "on") && !isEditing(root)) for (const name of autoOff(root, switches)) off.set(name, "auto")
  for (const name of switches.projects[keyFor(switches.projects, root)] ?? []) off.set(name, "here")
  for (const name of switches.everywhere) off.set(name, "everywhere")
  return off
}

// Invalidators of the providers registered in this process (kriya-tools), so
// a switch from the Skills page reaches the agent's next step at once
const listeners = new Set()

export class SwitchError extends Error {}

/**
 * Sets one skill's switch for the project `cwd` is in.
 * @param {string} cwd
 * @param {string} name
 * @param {"on" | "off-here" | "off-everywhere"} state "on" clears both
 */
export function setSkillSwitch(cwd, name, state) {
  if (typeof name !== "string" || !SKILL_NAME.test(name)) throw new SwitchError("That isn't a skill name.")
  if (!["on", "off-here", "off-everywhere"].includes(state)) throw new SwitchError("Say on, off-here or off-everywhere.")
  const switches = readSwitches()
  const root = keyFor(switches.projects, projectRoot(cwd))
  const here = new Set(switches.projects[root] ?? [])
  const everywhere = new Set(switches.everywhere)
  here.delete(name)
  everywhere.delete(name)
  if (state === "off-here") here.add(name)
  if (state === "off-everywhere") everywhere.add(name)
  if (here.size) switches.projects[root] = [...here].sort()
  else delete switches.projects[root]
  // An editing skill the person turned on stays on where there is no footage
  const on = switches.on ?? {}
  const at = keyFor(on, projectRoot(cwd))
  const kept = new Set(on[at] ?? [])
  kept.delete(name)
  if (state === "on" && editingSkills().includes(name)) kept.add(name)
  if (kept.size) on[at] = [...kept].sort()
  else delete on[at]
  writeSwitches({ everywhere: [...everywhere].sort(), projects: switches.projects, ...(Object.keys(on).length && { on }) })
  for (const invalidate of listeners) invalidate()
  return { name, state, project: root }
}

/**
 * The DSH skill provider (registered by plugins/kriya-tools): one rank-0
 * entry per turned-off name, invisible to the model and to `/name`.
 * @param {{ signal?: AbortSignal, invalidate?: () => void }} [control]
 */
export function switchProvider(control = {}) {
  if (control.invalidate) {
    const invalidate = control.invalidate
    listeners.add(invalidate)
    // `kriya skills off` in a terminal is another process: polled
    const file = switchesFile()
    watchFile(file, { interval: 2000, persistent: false }, invalidate)
    control.signal?.addEventListener("abort", () => {
      listeners.delete(invalidate)
      unwatchFile(file, invalidate)
    })
  }
  return {
    name: "kriya-switches",
    async list({ cwd } = {}) {
      return [...offFor(cwd ?? process.cwd())].map(([name, where]) => ({
        name,
        description: { here: "Turned off for this project in Kriya Harness.", auto: "Left out: this project has no video or audio." }[where] ?? "Turned off in Kriya Harness.",
        invocation: { modelInvocable: false, userInvocable: false },
        source: "custom",
        provider: "kriya-switches",
        rank: 0,
        locator: null,
      }))
    },
    async get() {
      return undefined
    },
  }
}
