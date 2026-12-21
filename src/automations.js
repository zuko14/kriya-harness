import { spawn as spawnProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome, PACKAGE_ROOT } from "./paths.js"
import { record, redact } from "./runrecord.js"
import { addWorktree, git, governorEnv, removeWorktrees, worktreeBase, worktreeDiff } from "./swarm.js"

// Automations (Harness 3.0 HX10; Kriya-Tavi docs/kriya-harness/upgrade_3.0/AGENTS_AND_PARALLELISM.md §7,
// HXD-09 approved by the owner 2026-12-19). A definition runs a prompt on a daily or weekly local-time
// schedule. Kriya's own timer, not dsh-schedule (a DSH schedule reminds the session that set it; an
// automation needs a fresh worktree from HEAD each run, HXF-04). Missed runs follow DSH's rule: after
// downtime only the latest missed occurrence runs, once. Each run is a `kriya run` child in Read only
// or Ask (Auto and Full access are refused, even if the file says so), in a worktree that is removed
// afterwards; it ends in a review queue entry the person applies to a new branch kriya/auto-<id> or
// discards. Nothing is pushed, merged or deployed. Approvals take the existing path and fail closed
// unanswered (DSH's approval service answers `unavailable` with no answerer).

export const MODES = Object.freeze(["read", "ask"])
export const DAYS = Object.freeze(["sun", "mon", "tue", "wed", "thu", "fri", "sat"])
export const FIELDS = Object.freeze(["id", "name", "project", "schedule", "mode", "prompt", "budget", "created"])
export const PROMPT_CHARS = 8000
export const MAX_AUTOMATIONS = 20
export const MAX_QUEUE = 50
export const REPORT_CHARS = 4000
export const PATCH_BYTES = 2 * 1024 * 1024
export const DEFAULT_BUDGET = 20
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const SCHEDULE = /^(?:daily|weekly (sun|mon|tue|wed|thu|fri|sat)) ([01]\d|2[0-3]):([0-5]\d)$/

export class AutomationError extends Error {}

export const automationsFile = (home = kriyaHome()) => join(home, "automations.json")
const stateFile = (home) => join(home, "automations", "state.json")
export const queueDir = (home = kriyaHome()) => join(home, "automations", "queue")

/** "daily HH:MM" or "weekly <day> HH:MM", local time; cron strings are refused (no parser dependency) */
export function parseSchedule(text) {
  const m = SCHEDULE.exec(String(text ?? "").trim().toLowerCase())
  if (!m) throw new AutomationError('A schedule is "daily HH:MM" or "weekly <sun…sat> HH:MM" (local time).')
  return { day: m[1] === undefined ? null : DAYS.indexOf(m[1]), hour: Number(m[2]), minute: Number(m[3]) }
}

/** The latest occurrence at or before `now` (a Date, local time) */
export function lastOccurrence(schedule, now = new Date()) {
  const { day, hour, minute } = parseSchedule(schedule)
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
  if (day === null) {
    if (at > now) at.setDate(at.getDate() - 1)
  } else {
    at.setDate(at.getDate() - ((at.getDay() - day + 7) % 7))
    if (at > now) at.setDate(at.getDate() - 7)
  }
  return at
}

/** The next occurrence after `now` */
export function nextOccurrence(schedule, now = new Date()) {
  const { day } = parseSchedule(schedule)
  const at = lastOccurrence(schedule, now)
  at.setDate(at.getDate() + (day === null ? 1 : 7))
  return at
}

/**
 * Whether a definition is due: its latest occurrence is after its last run (and after it was made).
 * Only that occurrence runs, once, however many were missed.
 * @returns {string | null} the occurrence's ISO time, or null
 */
export function dueOccurrence(def, lastRun, now = new Date()) {
  const at = lastOccurrence(def.schedule, now)
  const since = Math.max(Date.parse(lastRun ?? "") || 0, Date.parse(def.created ?? "") || 0)
  return at.getTime() > since ? at.toISOString() : null
}

/**
 * A definition as stored: every field checked, nothing partly applied. Auto and Full access are
 * refused here, at add and at every load, so a hand-edited file can't widen a run (HXT-SEC-05).
 */
export function checkAutomation(raw, { exists = existsSync } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AutomationError("An automation is an object.")
  const extra = Object.keys(raw).filter((k) => !FIELDS.includes(k))
  if (extra.length) throw new AutomationError(`An automation can't have ${extra.join(", ")}: it runs only in Read only or Ask.`)
  if (!MODES.includes(raw.mode)) throw new AutomationError(`Automations run only in Read only or Ask (mode "read" or "ask"), never "${String(raw.mode)}".`)
  parseSchedule(raw.schedule)
  if (typeof raw.project !== "string" || !raw.project.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(raw.project)) throw new AutomationError("project is the project's absolute path.")
  if (!exists(raw.project)) throw new AutomationError(`There's no folder ${raw.project}.`)
  const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : ""
  if (!prompt || prompt.length > PROMPT_CHARS) throw new AutomationError(`prompt is 1–${PROMPT_CHARS} characters.`)
  const budget = raw.budget === undefined ? DEFAULT_BUDGET : raw.budget
  if (!Number.isInteger(budget) || budget < 1 || budget > 120) throw new AutomationError("budget is whole minutes, 1–120.")
  const id = raw.id ?? randomUUID().slice(0, 8)
  if (!ID.test(id)) throw new AutomationError("id is lowercase letters, digits and dashes.")
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : prompt.split("\n")[0].slice(0, 60)
  return { id, name, project: raw.project, schedule: String(raw.schedule).trim().toLowerCase(), mode: raw.mode, prompt, budget, created: raw.created ?? new Date().toISOString() }
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

const writeJson = (file, value) => {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

/** Every stored definition that still passes the checks; refused ones listed with the reason, never run */
export function loadAutomations(home = kriyaHome()) {
  const list = readJson(automationsFile(home), { automations: [] })?.automations
  const automations = []
  const refused = []
  for (const raw of Array.isArray(list) ? list : []) {
    try {
      automations.push(checkAutomation(raw))
    } catch (error) {
      refused.push({ id: String(raw?.id ?? "?"), reason: error.message })
    }
  }
  return { automations, refused }
}

export function addAutomation(input, home = kriyaHome()) {
  const def = checkAutomation(input)
  const list = readJson(automationsFile(home), { automations: [] }).automations ?? []
  if (list.length >= MAX_AUTOMATIONS) throw new AutomationError(`At most ${MAX_AUTOMATIONS} automations.`)
  if (list.some((a) => a.id === def.id)) throw new AutomationError(`There's already an automation ${def.id}.`)
  writeJson(automationsFile(home), { automations: [...list, def] })
  return def
}

export function removeAutomation(id, home = kriyaHome()) {
  const list = readJson(automationsFile(home), { automations: [] }).automations ?? []
  if (!list.some((a) => a.id === id)) throw new AutomationError(`There's no automation ${id}.`)
  writeJson(automationsFile(home), { automations: list.filter((a) => a.id !== id) })
}

/** The child's command line: Read only or Ask, never Auto or Full access; Standalone stays Standalone */
export const automationArgs = (def, env = process.env) => {
  if (!MODES.includes(def.mode)) throw new AutomationError("Automations run only in Read only or Ask.")
  return [join(PACKAGE_ROOT, "bin", "kriya.js"), "run", ...(env.KRIYA_STANDALONE === "on" ? ["--standalone"] : []), "--mode", def.mode, "--", def.prompt]
}

/** One child run in `cwd`, stopped at the budget; never throws */
export function runAutomationChild({ def, cwd, env = process.env, signal, spawnImpl = spawnProcess }) {
  return new Promise((done) => {
    let output = ""
    const child = spawnImpl(process.execPath, automationArgs(def, env), {
      cwd,
      // An automation never starts automations or swarms; the governor paces it as background work (AGENTS §6.1)
      env: { ...env, KRIYA_AUTOMATION_CHILD: "1", KRIYA_SWARM_CHILD: "1", KRIYA_AUTOMATIONS: "off", ...governorEnv(env, "background") },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const keep = (chunk) => (output = (output + chunk).slice(-REPORT_CHARS * 4))
    child.stdout.on("data", keep)
    child.stderr.on("data", keep)
    let budget = false
    const timer = setTimeout(() => ((budget = true), child.kill("SIGTERM")), def.budget * 60_000)
    timer.unref?.()
    const stop = () => child.kill("SIGTERM")
    signal?.addEventListener("abort", stop, { once: true })
    child.on("error", (error) => {
      clearTimeout(timer)
      done({ code: 1, output: String(error.message) })
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop)
      done({ code: code ?? 1, output, ...(budget && { budget: true }) })
    })
  })
}

const entryFile = (home, id) => join(queueDir(home), `${id}.json`)
const patchFile = (home, id) => join(queueDir(home), `${id}.patch`)
const ENTRY = /^[a-z0-9-]{1,48}$/

/** The review queue, newest first; a patch is read only by `showEntry` */
export function listQueue(home = kriyaHome()) {
  let names = []
  try {
    names = readdirSync(queueDir(home)).filter((n) => n.endsWith(".json"))
  } catch {}
  return names
    .map((n) => readJson(join(queueDir(home), n), null))
    .filter(Boolean)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
}

export function showEntry(id, home = kriyaHome()) {
  if (!ENTRY.test(String(id))) throw new AutomationError("That isn't a queue entry id.")
  const entry = readJson(entryFile(home, id), null)
  if (!entry) throw new AutomationError(`There's no queue entry ${id}; kriya automations queue lists them.`)
  const patch = existsSync(patchFile(home, id)) ? readFileSync(patchFile(home, id), "utf8") : ""
  return { ...entry, patch }
}

/**
 * Runs one automation now: a detached worktree from HEAD, the child, its diff, a queue entry.
 * @returns {Promise<object>} the queue entry
 */
export async function runAutomation(def, { home = kriyaHome(), env = process.env, run = runAutomationChild, occurrence = new Date().toISOString(), now = Date.now, signal } = {}) {
  checkAutomation(def)
  const { head } = await worktreeBase(def.project, "An automation")
  const id = `${def.id}-${randomUUID().slice(0, 8)}`
  const dir = join(home, "automations", "work", id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tree = join(dir, "tree")
  const started = now()
  try {
    // From HEAD: the person's uncommitted changes stay theirs and out of the run
    await addWorktree(def.project, tree, head)
    const child = await run({ def, cwd: tree, env, signal })
    const { changed, patch } = await worktreeDiff(tree, head, () => true)
    const big = Buffer.byteLength(patch) > PATCH_BYTES
    const verdict = child.budget ? "stopped: budget" : child.code === 0 ? "finished" : "failed"
    const entry = {
      id,
      automation: def.id,
      name: def.name,
      project: def.project,
      mode: def.mode,
      occurrence,
      at: new Date(now()).toISOString(),
      minutes: Math.round(((now() - started) / 60_000) * 10) / 10,
      verdict,
      exit: child.code,
      report: redact(String(child.output ?? "").slice(-REPORT_CHARS)),
      files: changed.slice(0, 200),
      ...(big && { note: `The change is over ${PATCH_BYTES / 1024 / 1024} MB, so it wasn't kept; rerun it by hand.` }),
      status: changed.length && !big ? "review" : "nothing to apply",
      base: head,
    }
    mkdirSync(queueDir(home), { recursive: true, mode: 0o700 })
    if (changed.length && !big) writeFileSync(patchFile(home, id), patch, { mode: 0o600 })
    writeJson(entryFile(home, id), entry)
    trimQueue(home)
    return entry
  } finally {
    await removeWorktrees(def.project, [tree], dir)
  }
}

function trimQueue(home) {
  for (const old of listQueue(home).slice(MAX_QUEUE)) {
    rmSync(entryFile(home, old.id), { force: true })
    rmSync(patchFile(home, old.id), { force: true })
  }
}

/**
 * The person's Apply: the patch on a new branch kriya/auto-<id> made from the run's base, in a
 * worktree of its own, committed there; the person's current branch and files are untouched.
 * Never pushed, never merged.
 */
export async function applyEntry(id, { home = kriyaHome() } = {}) {
  const entry = showEntry(id, home)
  if (entry.status !== "review") throw new AutomationError(`Entry ${id} is ${entry.status}; nothing to apply.`)
  const branch = `kriya/auto-${id}`
  const tree = join(home, "automations", "work", `apply-${id}`)
  try {
    await git(entry.project, ["worktree", "add", "-b", branch, tree, entry.base])
    await git(tree, ["apply", "--check", "--binary", patchFile(home, id)])
    await git(tree, ["apply", "--binary", patchFile(home, id)])
    await git(tree, ["add", "-A"])
    const named = (await git(tree, ["config", "user.email"]).catch(() => "")).trim()
    const who = named ? [] : ["-c", "user.name=Kriya automation", "-c", "user.email=automation@kriya.invalid"]
    await git(tree, [...who, "commit", "-q", "--no-verify", "-m", `Kriya automation: ${entry.name} (${entry.occurrence})`])
  } catch (error) {
    // The worktree first: git refuses to delete a branch a worktree still has checked out
    await removeWorktrees(entry.project, [tree])
    await git(entry.project, ["branch", "-D", branch]).catch(() => undefined)
    throw new AutomationError(`Couldn't apply ${id}: ${error.message}`)
  } finally {
    await removeWorktrees(entry.project, [tree])
  }
  writeJson(entryFile(home, id), { ...readJson(entryFile(home, id), {}), status: "applied", branch })
  rmSync(patchFile(home, id), { force: true })
  return branch
}

/** The person's Discard: the patch is deleted; the entry stays as a record */
export function discardEntry(id, home = kriyaHome()) {
  const entry = showEntry(id, home)
  if (entry.status !== "review") throw new AutomationError(`Entry ${id} is ${entry.status}; nothing to discard.`)
  rmSync(patchFile(home, id), { force: true })
  writeJson(entryFile(home, id), { ...readJson(entryFile(home, id), {}), status: "discarded" })
}

/** Why automations can't run here, or null: signed in they need the owner's offer (harness.v3Automations) */
export function automationsBlocked(env = process.env) {
  if (env.KRIYA_AUTOMATIONS !== "on") return "off"
  if (env.KRIYA_AUTOMATION_CHILD === "1") return "inside an automation"
  if (env.KRIYA_STANDALONE !== "on" && !String(env.KRIYA_V3_OFFER ?? "").split(",").includes("automations")) return "no owner offer (harness.v3Automations)"
  return null
}

/**
 * One timer tick: every due definition runs, one at a time; each occurrence once. Engine and skip
 * events go to the run record of the project (session `automation-<id>`).
 * @returns {Promise<object[]>} the queue entries made
 */
export async function tick({ home = kriyaHome(), env = process.env, now = () => new Date(), run = runAutomationChild, onEntry = () => {} } = {}) {
  const made = []
  const blocked = automationsBlocked(env)
  const { automations } = loadAutomations(home)
  const state = readJson(stateFile(home), { lastRun: {} })
  for (const def of automations) {
    const occurrence = dueOccurrence(def, state.lastRun?.[def.id], now())
    if (!occurrence) continue
    const session = `automation-${def.id}`
    if (blocked) {
      // Once per occurrence, not every minute
      if (state.skipped?.[def.id] !== occurrence) {
        record(def.project, session, "skip", { engine: "automations", reason: blocked }, { home })
        state.skipped = { ...state.skipped, [def.id]: occurrence }
        writeJson(stateFile(home), state)
      }
      continue
    }
    // Marked before the run, so a crash mid-run never repeats the occurrence
    state.lastRun = { ...state.lastRun, [def.id]: occurrence }
    writeJson(stateFile(home), state)
    try {
      record(def.project, session, "engine", { engine: "automations", mode: def.mode, occurrence }, { home })
      const entry = await runAutomation(def, { home, env, run, occurrence })
      made.push(entry)
      onEntry(entry)
    } catch (error) {
      record(def.project, session, "skip", { engine: "automations", reason: /git/.test(error.message) ? `needs git: ${error.message}` : error.message }, { home })
    }
  }
  return made
}

/** The host's timer: a tick a minute while the host runs (no new service); returns a stop function */
export function startTimer({ every = 60_000, ...options } = {}) {
  let busy = false
  const beat = async () => {
    if (busy) return
    busy = true
    try {
      await tick(options)
    } catch {}
    busy = false
  }
  const timer = setInterval(beat, every)
  timer.unref?.()
  beat()
  return () => clearInterval(timer)
}

/** For the page and `kriya automations`: definitions with their next run, refused ones, the queue */
export function overview(home = kriyaHome(), now = new Date()) {
  const { automations, refused } = loadAutomations(home)
  const state = readJson(stateFile(home), { lastRun: {} })
  return {
    automations: automations.map((a) => ({ ...a, next: nextOccurrence(a.schedule, now).toISOString(), lastRun: state.lastRun?.[a.id] ?? null })),
    refused,
    queue: listQueue(home).map(({ base, ...e }) => e),
  }
}
