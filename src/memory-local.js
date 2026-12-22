import { randomUUID } from "node:crypto"
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"
import { projectKey } from "./runrecord.js"
import { projectRoot } from "./skill-switches.js"

// Local memory in Standalone (Harness 3.0 HX13, HXD-11; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// LEARNING_AND_MEMORY.md §1, fixes HXF-06). The same two tools as signed in, on this computer:
// ~/.kriya/memory/<projectKey>.jsonl and personal.jsonl, append-only events folded on read, mode 600,
// out of the project so file tools can't reach them (keyguard refuses the folder too). A save is
// always unconfirmed; only the person confirms (`kriya memory confirm`, the Memory page): no tool path
// sets `confirmed` (track-A rule 8). Sensitive values are refused with a reason. A save in a session
// that has seen web, MCP, browser or recall content is `untrusted` and is never bulk-confirmed.

export const CONTENT_CHARS = 1000
export const PROMPT_CHARS = 2000
export const MAX_ENTRIES = 2000
export const SEARCH_LIMIT = 20

export class MemoryError extends Error {}

export const memoryDir = (home = kriyaHome()) => join(home, "memory")
export const memoryFile = (cwd, home = kriyaHome()) => join(memoryDir(home), `${projectKey(projectRoot(cwd))}.jsonl`)
export const personalFile = (home = kriyaHome()) => join(memoryDir(home), "personal.jsonl")

// Refusal rules (LEARNING_AND_MEMORY §1)
const luhn = (digits) => {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2
    sum += d
  }
  return sum % 10 === 0
}
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]] // prettier-ignore
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]] // prettier-ignore
export const verhoeff = (digits) => [...digits].reverse().reduce((c, d, i) => VD[c][VP[i % 8][Number(d)]], 0) === 0
export { luhn }

/** Why `text` can't be kept in memory, or undefined */
export function refusal(text) {
  const t = String(text)
  if (/\b[A-Z]{4}0[A-Z0-9]{6}\b/.test(t) && /(?<!\d)\d{9,18}(?!\d)/.test(t)) return "it looks like bank details (IFSC with an account number)"
  for (const m of t.matchAll(/(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g)) {
    const digits = m[0].replace(/\D/g, "")
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "it looks like a card number"
  }
  for (const m of t.matchAll(/(?<![\d])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![\d])/g)) if (verhoeff(m[0].replace(/\D/g, ""))) return "it looks like an Aadhaar number"
  if (/\b(?:otp|one[- ]time (?:password|code)|verification code|security code|login code|auth(?:entication)? code|pin)\b[^\d\n]{0,30}\b\d{4,8}\b/i.test(t) || /\b\d{4,8}\b[^\d\n]{0,20}\b(?:otp|verification code)\b/i.test(t)) return "it looks like a one-time code"
  if (/\b(?:password|passwd|passcode|pwd)\b\s*(?:is|:|=)\s*["']?\S{3,}/i.test(t)) return "it looks like a password"
  if (/(?:^|[^A-Za-z0-9])(?:sk-|sk_live_|rk_live_|ghp_|gho_|ghs_|github_pat_|AKIA|ASIA|xox[abpr]-|AIza|glpat-|hf_)[A-Za-z0-9_\-]{10,}/.test(t)) return "it looks like an API key or token"
  return undefined
}

// Sessions that have seen untrusted content (web, MCP, browser, recall, PR comments, REA targets): kept in
// this process and as an empty marker file per session, so a resumed session stays untrusted after a restart
const untrusted = new Set()
export const UNTRUSTED_TOOL = /^(?:web_fetch|web_search|web_browse_|browser_|mcp__|mcp_resources|mcp_read_resource|rea_call|rea_tools|session_|pr_comments|pr_view|issue_read|ci_logs|tool_search)/
const SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/
export const MAX_MARKERS = 2000
export const untrustedDir = (home = kriyaHome()) => join(memoryDir(home), "untrusted")
/** Marks `session` untrusted: later saves in it are never bulk-confirmed (also after a restart) */
export function markSessionUntrusted(session, home = kriyaHome()) {
  if (!session) return
  const id = String(session)
  untrusted.delete(id)
  untrusted.add(id)
  // shortcut: past 4,000 sessions in one process the oldest leaves memory (its marker file, kept for the newest 2,000, still holds); upgrade to a disk-only check if a process ever runs that many
  if (untrusted.size > MAX_MARKERS * 2) untrusted.delete(untrusted.values().next().value)
  if (!SESSION_ID.test(id)) return
  const dir = untrustedDir(home)
  const file = join(dir, id)
  try {
    if (existsSync(file)) return
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(file, "", { mode: 0o600 })
    // Bounded: the oldest markers go first (an old session resumed after that is untrusted again on its first outside read)
    const names = readdirSync(dir)
    if (names.length > MAX_MARKERS)
      names
        .map((n) => ({ n, at: statSync(join(dir, n)).mtimeMs }))
        .sort((a, b) => a.at - b.at)
        .slice(0, names.length - MAX_MARKERS)
        .forEach(({ n }) => rmSync(join(dir, n), { force: true }))
  } catch {
    // The in-process mark still holds
  }
}
/** A tool result arrived in `session`: content from outside makes later saves untrusted */
export function noteToolResult(session, tool, home = kriyaHome()) {
  if (session && UNTRUSTED_TOOL.test(String(tool ?? ""))) markSessionUntrusted(session, home)
}
export const sessionUntrusted = (session, home = kriyaHome()) => untrusted.has(String(session)) || (SESSION_ID.test(String(session)) && existsSync(join(untrustedDir(home), String(session))))

function readEvents(file) {
  let text = ""
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return []
  }
  const out = []
  for (const line of text.split("\n")) {
    if (!line) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // A torn line from a crash: left out
    }
  }
  return out
}

/** The live entries of one file, oldest first */
export function fold(events) {
  const map = new Map()
  for (const e of events) {
    if (e.op === "save" && typeof e.id === "string" && typeof e.content === "string") map.set(e.id, { id: e.id, content: e.content, scope: e.scope, session: e.session ?? null, untrusted: e.untrusted === true, confirmed: false, at: e.at })
    else if (e.op === "confirm" && map.has(e.id)) map.get(e.id).confirmed = true
    else if (e.op === "forget") map.delete(e.id)
  }
  return [...map.values()]
}

function append(file, event) {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 })
  appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {}
}

const fileOf = (scope, cwd, home) => (scope === "personal" ? personalFile(home) : memoryFile(cwd, home))

/** A note's text as it is kept, or a MemoryError that says why it can't be */
function checked(content) {
  const text = String(content ?? "").replace(/\s+/g, " ").trim()
  if (!text) throw new MemoryError("A note can't be empty.")
  if (text.length > CONTENT_CHARS) throw new MemoryError(`A note is at most ${CONTENT_CHARS} characters; save one fact per note.`)
  const why = refusal(text)
  if (why) throw new MemoryError(`Not saved: ${why}. Memory never keeps cards, Aadhaar, one-time codes, passwords, bank details or keys.`)
  return text
}

/**
 * Saves one note, unconfirmed. Any `confirmed` the caller passes is ignored: confirmation is the person's.
 * @returns {{ id: string, confirmed: false, untrusted: boolean }}
 */
export function saveMemory({ cwd, content, session = null, scope = "project", home = kriyaHome(), untrusted: marked = false }) {
  const text = checked(content)
  if (scope !== "project" && scope !== "personal") throw new MemoryError("scope is project or personal.")
  const file = fileOf(scope, cwd, home)
  const live = fold(readEvents(file))
  // Full: the oldest unconfirmed note goes first
  if (live.length >= MAX_ENTRIES) {
    const old = live.find((e) => !e.confirmed) ?? live[0]
    append(file, { op: "forget", id: old.id, at: new Date().toISOString(), reason: "full" })
  }
  const id = randomUUID().slice(0, 12)
  const isUntrusted = marked || (session !== null && sessionUntrusted(session, home))
  append(file, { op: "save", id, content: text, scope, session, untrusted: isUntrusted, at: new Date().toISOString() })
  return { id, confirmed: false, untrusted: isUntrusted }
}

/** Project entries then personal ones, newest first, each with its number for the person */
export function listMemory(cwd, home = kriyaHome()) {
  const project = fold(readEvents(memoryFile(cwd, home))).map((e) => ({ ...e, scope: "project" }))
  const personal = fold(readEvents(personalFile(home))).map((e) => ({ ...e, scope: "personal" }))
  return [...project.reverse(), ...personal.reverse()].map((e, i) => ({ n: i + 1, ...e }))
}

const pick = (cwd, n, home) => {
  const entry = listMemory(cwd, home).find((e) => e.n === Number(n) || e.id === String(n))
  if (!entry) throw new MemoryError(`There's no note ${n}; kriya memory lists them.`)
  return entry
}

/** The person confirms one note (CLI or the Memory page; no tool calls this) */
export function confirmMemory(cwd, n, { home = kriyaHome(), untrusted: allowUntrusted = false } = {}) {
  const entry = pick(cwd, n, home)
  if (entry.untrusted && !allowUntrusted) throw new MemoryError(`Note ${n} was saved after content from the web, an MCP server, the browser or an earlier session; read it, then confirm it on its own (--untrusted).`)
  append(fileOf(entry.scope, cwd, home), { op: "confirm", id: entry.id, at: new Date().toISOString() })
  return entry
}

/**
 * The person's own edit of one note: the same rules as a save, the same place in the list, and its trust and
 * confirmation as they were. In the log it is a save with the note's id, which every version folds the same way.
 */
export function editMemory(cwd, n, content, home = kriyaHome()) {
  const entry = pick(cwd, n, home)
  const text = checked(content)
  const file = fileOf(entry.scope, cwd, home)
  const at = new Date().toISOString()
  append(file, { op: "save", id: entry.id, content: text, scope: entry.scope, session: entry.session, untrusted: entry.untrusted, at })
  if (entry.confirmed) append(file, { op: "confirm", id: entry.id, at })
  return { ...entry, content: text }
}

/** Confirms every trusted unconfirmed note, or only those of `ids` (what the page showed); untrusted ones are left for one-by-one review */
export function confirmAll(cwd, home = kriyaHome(), ids = null) {
  const done = []
  for (const e of listMemory(cwd, home)) if (!e.confirmed && !e.untrusted && (!ids || ids.includes(e.id))) (append(fileOf(e.scope, cwd, home), { op: "confirm", id: e.id, at: new Date().toISOString() }), done.push(e))
  return done
}

export function forgetMemory(cwd, n, home = kriyaHome()) {
  const entry = pick(cwd, n, home)
  append(fileOf(entry.scope, cwd, home), { op: "forget", id: entry.id, at: new Date().toISOString() })
  return entry
}

/** The confirmed notes a new session reads: project first, newest first, as many as fit 2,000 characters */
export function promptNotes(cwd, home = kriyaHome()) {
  const notes = []
  let size = 0
  for (const e of listMemory(cwd, home)) {
    const chars = e.content.length + 3 // "- " and the line break
    // One that doesn't fit is passed over; a shorter one after it still may
    if (!e.confirmed || size + chars > PROMPT_CHARS) continue
    notes.push(e)
    size += chars
  }
  return notes
}

/** The Memory section of the prompt */
export function memorySection(cwd, home = kriyaHome()) {
  const notes = promptNotes(cwd, home)
  return notes.length ? `## Memory\n\nNotes the person confirmed (${notes.length}):\n${notes.map((e) => `- ${e.content}`).join("\n")}` : ""
}

/** Confirmed notes and this session's own unconfirmed ones (marked), matching any word of the query */
export function searchMemory({ cwd, query, session = null, limit = 8, home = kriyaHome() }) {
  // Letters, their combining marks (Devanagari, Telugu and Tamil vowel signs) and digits of any script
  const words = String(query ?? "").toLowerCase().split(/[^\p{L}\p{M}\p{N}_]+/u).filter((w) => w.length > 1).slice(0, 20)
  const n = Math.min(SEARCH_LIMIT, Math.max(1, Math.trunc(Number(limit) || 8)))
  return listMemory(cwd, home)
    .filter((e) => e.confirmed || (session && e.session === String(session)))
    .map((e) => ({ e, score: words.filter((w) => e.content.toLowerCase().includes(w)).length }))
    .filter(({ score }) => score > 0 || !words.length)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map(({ e }) => ({ id: e.id, content: e.content, kind: e.scope === "personal" ? "personal" : "project", confirmed: e.confirmed, shared: false }))
}

/** For `kriya memory export`: every live note, as JSON */
export const exportMemory = (cwd, home = kriyaHome()) => ({ version: 1, notes: listMemory(cwd, home).map(({ n, session, ...e }) => e) })

/**
 * For `kriya memory import`: each note re-checked and saved unconfirmed (and untrusted: it came from a file).
 * @returns {{ saved: number, refused: { content: string, reason: string }[] }}
 */
export function importMemory(cwd, value, home = kriyaHome()) {
  const notes = Array.isArray(value?.notes) ? value.notes : []
  let saved = 0
  const refused = []
  for (const note of notes.slice(0, MAX_ENTRIES)) {
    try {
      saveMemory({ cwd, content: note?.content, scope: note?.scope === "personal" ? "personal" : "project", home, untrusted: true })
      saved++
    } catch (error) {
      refused.push({ content: String(note?.content ?? "").slice(0, 60), reason: error.message })
    }
  }
  return { saved, refused }
}
