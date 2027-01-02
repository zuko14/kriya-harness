import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { tooBroad } from "./checkpoints.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { projectRoot } from "./skill-switches.js"

// Harness 4.0 H4-07, "What left this computer": for each session, which project files went to which model provider or
// MCP connector, with their sha256 and the time. Names and hashes; never a file's text, a request or a reply. The
// record stays in ~/.kriya/egress and is deleted with its session. plugins/keyguard shows it every model request on
// its way out, the two MCP plugins every call.
//
// A file is on it for one of two reasons: its text stood in what was sent (a whole line of 16 characters, or a longer
// run), or a tool call whose answer was sent named it. The second can say too much (`wc -l a.js`), and says so.
// shortcut: text that stands in more than three files is put to none of them, and only the first 5,000 files and
// 12 MB of a project are compared by text; beyond that a file is on the record only when a call named it.

export const LIMITS =
  "This covers model requests and connector calls made by this session and its helpers. It doesn't cover what a command with network access, a push, web search, the web browser or an outside builder (Crew) sends by itself. A file counts when its text was recognised, or when a tool call named it; text that many files share is put to none."

/* ───────────────────────────── the project's text ───────────────────────────── */

const SKIP = new Set(["node_modules", ".git", ".hg", "dist", "build", "out", ".next", ".venv", "venv", "target", "vendor", "__pycache__", ".cache", "coverage", "Pods", ".gradle"])
export const MAX_FILES = 5000
export const MAX_FILE_BYTES = 512 * 1024
export const MAX_BYTES = 12 * 1024 * 1024

/** The files of a project, git-ignored ones too: { path, rel, size, stamp }, in a fixed order */
export function* projectFiles(root, max = MAX_FILES, missed = () => {}) {
  let left = max
  const walk = function* (dir, prefix, depth) {
    let entries = []
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    } catch {
      missed("directory")
    }
    for (const e of entries) {
      if (left <= 0) return missed("file count")
      const path = join(dir, e.name)
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue
        if (depth >= 12) missed("depth")
        else yield* walk(path, `${prefix}${e.name}/`, depth + 1)
      } else if (e.isFile()) {
        left--
        let st
        try {
          st = statSync(path)
        } catch {
          missed("stat")
        }
        if (st) yield { path, rel: `${prefix}${e.name}`, size: st.size, stamp: `${st.mtimeMs}:${st.size}` }
      }
    }
  }
  yield* walk(root, "", 0)
}

const shaOf = (data) => createHash("sha256").update(data).digest("hex")
const GRAM = 16
// Two 32-bit rolling hashes joined into one 53-bit number: with a million runs a false match isn't to be expected
const P1 = 0x01000193
const P2 = 0x5bd1e995
const power = (p, n) => Array.from({ length: n }).reduce((x) => Math.imul(x, p), 1)
const [TOP1, TOP2] = [power(P1, GRAM - 1), power(P2, GRAM - 1)]
const joined = (a, b) => (a >>> 0) * 0x200000 + (b >>> 11)

/** Every run of 16 characters: `each(hash, where it begins)` */
function runs(text, each, step = 1) {
  let a = 0
  let b = 0
  for (let i = 0; i < text.length; i++) {
    if (i >= GRAM) {
      const gone = text.charCodeAt(i - GRAM) + 1
      a = (a - Math.imul(gone, TOP1)) | 0
      b = (b - Math.imul(gone, TOP2)) | 0
    }
    const c = text.charCodeAt(i) + 1
    a = (Math.imul(a, P1) + c) | 0
    b = (Math.imul(b, P2) + c) | 0
    if (i >= GRAM - 1 && (i - GRAM + 1) % step === 0) each(joined(a, b), i - GRAM + 1)
  }
}
function lineHash(line) {
  let a = 7
  let b = 11
  for (let i = 0; i < line.length; i++) {
    a = (Math.imul(a, P1) + line.charCodeAt(i) + 1) | 0
    b = (Math.imul(b, P2) + line.charCodeAt(i) + 1) | 0
  }
  return joined(a, b)
}
// A run of 47 holds two neighbouring marks wherever it is cut; a shorter line has a mark of its own
const MARKED = GRAM * 3 - 1

/** hash → numbers, in two flat arrays: a Map of a million entries would take several times the memory */
class Table {
  constructor(size = 1 << 12) {
    this.keys = new Float64Array(size)
    this.values = new Int32Array(size)
    this.count = 0
  }
  add(key, value) {
    if (this.count * 2 > this.keys.length) {
      const old = this
      const next = new Table(this.keys.length * 2)
      old.keys.forEach((k, i) => old.values[i] && next.add(k, old.values[i]))
      Object.assign(this, next)
    }
    const mask = this.keys.length - 1
    let at = key % this.keys.length & mask
    // The same text in many files: five are enough to know that it's shared
    for (let same = 0; this.values[at]; at = (at + 1) & mask) if (this.keys[at] === key && ++same >= 5) return
    this.keys[at] = key
    this.values[at] = value
    this.count++
  }
  all(key) {
    const mask = this.keys.length - 1
    const found = []
    for (let at = key % this.keys.length & mask; this.values[at]; at = (at + 1) & mask) if (this.keys[at] === key) found.push(this.values[at])
    return found
  }
}

/** A project's files, recognisable by their text. A version once seen stays known: it can still be in a conversation */
class ProjectText {
  constructor(root) {
    this.root = root
    this.stamps = new Map()
    this.versions = [] // { rel, sha256, first: its first mark's number }
    this.marks = new Table()
    this.lines = new Table()
    this.next = 1
    this.coverage = new Set()
    this.bytes = 0
  }
  refresh(skip) {
    this.retry = false
    const missed = reason => {
      this.coverage.add(reason)
      if (["read", "stat", "directory"].includes(reason)) this.retry = true
    }
    if (tooBroad(this.root)) return missed("project scope")
    // The first look takes 12 MB; what changes during the session has as much room again
    const room = this.stamps.size ? MAX_BYTES * 2 : MAX_BYTES
    for (const f of projectFiles(this.root, MAX_FILES, missed)) {
      if (this.stamps.get(f.rel) === f.stamp || f.size === 0 || skip(f.path)) continue
      if (f.size > MAX_FILE_BYTES || this.bytes + f.size > room) {
        missed(f.size > MAX_FILE_BYTES ? "file size" : "byte limit")
        continue
      }
      let data
      try {
        data = readFileSync(f.path)
      } catch {
        missed("read")
        continue
      }
      if (!data.includes(0)) {
        this.bytes += data.length
        this.add(f.rel, data)
      }
      this.stamps.set(f.rel, f.stamp)
    }
  }
  add(rel, data) {
    const sha256 = shaOf(data)
    if (this.versions.some((v) => v.rel === rel && v.sha256 === sha256)) return
    const text = data.toString("utf8").replaceAll("\r\n", "\n")
    const id = this.versions.push({ rel, sha256, first: this.next })
    runs(text, (hash) => this.marks.add(hash, this.next++), GRAM)
    // A number no mark has, so two files' marks are never neighbours
    this.next++
    for (const line of text.split("\n")) {
      const t = line.trim()
      if (t.length >= GRAM && t.length < MARKED) this.lines.add(lineHash(t), id)
    }
  }
  versionOf(mark) {
    let low = 0
    let high = this.versions.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (this.versions[mid].first <= mark) low = mid
      else high = mid - 1
    }
    return low + 1
  }
  /** The versions whose text stands in `text` */
  in(text) {
    const found = new Set()
    if (text.length < GRAM || !this.versions.length) return found
    const shared = []
    const hit = (ids) => {
      const names = new Set(ids.map((id) => this.versions[id - 1].rel))
      if (names.size === 1) ids.forEach((id) => found.add(id))
      else if (names.size > 1 && names.size <= 3) shared.push(ids)
    }
    const seen = new Map()
    runs(text, (hash, at) => {
      const marks = this.marks.all(hash)
      if (!marks.length) return
      seen.set(at, marks)
      const before = seen.get(at - GRAM)
      if (before) hit([...new Set(marks.filter((m) => before.includes(m - 1)).map((m) => this.versionOf(m)))])
    })
    for (const line of text.split("\n")) {
      // As it is, and without a tool's line number, path or diff sign in front
      for (const t of new Set([line.trim(), line.replace(/^.*?\d+\s*[:|→\t-]\s?/, "").trim(), line.replace(/^\s*[+\->]\s?/, "").trim()])) if (t.length >= GRAM && t.length < MARKED) hit(this.lines.all(lineHash(t)))
    }
    // Text two or three files share: theirs, unless one of them is here for a better reason
    for (const ids of shared) if (!ids.some((id) => found.has(id))) ids.forEach((id) => found.add(id))
    return found
  }
}

/* ───────────────────────────── where it goes ───────────────────────────── */

/** The place a model id stands for, in words; undefined for a model on this computer */
export function destinationOf(model, env = process.env) {
  const id = String(model ?? "")
  if (id === "local" || /^local-\d+$/.test(id)) return undefined
  // These lead with the head model; the calls of their other levels carry their own ids
  if (["orchestra", "cascade", "local-lead"].includes(id)) return env.KRIYA_ORCHESTRA_HEAD ? destinationOf(env.KRIYA_ORCHESTRA_HEAD, env) : "Kriya"
  if (["balanced", "budget", "escalation"].includes(id)) return "Kriya"
  try {
    const own = JSON.parse(env.KRIYA_OWN_MODELS ?? "[]").find((m) => m.id === id)
    if (own) return String(own.name)
  } catch {
    // Named by its id
  }
  return id || "an unnamed model"
}

/* ───────────────────────────── the record ───────────────────────────── */

const ID = /^[\w-]{1,128}$/
const MAX_ENTRIES = 5000
const fileOf = (id, home) => join(home, "egress", `${id}.json`)
const empty = (session) => ({ version: 1, session, sent: [] })

export function readSent(session, home = kriyaHome()) {
  if (!ID.test(session)) return empty(session)
  try {
    const value = JSON.parse(readFileSync(fileOf(session, home), "utf8"))
    if (Array.isArray(value?.sent) && value.sent.every(row => typeof row?.path === "string" && typeof row.to === "string") &&
        (value.coverage === undefined || Array.isArray(value.coverage))) return value
  } catch (error) {
    // Nothing was sent yet
    if (error.code === "ENOENT") return empty(session)
  }
  return { ...empty(session), damaged: true }
}
/** Deletes a session's record */
export const dropSent = (session, home = kriyaHome()) => void (ID.test(session) && rmSync(fileOf(session, home), { force: true, recursive: true }))
/** The session whose record is newest */
export function latestSent(home = kriyaHome()) {
  try {
    const files = readdirSync(join(home, "egress")).filter((f) => f.endsWith(".json") && f !== "never.json")
    return files.map((f) => ({ id: f.slice(0, -5), at: statSync(join(home, "egress", f)).mtimeMs })).sort((a, b) => b.at - a.at)[0]?.id
  } catch {
    return undefined
  }
}

const strings = function* (value) {
  if (typeof value === "string") yield value
  else if (Array.isArray(value)) for (const v of value) yield* strings(v)
  else if (value && typeof value === "object" && !ArrayBuffer.isView(value)) for (const v of Object.values(value)) yield* strings(v)
}
const parsed = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
/** Text, and what it holds when it is JSON itself */
const readings = (text) => [text, ...(/\\[n"\\rt]/.test(text) ? [text.replace(/\\(["\\/nrt])/g, (_all, c) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c)] : [])].map((t) => t.replaceAll("\r\n", "\n"))

/** The files a tool call's arguments name, where they exist */
function namedIn(args, cwd) {
  const found = new Set()
  let looked = 0
  for (const text of strings(args)) {
    if (text.length > 20_000) continue
    for (const word of new Set([text, ...text.split(/[\s"'`;|&<>()=,]+/)])) {
      if (!word || word.length > 1000 || /[\0\n*]/.test(word) || looked++ > 400) continue
      // Looking at a \\server\share path on Windows would sign in to that server
      if (process.platform === "win32" && /^[\\/]{2}/.test(word)) continue
      let path = word
      if (word.startsWith("file://")) {
        try {
          path = fileURLToPath(word)
        } catch {
          continue
        }
      } else if (/^~[\\/]/.test(word)) path = join(homedir(), word.slice(2))
      const full = isAbsolute(path) ? path : resolve(cwd, path)
      if (statSync(full, { throwIfNoEntry: false })?.isFile()) found.add(full)
    }
  }
  return found
}

/**
 * Watches what goes out and keeps the record.
 * @param {{ headerOf?: (id: string) => any, skip?: (path: string) => boolean, home?: string }} host
 *   headerOf: a session's header (its folder, its parent); skip: a path whose text is never sent, so it's never looked for
 */
export function createLedger({ home = kriyaHome(), env = process.env, headerOf = () => undefined, skip = () => false, now = () => new Date() } = {}) {
  const projects = new Map()
  const records = new Map()
  const known = new WeakMap()
  let last

  const topOf = (id) => {
    let at = id
    for (let i = 0; i < 20; i++) {
      const up = headerOf(at)?.parentSession
      if (!up) return at
      at = up
    }
    return at
  }
  const placeOf = (session) => {
    const cwd = headerOf(session)?.cwd ?? process.cwd()
    const root = projectRoot(cwd)
    if (!projects.has(root)) projects.set(root, new ProjectText(root))
    return { cwd, project: projects.get(root) }
  }
  const recordOf = (session) => {
    if (!records.has(session)) records.set(session, { value: readSent(session, home), done: new Map() })
    return records.get(session)
  }
  const nameOf = (project, path) => {
    const rel = relative(project.root, path)
    return rel.startsWith("..") || isAbsolute(rel) ? path : rel.replaceAll("\\", "/")
  }

  /** What a value being sent holds of the project: [{ path, sha256, how }] */
  function evidence(value, { cwd, project }, args) {
    const found = new Map()
    const add = (path, sha256, how) => found.set(`${path}\0${sha256}`, { path, sha256, how })
    if (args !== undefined)
      for (const path of namedIn(args, cwd)) {
        if (skip(path)) continue
        try {
          add(nameOf(project, path), shaOf(readFileSync(path)), "named")
        } catch {
          // Gone since: nothing to give a hash of
        }
      }
    for (const text of strings(value)) for (const reading of readings(text)) for (const id of project.in(reading)) add(project.versions[id - 1].rel, project.versions[id - 1].sha256, "text")
    return [...found.values()]
  }

  function note(session, to, items, project) {
    const record = recordOf(session)
    const { value } = record
    const coverage = [...new Set([...(value.coverage ?? []), ...project.coverage])]
    let changed = coverage.length > (value.coverage?.length ?? 0)
    if (changed) Object.assign(value, { partial: true, coverage })
    for (const item of items) {
      const old = value.sent.find((e) => e.to === to && e.path === item.path && e.sha256 === item.sha256)
      if (old && (old.how === "text" || item.how === "named")) continue
      if (old) old.how = "text"
      else if (value.sent.length >= MAX_ENTRIES) value.full = true
      else value.sent.push({ to, path: item.path, sha256: item.sha256, how: item.how, at: now().toISOString() })
      changed = true
    }
    if (!changed && !value.unsaved) return
    try {
      mkdirSync(join(home, "egress"), { recursive: true, mode: 0o700 })
      const { unsaved, ...clean } = value
      writeAtomic(fileOf(session, home), `${JSON.stringify(unsaved ? { ...clean, gap: true } : clean)}\n`)
      if (unsaved) Object.assign(value, { unsaved: undefined, gap: true })
    } catch {
      // Keeping the record never stops the work; that it has a hole is part of it
      value.unsaved = true
    }
  }

  return {
    /** A model request on its way out, already without what is never sent. Never throws, never changes it */
    request(options) {
      try {
        const id = ID.test(String(options?.sessionId ?? "")) ? String(options.sessionId) : last
        const to = destinationOf(options?.model, env)
        if (!id) return
        const session = topOf(id)
        last = session
        if (to === undefined) return
        const place = placeOf(id)
        const { done } = recordOf(session)
        if (!done.has(to)) done.set(to, new WeakSet())
        const gone = done.get(to)
        const messages = Array.isArray(options.messages) ? options.messages : []
        const fresh = messages.some((m) => m && typeof m === "object" && !known.has(m))
        if (place.project.retry || fresh || options.system !== undefined) place.project.refresh(skip)
        const calls = new Map()
        const items = []
        for (const m of messages) {
          if (!m || typeof m !== "object") continue
          for (const b of Array.isArray(m.content) ? m.content : []) if (b?.type === "tool-call") calls.set(b.id, b.arguments)
          if (gone.has(m)) continue
          if (!place.project.retry) gone.add(m)
          if (!known.has(m)) {
            const args = m.role === "tool" && !m.isError ? calls.get(m.toolCallId) : undefined
            known.set(m, evidence(m.content, place, typeof args === "string" ? (parsed(args) ?? args) : args))
          }
          items.push(...known.get(m))
          if (place.project.retry) known.delete(m)
        }
        if (options.system !== undefined && gone.system !== JSON.stringify(options.system)) {
          if (!place.project.retry) gone.system = JSON.stringify(options.system)
          items.push(...evidence(options.system, place))
        }
        note(session, to, items, place.project)
      } catch {
        if (last) recordOf(last).value.unsaved = true
      }
    },
    /** A connector call on its way out */
    connector(exec, name, args) {
      try {
        const id = String(exec?.agent?.session?.id ?? exec?.agent?.id ?? last ?? "")
        if (!ID.test(id)) return
        const cwd = exec?.agent?.session?.header?.cwd
        const place = placeOf(id)
        place.project.refresh(skip)
        note(topOf(id), `connector ${name}`, evidence(args, cwd ? { ...place, cwd } : place, args), place.project)
      } catch {
        if (last) recordOf(last).value.unsaved = true
      }
    },
    current: (session) => recordOf(session).value,
    forget: (session) => records.delete(session),
  }
}

// The MCP plugins run in the same process as plugins/keyguard, which makes the ledger; without one, nothing is noted
let shared
export const shareLedger = (ledger) => void (shared = ledger)
export const noteConnector = (exec, name, args) => shared?.connector(exec, name, args)

/* ───────────────────────────── in words ───────────────────────────── */

/** By place, in the order of first sending: [{ to, files: [{ path, sha256, how, at }] }] */
export function byPlace(record) {
  const places = new Map()
  for (const { to, ...file } of record.sent) places.set(to, [...(places.get(to) ?? []), file])
  return [...places].map(([to, files]) => ({ to, files }))
}
export const gapText = (record) =>
  [record.damaged && "An earlier part of this record is damaged and can't be read, so more may have been sent.", record.unsaved && "Part of this record couldn't be saved.", record.gap && "Part of this record is missing: it couldn't be saved at the time.", record.full && `Only the first ${MAX_ENTRIES} entries were kept.`, record.coverage?.length && ("Incomplete text comparison (" + record.coverage.join(", ") + ")."), record.partial && !record.coverage?.length && "Some of this project's files are too big or too many to compare by text; those are here only when a tool call named them."].filter(Boolean).join(" ")

export function sentText(record) {
  const lines = record.sent.length ? [`Project files that left this computer in session ${record.session}:`] : ["No project file is on record as sent."]
  for (const { to, files } of byPlace(record)) {
    lines.push("", `${to}: ${files.length} file${files.length === 1 ? "" : "s"}`)
    for (const f of files) lines.push(`  ${f.path}  sha256 ${f.sha256.slice(0, 12)}  ${f.at.slice(0, 16).replace("T", " ")} UTC${f.how === "named" ? "  (named by a tool call; its text wasn't recognised)" : ""}`)
  }
  return [...lines, "", ...[gapText(record), LIMITS].filter(Boolean)].join("\n")
}
