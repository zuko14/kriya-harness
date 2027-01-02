import { randomBytes } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, fstatSync, lstatSync, unlinkSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve, sep } from "node:path"

import { tooBroad } from "./checkpoints.js"
import { refusal } from "./memory-local.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { canonicalPath, safeRealpath } from "./skill-switches.js"

// What Video Agent keeps on this computer (Harness 4.x, H4-42, HXD-37, part of the switch run-record; Kriya-Tavi docs/
// kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md): projects, styles, editing notes and guides, apart from the coding
// memory in every way. Each is one file, written whole under a lock. A file that is there and can't be understood is an
// error with its path, for reading and for writing: an empty list, saved over it, would be the loss. Nothing here knows
// the Editing Studio (src/edit/**).

export const VERSION = 1
export const MAX = Object.freeze({ projects: 200, styles: 200, notes: 500, guides: 40 })
export const NAME_CHARS = 80
export const TEXT_CHARS = 400
export const NOTE_CHARS = 600
export const RULES = 12
export const RULE_CHARS = 200
const LOCK_MS = 5000

export class VideoError extends Error {}

/** What a video is for: which craft guides go with it (kriya-skills), and what a new style starts from */
export const FORMATS = Object.freeze({
  short: Object.freeze({ label: "Short-form", about: "A reel, short or story: one idea, seen on a phone.", guides: ["shorts", "story", "captions", "sound", "color", "review"] }),
  long: Object.freeze({ label: "Long-form", about: "A video people sit down for: chapters, pace, a way back in.", guides: ["longform", "story", "captions", "sound", "color", "review"] }),
  podcast: Object.freeze({ label: "Podcast", about: "People talking, one or more cameras, and the clips from it.", guides: ["podcast", "talking-head", "captions", "sound", "review"] }),
  motion: Object.freeze({ label: "Motion explainer", about: "Drawn and animated: ideas, numbers, a product.", guides: ["motion", "data", "tutorial", "sound", "review"] }),
})
export const ASPECTS = Object.freeze(["16:9", "9:16", "1:1", "4:5", "21:9"])
/** A style's own words, in the order they are shown and told */
export const STYLE_TEXTS = Object.freeze({ pacing: "Pacing", cuts: "Cuts", captions: "Captions", typography: "Typography", colour: "Colour", broll: "B-roll", hook: "Opening", outro: "Ending" })
export const STYLE_LISTS = Object.freeze({ dos: "Always", donts: "Never", references: "Reference notes" })

/** Starting points: copied into the person's own draft, never saved by themselves */
export const PRESETS = Object.freeze({
  short: { name: "Short-form", format: "short", aspect: "9:16", shot: 2, loudness: -14, pacing: "Cut on the thought, not on the beat. Nothing stays once it has been understood.", cuts: "Hard cuts. A punch-in on the same take at most every third cut.", captions: "Two to four words at a time, in the lower third, above the app's own buttons.", hook: "The result or the question in the first two seconds. No greeting.", outro: "Ends on the last useful word.", dos: ["Keep the speaker's whole face in the frame"], donts: ["Cut a sentence so it means something else"] },
  long: { name: "Long-form", format: "long", aspect: "16:9", shot: 6, loudness: -14, pacing: "Slower than a short: let a point land before the next one.", cuts: "Jump cuts only to take out a mistake or a pause; cover the rest with B-roll.", captions: "A caption file beside the video, not burned in.", broll: "Shows what is being said at that moment, three seconds or longer.", hook: "What the viewer will have at the end, within twenty seconds.", outro: "One next step, then stop.", dos: ["Chapters with names that say what is in them"], donts: ["Put music under numbers or names"] },
  podcast: { name: "Podcast", format: "podcast", aspect: "16:9", shot: 9, loudness: -16, pacing: "The speaker's own pace. Take out false starts, keep thinking pauses.", cuts: "To whoever speaks; to the listener when a reaction says something.", captions: "A caption file with speakers' names.", hook: "The strongest thirty seconds first, then the introduction.", dos: ["Same loudness for every voice"], donts: ["Move an answer to another question"] },
  motion: { name: "Motion explainer", format: "motion", aspect: "16:9", shot: 4, loudness: -14, pacing: "One change at a time: something moves, then it is explained.", cuts: "Move between ideas by moving what is already on the screen.", typography: "One family, two sizes. Nothing smaller than a twentieth of the height.", colour: "Two colours and one for what matters now.", dos: ["Numbers on screen come from a source the person gave"], donts: ["Move something that shows nothing new"] },
})

export const videoDir = (home = kriyaHome()) => join(home, "video")
const fileOf = (kind, home) => join(videoDir(home), `${kind}.json`)

const line = (v, max) => typeof v === "string" && v.length <= max && !/[\0]/.test(v)
const flag = (v) => v === undefined || typeof v === "boolean"
const id = (v, letter) => typeof v === "string" && new RegExp(`^${letter}[0-9a-f]{8}$`).test(v)
const texts = (v, most, max) => Array.isArray(v) && v.length <= most && v.every((t) => line(t, max))

/**
 * What the person picked last, for the next session to start from (H4-43 D15): a model, a way of working, connectors and a
 * limit. Ids only; whether each is still there is asked when it is used
 */
const last = (v) =>
  v === undefined ||
  (v !== null && typeof v === "object" && !Array.isArray(v) && ["model", "mode"].every((k) => v[k] === undefined || line(v[k], 120)) && (v.connectors === undefined || texts(v.connectors, 24, 32)) && (v.limit === undefined || (Number.isSafeInteger(v.limit?.calls) && v.limit.calls >= 0)))

/** Whether one record is as this version writes it. What isn't is damage, never skipped */
const VALID = {
  projects: (p) => id(p.id, "p") && line(p.name, NAME_CHARS) && line(p.folder, 4096) && isAbsolute(p.folder) && (p.format === null || Object.hasOwn(FORMATS, p.format)) && texts(p.styles, 20, 20) && texts(p.campaigns, 50, 20) && last(p.last) && Number.isFinite(p.created),
  styles: (s) =>
    id(s.id, "s") && line(s.name, NAME_CHARS) && s.name !== "" && (s.format === null || Object.hasOwn(FORMATS, s.format)) && (s.aspect === null || ASPECTS.includes(s.aspect)) && (s.shot === null || Number.isFinite(s.shot)) && (s.loudness === null || Number.isFinite(s.loudness)) &&
    Object.keys(STYLE_TEXTS).every((k) => line(s[k], TEXT_CHARS)) && Object.keys(STYLE_LISTS).every((k) => texts(s[k], RULES, RULE_CHARS)) && typeof s.confirmed === "boolean" && flag(s.untrusted) && flag(s.pinned) && ["person", "agent"].includes(s.from) && last(s.last) && Number.isFinite(s.updated),
  notes: (n) => id(n.id, "n") && line(n.text, NOTE_CHARS) && n.text !== "" && (n.project === null || id(n.project, "p")) && typeof n.confirmed === "boolean" && flag(n.untrusted) && flag(n.pinned) && ["person", "agent"].includes(n.from) && Number.isFinite(n.updated),
  guides: (g) => id(g.id, "g") && line(g.name, NAME_CHARS) && line(g.folder, 4096) && isAbsolute(g.folder) && Array.isArray(g.guides) && g.guides.every((x) => line(x.name, 64) && line(x.about, 400) && line(x.file, 1024) && /^[0-9a-f]{64}$/.test(x.sha256)) && texts(g.servers, 40, 40) && Number.isFinite(g.at),
}

export const damaged = (file, why) => new VideoError(`${file} can't be read (${why}). Kriya left it as it is and changed nothing. Put back a good copy, or move the file away to begin again without it.`)

/** Everything of one kind. No file is none yet; a file that isn't right is an error */
export function readKind(kind, home = kriyaHome()) {
  const file = fileOf(kind, home)
  let text
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw damaged(file, error.code ?? "it can't be opened")
  }
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw damaged(file, "it isn't whole")
  }
  if (value?.v > VERSION) throw damaged(file, "a newer Kriya Harness wrote it")
  if (value?.v !== VERSION || !Array.isArray(value.items)) throw damaged(file, "it isn't what Kriya writes")
  const bad = value.items.findIndex((item) => !item || typeof item !== "object" || !VALID[kind](item))
  if (bad !== -1) throw damaged(file, `entry ${bad + 1} isn't what Kriya writes`)
  return value.items
}

/** One change at a time, from any Kriya process */
export function locked(home, work) {
  mkdirSync(videoDir(home), { recursive: true, mode: 0o700 })
  const lock = join(videoDir(home), ".lock")
  // A suspended writer is indistinguishable from a dead one by age. Never
  // steal, even across reboot. Reconcile abandoned locks with all writers stopped.
  const until = performance.now() + LOCK_MS
  const owner = JSON.stringify({ pid: process.pid, token: randomBytes(24).toString("hex") })
  let fd
  for (;;) {
    try {
      fd = openSync(lock, "wx", 0o600)
      break
    } catch (error) {
      if (error.code !== "EEXIST" && !(process.platform === "win32" && ["EPERM", "EACCES"].includes(error.code))) throw error
      if (performance.now() >= until) throw new VideoError("Another Kriya window is changing Video. Retry or reconcile the lock with all windows stopped.")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    writeFileSync(fd, owner)
    const owned = fstatSync(fd, { bigint: true })
    try {
      return work()
    } finally {
      const current = lstatSync(lock, { bigint: true, throwIfNoEntry: false })
      if (!current?.isFile() || current.dev !== owned.dev || current.ino !== owned.ino || current.size !== BigInt(owner.length) ||
          readFileSync(lock, "utf8") !== owner) throw new VideoError("Video writer lost ownership. Reconcile the lock.")
      unlinkSync(lock)
    }
  } finally {
    closeSync(fd)
  }
}

/** Reads, changes and writes one kind; `work` changes the list in place and its answer is returned */
function change(kind, home, work) {
  return locked(home, () => {
    const items = readKind(kind, home)
    const out = work(items)
    if (items.length > MAX[kind]) throw new VideoError(`There are ${MAX[kind]} ${kind} already. Remove one you no longer need.`)
    writeAtomic(fileOf(kind, home), `${JSON.stringify({ v: VERSION, items }, null, 1)}\n`)
    return out
  })
}

const newId = (letter) => `${letter}${randomBytes(4).toString("hex")}`
const WORDS = { projects: "project", styles: "style", notes: "note", guides: "set of guides" }
const find = (items, kind, wanted) => {
  const found = items.find((x) => x.id === wanted)
  if (!found) throw new VideoError(`There is no such ${WORDS[kind]}.`)
  return found
}
export const one = (kind, wanted, home = kriyaHome()) => find(readKind(kind, home), kind, wanted)

/** The person's text, one line where one is meant: checked for length, and for what is never kept (src/memory-local.js) */
function clean(value, max, what, { lines = true } = {}) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").replaceAll("\0", "").trim()
  const out = lines ? text : text.replace(/\s+/g, " ")
  if (out.length > max) throw new VideoError(`${what} is at most ${max} characters; this is ${out.length}.`)
  const why = out && refusal(out)
  if (why) throw new VideoError(`${what} wasn't saved: ${why}`)
  return out
}

/* ───────────────────────── projects ───────────────────────── */

const home2 = (path) => (/^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : path)

/** A folder a project can be: the person's own, not one that holds everything, nor Kriya's */
export function projectFolder(path, home = kriyaHome()) {
  const given = home2(String(path ?? "").trim())
  if (!isAbsolute(given)) throw new VideoError("Name the folder by its whole path, from the disk on.")
  const folder = canonicalPath(resolve(given))
  const kriya = safeRealpath(home)
  if (tooBroad(folder) || kriya === folder || kriya.startsWith(`${folder}${sep}`) || folder.startsWith(`${kriya}${sep}`)) throw new VideoError(`${folder} is too wide for a project, or Kriya's own. Choose the folder this video's footage is in.`)
  return folder
}

/** Adds a folder as a project, or makes one (`create`): the folder and its footage/, nothing in one that is there */
export function addProject({ folder: path, name, format = null, create = false } = {}, home = kriyaHome()) {
  const folder = projectFolder(path, home)
  const there = statSync(folder, { throwIfNoEntry: false })
  if (there && !there.isDirectory()) throw new VideoError(`${folder} is a file, not a folder.`)
  if (!there && !create) throw new VideoError(`There is no folder ${folder}.`)
  if (there && create && readdirSync(folder).length) throw new VideoError(`${folder} is there already, with files in it. Open it as a project instead.`)
  if (format !== null && !Object.hasOwn(FORMATS, format)) throw new VideoError("Kriya doesn't know that format.")
  const title = clean(name, NAME_CHARS, "A project's name", { lines: false }) || basename(folder).slice(0, NAME_CHARS)
  return change("projects", home, (items) => {
    const had = items.find((p) => p.folder === folder)
    if (had) return had
    if (create) mkdirSync(join(folder, "footage"), { recursive: true })
    const made = { id: newId("p"), name: title, folder, format, styles: readKind("styles", home).filter((s) => s.pinned && s.confirmed).map((s) => s.id).slice(0, 20), campaigns: [], created: Date.now() }
    items.unshift(made)
    return made
  })
}

export function editProject(wanted, given, home = kriyaHome()) {
  const name = given.name === undefined ? undefined : clean(given.name, NAME_CHARS, "A project's name", { lines: false })
  if (name === "") throw new VideoError("A project needs a name.")
  if (given.format != null && !Object.hasOwn(FORMATS, given.format)) throw new VideoError("Kriya doesn't know that format.")
  const known = given.styles && new Set(readKind("styles", home).map((s) => s.id))
  return change("projects", home, (items) => {
    const p = find(items, "projects", wanted)
    if (name !== undefined) p.name = name
    if (given.format !== undefined) p.format = given.format
    if (given.styles) p.styles = [...new Set(given.styles)].filter((s) => known.has(s)).slice(0, 20)
    if (given.campaign && !p.campaigns.includes(given.campaign)) {
      p.campaigns = [given.campaign, ...p.campaigns].slice(0, 50)
      if (p.kitHash) (p.campaignKits ??= {})[given.campaign] = { hash: p.kitHash, epoch: 1 }
    }
    return p
  })
}

/** Takes a project off the list. Its folder and everything in it stay */
export const removeProject = (wanted, home = kriyaHome()) => change("projects", home, (items) => void items.splice(items.indexOf(find(items, "projects", wanted)), 1))

/* ───────────────────────── styles ───────────────────────── */

const number = (value, [least, most], what) => {
  if (value === undefined || value === null || value === "") return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < least || n > most) throw new VideoError(`${what} is a number from ${least} to ${most}.`)
  return Math.round(n * 10) / 10
}

/** A style's fields as given, checked; what isn't given is left out */
function styleOf(given) {
  const out = {}
  const has = (k) => given[k] !== undefined
  if (has("name")) {
    out.name = clean(given.name, NAME_CHARS, "A style's name", { lines: false })
    if (!out.name) throw new VideoError("A style needs a name.")
  }
  if (has("format")) {
    if (given.format && !Object.hasOwn(FORMATS, given.format)) throw new VideoError("Kriya doesn't know that format.")
    out.format = given.format || null
  }
  if (has("aspect")) {
    if (given.aspect && !ASPECTS.includes(given.aspect)) throw new VideoError(`A frame is one of ${ASPECTS.join(", ")}.`)
    out.aspect = given.aspect || null
  }
  if (has("shot")) out.shot = number(given.shot, [0.3, 120], "The length of a shot, in seconds,")
  if (has("loudness")) out.loudness = number(given.loudness, [-40, -5], "Loudness, in LUFS,")
  for (const [k, label] of Object.entries(STYLE_TEXTS)) if (has(k)) out[k] = clean(given[k], TEXT_CHARS, label)
  for (const [k, label] of Object.entries(STYLE_LISTS)) {
    if (!has(k)) continue
    const list = (Array.isArray(given[k]) ? given[k] : String(given[k] ?? "").split(/\r?\n/)).map((t) => clean(t, RULE_CHARS, `A line of "${label}"`, { lines: false })).filter(Boolean)
    if (list.length > RULES) throw new VideoError(`"${label}" has at most ${RULES} lines.`)
    out[k] = list
  }
  return out
}

const blank = () => ({ format: null, aspect: null, shot: null, loudness: null, ...Object.fromEntries(Object.keys(STYLE_TEXTS).map((k) => [k, ""])), ...Object.fromEntries(Object.keys(STYLE_LISTS).map((k) => [k, []])) })

/** The person's own style: theirs, so confirmed. An agent's (`agent`) never is, whatever it says */
export function addStyle(given, { home = kriyaHome(), agent } = {}) {
  const fields = styleOf({ ...given, name: given?.name ?? "" })
  const style = { id: newId("s"), ...blank(), ...fields, pinned: false, confirmed: !agent, ...(agent?.untrusted && { untrusted: true }), from: agent ? "agent" : "person", ...(agent?.session && { session: agent.session }), created: Date.now(), updated: Date.now() }
  return change("styles", home, (items) => (items.unshift(style), style))
}

/** The person's change. It doesn't confirm: that is its own click */
export function editStyle(wanted, given, home = kriyaHome()) {
  const fields = styleOf(given)
  return change("styles", home, (items) => Object.assign(find(items, "styles", wanted), fields, { updated: Date.now() }))
}

export const copyStyle = (wanted, home = kriyaHome()) =>
  change("styles", home, (items) => {
    const from = find(items, "styles", wanted)
    const names = new Set(items.map((s) => s.name))
    const base = from.name.slice(0, NAME_CHARS - 9)
    let name = `${base} copy`
    for (let n = 2; names.has(name); n++) name = `${base} copy ${n}`
    const made = { ...structuredClone(from), id: newId("s"), name, pinned: false, created: Date.now(), updated: Date.now() }
    items.splice(items.indexOf(from), 0, made)
    return made
  })

/** Keeps a session's choice on its project, and the model and the mode on the first style it went with (D15) */
export function rememberChoice(project, style, { model, mode, connectors, limit }, home = kriyaHome()) {
  const works = { ...(model && { model }), ...(mode && { mode }) }
  change("projects", home, (items) => void (find(items, "projects", project).last = { ...works, ...(connectors && { connectors }), ...(limit && { limit }) }))
  if (style && Object.keys(works).length) change("styles", home, (items) => void (find(items, "styles", style).last = works))
}

/* ───────────────────────── notes ───────────────────────── */

export function addNote(given, { home = kriyaHome(), agent } = {}) {
  const text = clean(given?.text, NOTE_CHARS, "A note")
  if (!text) throw new VideoError("A note needs words.")
  const project = given.project ?? null
  if (project !== null) one("projects", project, home)
  const note = { id: newId("n"), text, project, pinned: false, confirmed: !agent, ...(agent?.untrusted && { untrusted: true }), from: agent ? "agent" : "person", ...(agent?.session && { session: agent.session }), created: Date.now(), updated: Date.now() }
  return change("notes", home, (items) => {
    // An agent that says the same thing again adds nothing
    const had = items.find((n) => n.text === text && n.project === project)
    if (had) return had
    items.unshift(note)
    return note
  })
}

export function editNote(wanted, given, home = kriyaHome()) {
  const text = clean(given.text, NOTE_CHARS, "A note")
  if (!text) throw new VideoError("A note needs words.")
  return change("notes", home, (items) => Object.assign(find(items, "notes", wanted), { text, updated: Date.now() }))
}

/* ───────────────────────── both ───────────────────────── */

const LIBRARY = ["styles", "notes"]
const library = (kind) => {
  if (!LIBRARY.includes(kind)) throw new VideoError("That is a style or a note.")
  return kind
}

/**
 * The person has read it and it is right. What was written after the session had read the web or a connector could carry
 * someone else's words, so it takes a second, explicit yes (`read`).
 */
export const confirmItem = (kind, wanted, { read = false, home = kriyaHome() } = {}) =>
  change(library(kind), home, (items) => {
    const item = find(items, kind, wanted)
    if (item.untrusted && !read) throw new VideoError("This was written after the session had read the web or a connector. Read it word for word, then confirm it as read.")
    delete item.untrusted
    return Object.assign(item, { confirmed: true, updated: Date.now() })
  })

export const pinItem = (kind, wanted, pinned, home = kriyaHome()) =>
  change(library(kind), home, (items) => {
    const item = find(items, kind, wanted)
    if (pinned && !item.confirmed) throw new VideoError("Confirm it first: what isn't confirmed goes with no session.")
    item.pinned = pinned === true
    return item
  })

export function forgetItem(kind, wanted, home = kriyaHome()) {
  change(library(kind), home, (items) => void items.splice(items.indexOf(find(items, kind, wanted)), 1))
  // Best effort: a project that still names it simply doesn't find it
  if (kind === "styles" && readKind("projects", home).some((p) => p.styles.includes(wanted))) change("projects", home, (items) => items.forEach((p) => (p.styles = p.styles.filter((s) => s !== wanted))))
}

/* ───────────────────────── guides from a folder ───────────────────────── */

export const addGuides = (given, home = kriyaHome()) =>
  change("guides", home, (items) => {
    const at = items.findIndex((g) => g.folder === given.folder)
    const made = { id: at === -1 ? newId("g") : items[at].id, ...given, at: Date.now() }
    if (at === -1) items.push(made)
    else items[at] = made
    return made
  })
export const removeGuides = (wanted, home = kriyaHome()) => change("guides", home, (items) => items.splice(items.indexOf(find(items, "guides", wanted)), 1)[0])

/** For the page: every kind, each with its own error, so one damaged file never hides the others */
export function readAll(home = kriyaHome()) {
  const out = { errors: {} }
  for (const kind of Object.keys(MAX)) {
    try {
      out[kind] = readKind(kind, home)
    } catch (error) {
      if (!(error instanceof VideoError)) throw error
      out[kind] = []
      out.errors[kind] = error.message
    }
  }
  return out
}

export const hasVideo = (home = kriyaHome()) => existsSync(videoDir(home))

// Internal compare-and-swap for confirmed kit revisions. Project edits from the page cannot set pins.
export function updateKitPin(project, home, update) {
  return change("projects", home, (items) => update(find(items, "projects", project)))
}
