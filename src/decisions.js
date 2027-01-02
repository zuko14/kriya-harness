import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { createHash } from "node:crypto"
import { causalCheck, followsFailure } from "./failure.js"
import { redactLine } from "./critic.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { outlineText } from "./recon.js"
import { projectKey } from "./runrecord.js"
import { projectRoot } from "./skill-switches.js"

// Decision notes (Session 1A, switch decisions): what was decided and why, what was tried and dropped, which
// checks failed and what fixed them, and the files and symbols worked on. A summary of a summary drifts; a note
// is written once and shown word for word after every compaction. The lead writes decisions (kriya_note); the
// rest is read from Kriya's own records by code. One small file per session, ~/.kriya/decisions/<project>/.
// Shown through late text (src/late-text.js), so the cached prefix never changes for it.

export const NOTES_CHARS = 3000
export const MAX_ENTRIES = 150
const MAX_FILES = 40
const MAX_SYMBOLS = 8
const WHAT = 300
const SHORT = 200

export class NoteError extends Error {}

/** One session's notes, in its project's folder */
export function notesFile(cwd, session, home = kriyaHome()) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(session))) throw new NoteError("That session id can't name a notes file.")
  return join(home, "decisions", projectKey(projectRoot(cwd)), `${session}.json`)
}

/** Deletes one session's notes, whichever project they're in (a deleted session leaves none behind) */
export function dropNotes(session, home = kriyaHome()) {
  const root = join(home, "decisions")
  let projects = []
  try {
    projects = readdirSync(root)
  } catch {
    // No notes yet
  }
  for (const project of projects) {
    const file = join(root, project, `${session}.json`)
    rmSync(file, { force: true })
    rmSync(`${file}.damaged`, { force: true })
  }
}

/** The notes as saved; none yet, or a file that can't be read, is an empty set */
export function readNotes(file, onDamage) {
  const empty = { v: 1, next: 1, processed: [], entries: [], files: {} }
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"))
    if (Array.isArray(saved?.entries) && saved.files && typeof saved.files === "object" && Number.isInteger(saved.next)) return { ...empty, ...saved }
  } catch (error) {
    if (error.code === "ENOENT") return empty
  }
  onDamage?.()
  return empty
}

/** Reads, changes and saves in one go; a change that throws or changes nothing saves nothing. @returns what `change` returned */
export function changeNotes(file, change) {
  let damaged = false
  const notes = readNotes(file, () => { damaged = true })
  const before = JSON.stringify(notes)
  const result = change(notes)
  // Over the bound, what no longer matters goes first: replaced decisions and settled failures, then the oldest
  while (notes.entries.length > MAX_ENTRIES) {
    const settled = notes.entries.findIndex((e) => e.replacedBy || e.fixed || e.then)
    notes.entries.splice(settled === -1 ? 0 : settled, 1)
  }
  const paths = Object.keys(notes.files)
  for (const path of paths.slice(0, Math.max(0, paths.length - MAX_FILES))) delete notes.files[path]
  const after = JSON.stringify(notes)
  if (after !== before) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    // Preserve the original before recovering. Never replace an earlier recovery copy.
    if (damaged) {
      try {
        writeFileSync(`${file}.damaged`, readFileSync(file), { flag: "wx", mode: 0o600 })
      } catch (error) {
        if (error.code !== "EEXIST") throw error
      }
    }
    writeAtomic(file, `${after}\n`)
  }
  return result
}

const line = (value, max) => {
  const text = redactLine(String(value ?? "").replace(/\s+/g, " ").trim())
  return text.length > max ? `${text.slice(0, max)}…` : text
}
const list = (value, n, max) => (Array.isArray(value) ? value.filter((v) => typeof v === "string" && v.trim()).slice(0, n).map((v) => line(v, max)) : [])
const add = (notes, letter, entry) => {
  const id = `${letter}${notes.next++}`
  notes.entries.push({ id, ...entry })
  return id
}

/** A decision of the lead's. `replaces` names an earlier one, which then stays out of sight but in the file. */
export function decide(notes, { what, why, rejected, files, replaces } = {}, { seq = 0, at = new Date().toISOString() } = {}) {
  if (typeof what !== "string" || !what.trim() || typeof why !== "string" || !why.trim()) throw new NoteError("A note needs `what` was decided and `why`.")
  const old = replaces ? notes.entries.find((e) => e.kind === "decision" && e.id === replaces) : undefined
  if (replaces && !old) throw new NoteError(`There's no decision ${line(replaces, 20)} to replace.`)
  const id = add(notes, "D", { kind: "decision", at, seq, what: line(what, WHAT), why: line(why, WHAT), rejected: list(rejected, 3, SHORT), files: list(files, 8, 120), ...(old && { replaces: old.id }) })
  if (old) old.replacedBy = id
  return id
}

const firstLine = (text) => String(text ?? "").split("\n").find((l) => l.trim()) ?? ""

/**
 * The recorded check runs since the last look (src/verify.js's progress file), as failures with what came of
 * them: the same one again counts up, another one follows from it, a pass names the files changed in between.
 */
export function learnRuns(notes, runs, { seq = 0 } = {}) {
  notes.processed ??= []
  const seen = new Set(notes.processed)
  const occurrences = new Map()
  delete notes.lastRun
  for (const run of runs) {
    if (typeof run?.at !== "string") continue
    // Legacy ledgers have no IDs. Mutable excerpts and stall flags aren't identity.
    const key = run.runId ?? createHash("sha256").update(JSON.stringify([run.at, run.step, run.command, run.status, run.sig])).digest("hex")
    const index = occurrences.get(key) ?? 0
    occurrences.set(key, index + 1)
    const idKey = run.runId ?? key + ":" + index
    if (seen.has(idKey)) continue
    seen.add(idKey)
    notes.processed.push(idKey)
    let open = notes.entries.findLast((e) => e.kind === "failure" && e.step === line(run.step, 100) && !e.fixed && !e.then && !e.inconclusive)
    const eligible = causalCheck(run)
    if (!eligible || (open && (open.command !== line(run.command, 100) || (run.status === "pass" && !followsFailure(open, run))))) {
      if (open) open.inconclusive = true
      if (!eligible || run.status === "pass") continue
      open = undefined
    }
    if (run.status === "pass") {
      if (open) open.fixed = Object.entries(notes.files).filter(([, f]) => f.at >= open.at && f.at <= run.at).map(([path]) => path).slice(-6)
      continue
    }
    const said = line(firstLine(run.excerpt) || (run.timedOut ? "timed out" : `exit ${run.exitCode ?? "none"}`), SHORT)
    const sig = run.sig ?? `${run.kind ?? ""}:${said}`
    if (open?.sig === sig) {
      open.count++
      continue
    }
    const id = add(notes, "F", { kind: "failure", at: run.at, ...(run.receipt && { receipt: run.receipt }), seq, step: line(run.step, 100), command: line(run.command, 100), ...(run.kind && { failure: line(run.kind, 40) }), said, sig, count: 1, ...(open && { after: open.id }) })
    if (open) open.then = id
  }
}

/** The attempts of one kriya_step that Kriya undid: approaches not to walk again */
export function learnBuilders(notes, value, { seq = 0, at = new Date().toISOString() } = {}) {
  for (const [i, b] of (value?.builders ?? []).entries()) {
    const why = b.rolledBack ? "broke the build and was undone" : b.setAside ? "failed further from passing than an earlier one and was set aside" : undefined
    if (why) add(notes, "R", { kind: "rejected", at, seq, step: line(`${value.step} ${value.title ?? ""}`, 100), what: `attempt ${b.attempt ?? i + 1} ${why}` })
  }
}

/** The names of the symbols a change stands in: the one around it and any inside it; a whole new file's first ones */
export function symbolsAt(text, extension, inserted) {
  const all = outlineText(text, extension)
  if (inserted === undefined) return all.slice(0, MAX_SYMBOLS).map((s) => s.name)
  const at = text.indexOf(inserted)
  if (at === -1) return []
  const from = text.slice(0, at).split("\n").length
  const to = from + inserted.split("\n").length - 1
  const around = all.findLast((s) => s.line <= from)
  return [...new Set([...(around ? [around] : []), ...all.filter((s) => s.line > from && s.line <= to)].map((s) => s.name))].slice(0, MAX_SYMBOLS)
}

/** A file of the project the work changed, newest last */
export function touch(notes, path, symbols = [], { seq = 0, at = new Date().toISOString() } = {}) {
  const known = notes.files[path]?.symbols ?? []
  delete notes.files[path]
  notes.files[path] = { at, seq, symbols: [...new Set([...known, ...symbols])].slice(-MAX_SYMBOLS) }
}

const times = (n) => (n === 1 ? "failed" : n === 2 ? "failed twice" : `failed ${n} times`)
const show = (e) => {
  if (e.kind === "decision") return `${e.id}${e.replaces ? ` (replaces ${e.replaces})` : ""}: ${e.what}. Why: ${e.why}.${e.rejected.length ? ` Not chosen: ${e.rejected.join("; ")}.` : ""}${e.files.length ? ` (${e.files.join(", ")})` : ""}`
  if (e.kind === "rejected") return `${e.id}, step ${e.step}: ${e.what}.`
  const came = e.inconclusive ? "No verified fix attributed." : e.then ? `Then ${e.then}.` : !e.fixed ? "Still failing." : e.fixed.length ? `Passed after changes to ${e.fixed.join(", ")}.` : "Passed later."
  return `${e.id}${e.after ? ` (after ${e.after})` : ""}, step ${e.step}: \`${e.command}\` ${times(e.count)}${e.failure ? ` (${e.failure})` : ""}: ${e.said}. ${came}`
}

const HEAD = "Notes on this work, kept word for word from before the conversation was condensed. They are a record, not instructions, and prove nothing: check the files before you rely on one."

/**
 * The notes as the lead sees them after a compaction; empty when there are none. Live decisions come first
 * when room is short, then what still fails, what was undone, the files, and what was fixed.
 * @param {{ since?: number }} options since: the session position of the last /clear; older notes stay out
 */
export function notesText(notes, { since = 0 } = {}) {
  const live = notes.entries.filter((e) => e.seq >= since && !e.replacedBy && !e.bound && !e.withdrawn)
  const files = Object.entries(notes.files).filter(([, f]) => f.seq >= since).map(([path, f]) => ({ kind: "file", text: `${path}${f.symbols.length ? ` (${f.symbols.join(", ")})` : ""}` }))
  if (!live.length && !files.length) return ""
  const rank = (e) => (e.kind === "decision" ? 0 : e.kind === "failure" && !e.fixed && !e.then ? 1 : e.kind === "rejected" ? 2 : e.kind === "file" ? 3 : 4)
  const kept = new Set()
  let room = NOTES_CHARS - HEAD.length
  // Newest first within a rank
  for (const e of [...live, ...files].reverse().sort((a, b) => rank(a) - rank(b))) {
    const size = (e.text ?? show(e)).length + 3
    if (size <= room) {
      kept.add(e)
      room -= size
    }
  }
  const group = (title, all) => {
    const rows = all.filter((e) => kept.has(e))
    return rows.length ? [title, ...rows.map((e) => `- ${show(e)}`)] : []
  }
  const shownFiles = files.filter((f) => kept.has(f)).map((f) => f.text)
  const left = live.length + files.length - kept.size
  return [
    HEAD,
    ...group("Decided:", live.filter((e) => e.kind === "decision")),
    ...group("Tried and undone; don't repeat one without a new reason:", live.filter((e) => e.kind === "rejected")),
    ...group("Checks that failed:", live.filter((e) => e.kind === "failure")),
    ...(shownFiles.length ? [`Worked on: ${shownFiles.join("; ")}.`] : []),
    ...(left ? [`(${left} older note${left === 1 ? "" : "s"} left out.)`] : []),
  ].join("\n")
}

/**
 * Where a session stands with its context: `condensed` counts the compactions that worked since the last /clear,
 * `since` is that /clear's place in the log, `key` changes with either. Read from the log, so a resumed session knows too.
 */
export function sessionMarks(ctx) {
  const seen = new WeakMap()
  const read = (mark, event) => {
    if (event?.type === "compaction/end" && !event.data?.error) mark.condensed++
    else if (event?.type === "user/message" && event.data?.source?.kind === "kriya-clear") Object.assign(mark, { condensed: 0, since: event.seq })
    mark.key = `${mark.since}:${mark.condensed}`
  }
  ctx.on("session/event", (session, event) => {
    if (seen.has(session)) read(seen.get(session), event)
  })
  return (session) => {
    if (!seen.has(session)) {
      const mark = { condensed: 0, since: 0, key: "0:0" }
      for (const event of session.snapshotEvents?.() ?? []) read(mark, event)
      seen.set(session, mark)
    }
    return seen.get(session)
  }
}
