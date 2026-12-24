import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"

import { kriyaHome } from "./paths.js"
import { canonicalPath, projectRoot } from "./skill-switches.js"

// Run record v3 (Harness 3.0 HX2, switch run-record; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/ARCHITECTURE.md §5): one append-only JSON-lines
// file per session under ~/.kriya/runs/<projectKey>/<session>.jsonl, each line
// {"v":3,"t":<ms>,"kind":…}. It holds what happened (which engines ran or were
// skipped and why, tool names and outcomes, verdicts, token counts), never what a
// file, command or message said: only allowlisted short fields are kept, and
// every string passes the redactor. Records are inert files: off, nothing writes.

export const RECORD_VERSION = 3
/** Per project; the oldest sessions go first (ARCHITECTURE §6 "Disk") */
export const MAX_PROJECT_BYTES = 20 * 1024 * 1024
const SESSION = /^[A-Za-z0-9_-]{1,128}$/
const KIND = /^[a-z][a-z0-9:_-]{0,39}$/
const MAX_STRING = 200
/** Entries one list or object keeps */
export const MAX_LIST = 64
// A rotation pass at most every this many appends per project (and on each session start)
const ROTATE_EVERY = 200

export const projectKey = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16)
export const runsDir = (home = kriyaHome()) => join(home, "runs")

export class RunRecordError extends Error {}

/** The record file of one session in the project `cwd` belongs to */
export function recordFile(cwd, session, home = kriyaHome()) {
  if (!SESSION.test(String(session))) throw new RunRecordError("That session id can't name a run record.")
  return join(runsDir(home), projectKey(projectRoot(cwd)), `${session}.jsonl`)
}

/** Hides anything secret-looking in a short string (keys, tokens, passwords, URL credentials) */
export const redact = (text) =>
  String(text)
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, "$1 ***")
    .replace(/([\w-]*(?:token|secret|password|passwd|pwd|api[_-]?key|auth)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1***")
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abpr]|AKIA)[-_A-Za-z0-9]{12,}/g, "***")
    .replace(/(\/\/[^/\s:@]+:)[^/\s@]+@/g, "$1***@")

/** One field value as recorded: numbers, booleans, short redacted strings and lists of those */
function clean(value, depth = 0) {
  if (value === null || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string") return redact(value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value)
  if (Array.isArray(value) && depth < 2) return value.slice(0, MAX_LIST).map((v) => clean(v, depth + 1)).filter((v) => v !== undefined)
  if (value && typeof value === "object" && depth < 2) {
    const out = {}
    for (const [k, v] of Object.entries(value).slice(0, MAX_LIST)) {
      const c = clean(v, depth + 1)
      if (c !== undefined) out[k] = c
    }
    return out
  }
  return undefined
}

/** A path as recorded: relative inside the project, never a path outside it (it may name the person) */
export function recordedPath(cwd, path) {
  if (typeof path !== "string" || !path) return undefined
  const root = projectRoot(cwd)
  const rel = isAbsolute(path) ? relative(root, canonicalPath(path)) : path
  if (!rel || /^\.\.(?:[\\/]|$)/.test(rel) || isAbsolute(rel)) return "<outside the project>"
  return rel.split(sep).join("/")
}

const appended = new Map()

/** Deletes the oldest session files of one project until it fits `max`; never `keep` */
export function rotate(dir, max = MAX_PROJECT_BYTES, keep) {
  let files
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => {
        const s = statSync(join(dir, f))
        return { path: join(dir, f), size: s.size, mtime: s.mtimeMs }
      })
  } catch {
    return []
  }
  let total = files.reduce((n, f) => n + f.size, 0)
  const removed = []
  for (const f of files.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= max) break
    if (f.path === keep) continue
    try {
      unlinkSync(f.path)
      total -= f.size
      removed.push(f.path)
    } catch {
      // Gone already, or not ours to delete: the next pass tries again
    }
  }
  return removed
}

/**
 * Appends one event: a single write of one whole line, so a crash leaves the
 * record readable (at worst without its last line). Never throws: a run record
 * never stops a session.
 * @returns {boolean} whether the line was written
 */
export function record(cwd, session, kind, fields = {}, { home = kriyaHome(), now = Date.now(), max = MAX_PROJECT_BYTES } = {}) {
  try {
    if (!KIND.test(kind)) return false
    const file = recordFile(cwd, session, home)
    const dir = join(file, "..")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const { v: _v, t: _t, kind: _k, ...rest } = clean(fields) ?? {}
    appendFileSync(file, `${JSON.stringify({ v: RECORD_VERSION, t: now, kind, ...rest })}\n`, { mode: 0o600 })
    const count = (appended.get(dir) ?? 0) + 1
    appended.delete(dir)
    appended.set(dir, count)
    if (appended.size > 500) appended.delete(appended.keys().next().value)
    if (kind === "session" || count % ROTATE_EVERY === 0) rotate(dir, max, file)
    return true
  } catch {
    return false
  }
}

/**
 * Reads one record: every line that parses, old versions too (a line without
 * `v` is version 1); a torn last line from a crash is left out.
 */
export function readRecord(file) {
  let text
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return []
  }
  const events = []
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (!event || typeof event !== "object" || typeof event.kind !== "string") continue
      events.push({ ...event, v: Number.isInteger(event.v) ? event.v : 1 })
    } catch {
      // A torn line: skipped
    }
  }
  return events
}

/** Every session record of the project `cwd` is in, newest first */
export function projectRecords(cwd, home = kriyaHome()) {
  const dir = join(runsDir(home), projectKey(projectRoot(cwd)))
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ session: f.slice(0, -6), file: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
  } catch {
    return []
  }
}
