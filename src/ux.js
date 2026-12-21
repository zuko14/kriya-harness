import { spawnSync } from "node:child_process"
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

import { featureMatrix } from "./features.js"
import { MODE_CATALOG, checkFindings, missingSections, parseFindings, PLAN_SECTIONS } from "./mode-catalog.js"
import { HARNESS3_SWITCHES, SAVED_SWITCHES, SET_BY_PERSON, SWITCHES, saveSwitch, savedSwitches } from "./modes.js"
import { kriyaHome } from "./paths.js"
import { readRecord, runsDir } from "./runrecord.js"

// The Harness 3.0 interface consolidation (HX16; Kriya-Tavi docs/kriya-harness/upgrade_3.0/UX_SPEC.md
// §7–§11), the logic apart from the pages: Design plans as versions with the person's comments and
// "Approve and build", Review findings with what was dropped, diff comments, the Rewind timeline, and
// the Kriya features page. Code decides everything here; the person's comments are input, never evidence.

export class UxError extends Error {}

const SESSION = /^[A-Za-z0-9._:-]{1,200}$/
export const plansDir = (home = kriyaHome()) => join(home, "plans")
const sessionFile = (session, suffix, home) => {
  if (!SESSION.test(String(session ?? ""))) throw new UxError("Which session?")
  return join(plansDir(home), `${String(session).replace(/:/g, "_")}${suffix}`)
}

export const LIMITS = Object.freeze({ plan: 40_000, message: 8_000, comment: 1_000, diffComments: 50, versions: 50 })

/* ───────────────────────── Plans (UX_SPEC §7) ───────────────────────── */

const HEADING = /^(?:#{1,6}\s+|\*\*|__|\d+[.)]\s+)/
const sectionOf = (line) => {
  if (!HEADING.test(line.trim())) return undefined
  const name = line.trim().replace(/^(#{1,6}\s+|\d+[.)]\s+)/, "").replace(/[*_:]/g, "").trim().toLowerCase()
  return PLAN_SECTIONS.find((s) => name.startsWith(s.toLowerCase()))
}
const STEP = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/

/** A Design answer as sections (PLAN_SECTIONS order) and their list items as steps; ids stable for one text */
export function parsePlan(text) {
  const sections = []
  let current
  for (const line of String(text ?? "").split("\n")) {
    const name = sectionOf(line)
    if (name) {
      current = { id: `s${PLAN_SECTIONS.indexOf(name)}`, title: name, body: [], steps: [] }
      sections.push(current)
      continue
    }
    if (!current) continue
    const step = line.match(STEP)
    if (step) current.steps.push({ id: `${current.id}.${current.steps.length + 1}`, text: step[1].trim() })
    else if (line.trim()) current.body.push(line.trim())
  }
  return sections.map((s) => ({ ...s, body: s.body.join("\n") }))
}

/** Whether a final answer is a whole plan (every section present) */
export const isPlan = (text) => String(text ?? "").trim().length > 0 && missingSections(text).length === 0

/** This session's plan versions, oldest first: { v, t, text } */
export function planVersions(session, home = kriyaHome()) {
  let text
  try {
    text = readFileSync(sessionFile(session, ".plan.jsonl", home), "utf8")
  } catch {
    return []
  }
  const out = []
  for (const line of text.split("\n")) {
    try {
      const v = JSON.parse(line)
      if (typeof v?.text === "string") out.push({ v: out.length + 1, t: v.t, text: v.text })
    } catch {
      // a torn last line
    }
  }
  return out
}

/** Records a Design answer as the next version when it is a whole plan that differs from the last; @returns the version or undefined */
export function recordPlan(session, text, { home = kriyaHome(), now = Date.now() } = {}) {
  if (!isPlan(text)) return undefined
  const body = String(text).slice(0, LIMITS.plan)
  const versions = planVersions(session, home)
  if (versions.at(-1)?.text === body || versions.length >= LIMITS.versions) return undefined
  mkdirSync(plansDir(home), { recursive: true, mode: 0o700 })
  appendFileSync(sessionFile(session, ".plan.jsonl", home), `${JSON.stringify({ t: now, text: body })}\n`, { mode: 0o600 })
  return versions.length + 1
}

/**
 * The person's comments on version `v` as one message (UX_SPEC §7).
 * @param {{ v: number, text: string }} version
 * @param {{ id: string, text: string }[]} comments ids from parsePlan ("s2", "s2.3") or "all"
 */
export function planCommentsMessage(version, comments) {
  const sections = parsePlan(version.text)
  const quote = (id) => {
    if (id === "all") return "The whole plan"
    const section = sections.find((s) => s.id === id.split(".")[0])
    if (!section) return undefined
    if (!id.includes(".")) return section.title
    const step = section.steps.find((s) => s.id === id)
    return step && `${section.title}: "${step.text.slice(0, 160)}"`
  }
  const lines = []
  for (const c of Array.isArray(comments) ? comments : []) {
    const said = String(c?.text ?? "").trim().slice(0, LIMITS.comment)
    const where = quote(String(c?.id ?? ""))
    if (said && where) lines.push(`- ${where}: ${said}`)
  }
  if (!lines.length) throw new UxError("Write a comment on a section or step first.")
  const message = [`Comments on the plan (v${version.v}):`, ...lines, "", "Revise the plan with these comments and answer with the whole plan again."].join("\n")
  if (message.length > LIMITS.message) throw new UxError("Those comments are too long to send as one message; shorten some.")
  return message
}

// Modes a plan may name for its build: the ones that change files (not Design, Review, Security, Learn, Investigate)
const BUILD_MODES = new Set(["quick", "boost", "marathon", "swarm", "lean", "frontend", "test", "refactor", "migrate"])

/** "Approve and build": the mode (one the plan names, else Marathon for ≥ 4 Changes steps, else Quick) and the message */
export function approvePlan(version) {
  const sections = parsePlan(version.text)
  const named = String(version.text).match(/^\s*[*_]{0,2}(?:build )?mode[*_]{0,2}\s*:\s*[*_`]{0,2}\s*([a-z]+)/im)?.[1]?.toLowerCase()
  const steps = sections.find((s) => s.title === "Changes")?.steps.length ?? 0
  const mode = named && BUILD_MODES.has(named) ? named : steps >= 4 ? "marathon" : "quick"
  return { mode, steps, message: `Build the approved plan (v${version.v}).` }
}

/* ───────────────────────── Findings (UX_SPEC §8) ───────────────────────── */

const SEVERITY = ["critical", "high", "medium", "low"]

const inside = (root, file) => {
  const path = isAbsolute(file) ? file : join(root, file)
  const rel = relative(root, path)
  // `..foo` is a file in root; only `..` itself or `../…` leaves it
  return rel && !/^\.\.(?:[\\/]|$)/.test(rel) && !isAbsolute(rel) ? rel : undefined
}

/** The diff hunk around `line` against HEAD, else ±3 lines of the file; only inside `root` */
export function findingContext(root, file, line) {
  const rel = inside(root, file)
  if (!rel) return undefined
  const diff = spawnSync("git", ["diff", "--no-color", "-U3", "HEAD", "--", rel], { cwd: root, encoding: "utf8", timeout: 5000 })
  if (diff.status === 0 && diff.stdout) {
    const hunks = diff.stdout.split(/\n(?=@@ )/).slice(1)
    for (const hunk of hunks) {
      const m = hunk.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/)
      if (m && line >= Number(m[1]) && line < Number(m[1]) + Number(m[2] ?? 1)) return { kind: "hunk", text: hunk.slice(0, 2000) }
    }
  }
  try {
    const lines = readFileSync(join(root, rel), "utf8").split(/\r?\n/)
    const from = Math.max(1, line - 3)
    return { kind: "lines", from, text: lines.slice(from - 1, line + 3).join("\n").slice(0, 2000) }
  } catch {
    return undefined
  }
}

/** A Review or Security answer's findings by code: the valid ones, ranked, with context; how many were dropped */
export function findingsOf(root, text) {
  const all = parseFindings(text)
  const { valid, invalid } = checkFindings(root, all)
  const lines = String(text ?? "").split("\n")
  const said = (f) => lines.find((l) => l.includes(`${f.file}:${f.line}`))?.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim().slice(0, 600) ?? ""
  const ranked = [...valid].sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity))
  return { total: all.length, dropped: invalid.length, findings: ranked.map((f) => ({ ...f, text: said(f), context: findingContext(root, f.file, f.line) })) }
}

export function recordFindings(session, mode, root, text, { home = kriyaHome(), now = Date.now() } = {}) {
  const result = findingsOf(root, text)
  if (!result.total) return undefined
  mkdirSync(plansDir(home), { recursive: true, mode: 0o700 })
  writeFileSync(sessionFile(session, ".findings.json", home), `${JSON.stringify({ t: now, mode, ...result })}\n`, { mode: 0o600 })
  return result
}

export function readFindings(session, home = kriyaHome()) {
  try {
    return JSON.parse(readFileSync(sessionFile(session, ".findings.json", home), "utf8"))
  } catch {
    return null
  }
}

/** "Address": the message for a new session fixing one severity group */
export function addressMessage(group, findings) {
  const list = Array.isArray(findings) ? findings.filter((f) => f?.severity === group) : []
  if (!list.length) throw new UxError("There are no findings in that group.")
  return [`Fix these ${group} findings from a review, one by one, and prove each fix with the project's checks:`, ...list.slice(0, 30).map((f) => `- ${f.file}:${f.line}: ${f.text}`)].join("\n").slice(0, LIMITS.message)
}

/* ───────────────────────── Diff comments (UX_SPEC §8) ───────────────────────── */

/** The person's comments on diff lines as one message: { path, line, code, text } */
export function diffCommentsMessage(comments) {
  const list = (Array.isArray(comments) ? comments : []).filter((c) => String(c?.text ?? "").trim())
  if (!list.length) throw new UxError("Comment on a line first.")
  if (list.length > LIMITS.diffComments) throw new UxError(`At most ${LIMITS.diffComments} comments in one message.`)
  const lines = list.map((c) => `- ${String(c.path).slice(0, 300)}${c.line ? `:${c.line}` : ""}${c.code ? ` (\`${String(c.code).trim().slice(0, 160)}\`)` : ""}: ${String(c.text).trim().slice(0, LIMITS.comment)}`)
  const message = ["Comments on the changes:", ...lines].join("\n")
  if (message.length > LIMITS.message) throw new UxError("Those comments are too long to send as one message; shorten some.")
  return message
}

/** The new-file line number of each line of a unified diff (undefined for removed lines and headers) */
export function diffLineNumbers(diff) {
  const out = []
  let next
  for (const line of String(diff ?? "").split("\n")) {
    const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/)
    if (m) {
      next = Number(m[1])
      out.push(undefined)
    } else if (next === undefined || line === "" || line.startsWith("-") || line.startsWith("\\")) out.push(undefined)
    else out.push(next++)
  }
  return out
}

/* ───────────────────────── Rewind (UX_SPEC §9) ───────────────────────── */

/**
 * Checkpoints and turns on one time line, newest first.
 * @param {{ ref: string, at: string, label: string }[]} checkpoints this session's
 * @param {{ n: number, seq: number, time: number, text: string }[]} turns the person's messages
 */
export function rewindTimeline(checkpoints, turns) {
  const items = [...checkpoints.map((c) => ({ kind: "checkpoint", at: Date.parse(c.at), ref: c.ref, label: c.label })), ...turns.map((t) => ({ kind: "turn", at: t.time, n: t.n, seq: t.seq, text: String(t.text).slice(0, 200) }))]
  return items.sort((a, b) => b.at - a.at)
}

/**
 * The person's turns from a session's events (DSH's `turn/start` then its `user/message`), as the browser
 * reads them from DSH's own history: { type, seq, time, turn?, text? } each. At most 500 turns.
 */
export function turnsFromEvents(events) {
  const turns = []
  for (const e of Array.isArray(events) ? events.slice(0, 5000) : []) {
    if (!Number.isSafeInteger(e?.seq) || !Number.isFinite(e?.time)) continue
    if (e.type === "turn/start") turns.push({ n: Number.isSafeInteger(e.turn) ? e.turn : turns.length + 1, seq: e.seq, time: e.time, text: "" })
    else if (e.type === "user/message" && turns.length && !turns.at(-1).text) turns.at(-1).text = String(e.text ?? "").slice(0, 200)
  }
  return turns.slice(-500)
}

/** Where "Conversation only" forks to keep turns 1…n: the last event before turn n+1's message, else the latest completed turn */
export function forkPoint(turns, n) {
  const next = turns.find((t) => t.n === n + 1)
  return next ? next.seq - 1 : undefined
}

/** The checkpoint that holds the files as they were when turn n+1 began: the newest one at or before it */
export function checkpointBefore(checkpoints, turns, n) {
  const next = turns.find((t) => t.n === n + 1)
  const cut = next ? next.time : Infinity
  return [...checkpoints].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).find((c) => Date.parse(c.at) <= cut)
}

/* ───────────────────────── Kriya features (UX_SPEC §11) ───────────────────────── */

const WEEK_MS = 7 * 24 * 3600_000

/** engine events per switch in the last 7 days, from every project's run records */
export function activations(home = kriyaHome(), now = Date.now()) {
  const counts = {}
  let projects = []
  try {
    projects = readdirSync(runsDir(home))
  } catch {
    return counts
  }
  for (const project of projects) {
    let files = []
    try {
      files = readdirSync(join(runsDir(home), project)).filter((f) => f.endsWith(".jsonl"))
    } catch {
      continue
    }
    for (const f of files) {
      const file = join(runsDir(home), project, f)
      try {
        if (now - statSync(file).mtimeMs > WEEK_MS) continue
      } catch {
        continue
      }
      for (const e of readRecord(file)) if (e.kind === "engine" && typeof e.engine === "string" && now - e.t <= WEEK_MS) counts[e.engine] = (counts[e.engine] ?? 0) + 1
    }
  }
  return counts
}

/** The page: every 3.0 switch, its state and reason, who set it, whether the person may save it, this week's activations */
export function featuresPage({ env = process.env, home = kriyaHome(), now = Date.now() } = {}) {
  const person = new Set((env[SET_BY_PERSON] ?? "").split(",").filter(Boolean))
  const offer = new Set(String(env.KRIYA_V3_OFFER ?? "").split(",").filter(Boolean))
  const saved = savedSwitches(join(home, "switches.json"))
  const counts = activations(home, now)
  const label = Object.fromEntries(SWITCHES.map(([flag, variable]) => [flag, variable]))
  return {
    standalone: env.KRIYA_STANDALONE === "on",
    switches: featureMatrix({ env, home }).map((row) => ({
      ...row,
      setBy: flagSetBy(row.switch, { person, offer, saved }),
      saveable: SAVED_SWITCHES.includes(row.switch),
      saved: typeof saved[row.switch] === "boolean" ? saved[row.switch] : null,
      activations: counts[row.switch] ?? 0,
      variable: label[row.switch],
    })),
  }
}

const flagSetBy = (flag, { person, offer, saved }) => (typeof saved[flag] === "boolean" ? "you (saved here)" : person.has(flag) ? "you" : offer.has(flag) ? "Kriya's offer" : "default")

/** The person's choice from the page, for the next start; only the switches they may save (HXD-20) */
export function saveFeature(flag, on, home = kriyaHome()) {
  if (!HARNESS3_SWITCHES.includes(flag) || !SAVED_SWITCHES.includes(flag)) throw new UxError(`${flag} isn't one you can turn on here: start Kriya with --${flag} instead.`)
  if (typeof on !== "boolean") throw new UxError("On or off?")
  return saveSwitch(flag, on, join(home, "switches.json"))
}

/** The modes the Plan tab may build in (labels from the catalogue and the six) */
export const buildModes = () => [...BUILD_MODES].map((id) => ({ id, label: MODE_CATALOG[id]?.label ?? id[0].toUpperCase() + id.slice(1) }))
