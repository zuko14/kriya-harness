import { worktreeHome } from "./worktree-home.js"
import { spawn as spawnProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome, PACKAGE_ROOT, writeAtomic } from "./paths.js"
import { awakeHere } from "./awake.js"
import { record, redact } from "./runrecord.js"
import { isLocalModel } from "./lean.js"
import { filteredByProject, filterText } from "./git.js"
import { addWorktree, claimRunDir, followChild, git, governorEnv, pidAlive, prepareWorktree, removeWorktrees, slots, sweepRunDirs, worktreeBase, worktreeDiff } from "./swarm.js"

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
export const FIELDS = Object.freeze(["id", "name", "project", "schedule", "mode", "prompt", "budget", "created", "paused"])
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
const runningDir = (home) => join(home, "automations", "running")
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
  if (raw.paused !== undefined && typeof raw.paused !== "boolean") throw new AutomationError("paused is true or false.")
  const id = raw.id ?? randomUUID().slice(0, 8)
  if (!ID.test(id)) throw new AutomationError("id is lowercase letters, digits and dashes.")
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 80) : prompt.split("\n")[0].slice(0, 60)
  return { id, name, project: raw.project, schedule: String(raw.schedule).trim().toLowerCase(), mode: raw.mode, prompt, budget, created: raw.created ?? new Date().toISOString(), ...(raw.paused && { paused: true }) }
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
  writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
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

/** The person's Pause and Resume. A paused automation is never due; the occurrences it missed don't run when it resumes */
export function pauseAutomation(id, paused, home = kriyaHome(), now = new Date()) {
  const list = readJson(automationsFile(home), { automations: [] }).automations ?? []
  if (!list.some((a) => a.id === id)) throw new AutomationError(`There's no automation ${id}.`)
  writeJson(automationsFile(home), { automations: list.map((a) => (a.id === id ? { ...a, paused: paused || undefined } : a)) })
  if (!paused) changeState(home, (s) => ({ ...s, resumed: { ...s.resumed, [id]: now.toISOString() } }))
}

/** Reads, changes and writes the timer's state in one go, so runs side by side never undo each other's marks */
function changeState(home, change) {
  writeJson(stateFile(home), change(readJson(stateFile(home), {})))
}

/** The child's command line: Read only or Ask, never Auto or Full access; Standalone stays Standalone */
export const automationArgs = (def, env = process.env) => {
  if (!MODES.includes(def.mode)) throw new AutomationError("Automations run only in Read only or Ask.")
  return [join(PACKAGE_ROOT, "bin", "kriya.js"), "run", ...(env.KRIYA_STANDALONE === "on" ? ["--standalone"] : []), "--mode", def.mode, "--", def.prompt]
}

/** One child run in `cwd`, stopped at the budget; never throws */
export async function runAutomationChild({ def, cwd, env = process.env, signal, spawnImpl = spawnProcess, minuteMs = 60_000 }) {
  const child = spawnImpl(process.execPath, automationArgs(def, env), {
    cwd,
    // An automation never starts automations or swarms; the governor paces it as background work (AGENTS §6.1)
    env: { ...env, KRIYA_AUTOMATION_CHILD: "1", KRIYA_SWARM_CHILD: "1", KRIYA_AUTOMATIONS: "off", ...governorEnv(env, "background") },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const { timedOut, ...ended } = await followChild(child, { ms: def.budget * minuteMs, signal, chars: REPORT_CHARS * 4 })
  return { ...ended, ...(timedOut && { budget: true }) }
}

const entryFile = (home, id) => join(queueDir(home), `${id}.json`)
const patchFile = (home, id) => join(queueDir(home), `${id}.patch`)
const entryId = (def) => `${def.id}-${randomUUID().slice(0, 8)}`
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
  const { head } = await worktreeBase(def.project, "An automation", { changes: false })
  const id = entryId(def)
  const dir = join(worktreeHome(home), "automations", "work", id)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  claimRunDir(dir)
  const tree = join(dir, "tree")
  const started = now()
  try {
    // From HEAD: the person's uncommitted changes stay theirs and out of the run
    await addWorktree(def.project, tree, head)
    const ready = await prepareWorktree(def.project, tree, head, { dir, home, env, signal, readOnly: def.mode === "read" })
    const child = await run({ def: ready.words ? { ...def, prompt: `${def.prompt}${ready.words}` } : def, cwd: tree, env: ready.env, signal })
    const { changed, patch } = await worktreeDiff(tree, ready.base, () => true)
    const big = Buffer.byteLength(patch) > PATCH_BYTES
    const verdict = child.budget ? "stopped: budget" : child.stopped ? "stopped" : child.code === 0 ? "finished" : "failed"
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
      ...((big || ready.note) && { note: [big && `The change is over ${PATCH_BYTES / 1024 / 1024} MB, so it wasn't kept; rerun it by hand.`, ready.note].filter(Boolean).join(" ") }),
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

/** Oldest first out, but a change that still waits for the person only when 50 newer ones wait too */
function trimQueue(home) {
  const settled = ({ status }) => status !== "review"
  const all = listQueue(home)
  const waiting = all.filter((e) => !settled(e))
  for (const old of [...waiting.slice(MAX_QUEUE), ...all.filter(settled).slice(Math.max(0, MAX_QUEUE - waiting.length))]) {
    rmSync(entryFile(home, old.id), { force: true })
    rmSync(patchFile(home, old.id), { force: true })
  }
}

/** A run that never got to a result, on the page where the person looks for one */
function failedEntry(home, def, { occurrence, reason, minutes = 0, now = Date.now }) {
  const entry = { id: entryId(def), automation: def.id, name: def.name, project: def.project, mode: def.mode, occurrence, at: new Date(now()).toISOString(), minutes, verdict: "failed", exit: null, report: redact(String(reason).slice(0, 600)), files: [], status: "couldn't run", base: null }
  mkdirSync(queueDir(home), { recursive: true, mode: 0o700 })
  writeJson(entryFile(home, entry.id), entry)
  trimQueue(home)
  return entry
}

const runningFile = (home, id) => join(runningDir(home), `${id}.json`)

/** What runs or waits its turn now, in any Kriya window of this home; a record whose process is gone isn't running */
export function listRunning(home = kriyaHome()) {
  let files = []
  try {
    files = readdirSync(runningDir(home)).filter((n) => n.endsWith(".json"))
  } catch {}
  return files.map((n) => readJson(join(runningDir(home), n), null)).filter((r) => r && pidAlive(r.pid))
}

/** After a crash or a closed window: each run it cut short becomes a failed entry, and its worktree goes */
export async function recoverRuns(home = kriyaHome()) {
  const live = new Set(listRunning(home).map((r) => r.id))
  let files = []
  try {
    files = readdirSync(runningDir(home)).filter((n) => n.endsWith(".json"))
  } catch {}
  for (const n of files) {
    const r = readJson(join(runningDir(home), n), null)
    if (r && live.has(r.id)) continue
    rmSync(join(runningDir(home), n), { force: true })
    if (r?.started) failedEntry(home, { id: r.id, name: r.name, project: r.project, mode: r.mode }, { occurrence: r.occurrence, reason: "Kriya closed while this was running. Run it again from this page." })
  }
  await sweepRunDirs(home)
}

// Side by side across projects, one at a time within one; a model on this computer serves one run at a time
export const AT_ONCE = 2
const gates = { local: slots(1), cloud: slots(AT_ONCE) }
const projectTurn = new Map()
const stops = new Map()
const runKey = (home, id) => `${home}\n${id}`

/**
 * Starts one automation, in its turn. Refused (AutomationError) while it already runs or waits, in this
 * window or another. The result, or the reason there is none, is always a queue entry; never rejects.
 * @returns {Promise<object>} the queue entry
 */
export function startRun(def, { home = kriyaHome(), env = process.env, run = runAutomationChild, occurrence = new Date().toISOString(), now = Date.now, awake = awakeHere() } = {}) {
  checkAutomation(def)
  const file = runningFile(home, def.id)
  const mark = { id: def.id, name: def.name, project: def.project, mode: def.mode, occurrence, pid: process.pid, queued: new Date(now()).toISOString() }
  mkdirSync(runningDir(home), { recursive: true, mode: 0o700 })
  if (!listRunning(home).some((r) => r.id === def.id)) rmSync(file, { force: true })
  try {
    writeFileSync(file, `${JSON.stringify(mark)}\n`, { mode: 0o600, flag: "wx" })
  } catch (error) {
    if (error.code !== "EEXIST") throw error
    throw new AutomationError(`${def.name} is already running.`)
  }
  const stop = new AbortController()
  stops.set(runKey(home, def.id), stop)
  const session = `automation-${def.id}`
  const work = async () => {
    const started = now()
    // Held only while it runs, not while it waits its turn (H4-41-D13)
    const release = awake.hold("automations")
    try {
      if (stop.signal.aborted) throw new AutomationError("Stopped before it started.")
      writeJson(file, { ...mark, started: new Date(started).toISOString() })
      record(def.project, session, "engine", { engine: "automations", mode: def.mode, occurrence }, { home })
      return await runAutomation(def, { home, env, run, occurrence, now, signal: stop.signal })
    } catch (error) {
      const reason = /git/.test(error.message) ? `needs git: ${error.message}` : String(error.message)
      record(def.project, session, "skip", { engine: "automations", reason: reason.slice(0, 300) }, { home })
      return failedEntry(home, def, { occurrence, reason: error.message, minutes: Math.round(((now() - started) / 60_000) * 10) / 10, now })
    } finally {
      release()
      stops.delete(runKey(home, def.id))
      rmSync(file, { force: true })
    }
  }
  const gate = isLocalModel(env.KRIYA_START_TIER) ? gates.local : gates.cloud
  const mine = (projectTurn.get(def.project) ?? Promise.resolve()).then(() => gate(work))
  const turn = mine.catch(() => undefined).then(() => projectTurn.get(def.project) === turn && projectTurn.delete(def.project))
  projectTurn.set(def.project, turn)
  return mine
}

/** The person's Stop, or the window closing: the child is asked to end; its entry says "stopped" */
export function stopRun(id, home = kriyaHome()) {
  const stop = stops.get(runKey(home, id))
  if (!stop) throw new AutomationError(listRunning(home).some((r) => r.id === id) ? "It runs in another Kriya window; stop it there." : "It isn't running now.")
  stop.abort()
}

const applying = new Set()
/**
 * The person's Apply: the patch on a new branch kriya/auto-<id> made from the run's base, in a
 * worktree of its own, committed there; the person's current branch and files are untouched.
 * Never pushed, never merged.
 */
export async function applyEntry(id, { home = kriyaHome() } = {}) {
  const entry = showEntry(id, home)
  if (entry.status !== "review") throw new AutomationError(`Entry ${id} is ${entry.status}; nothing to apply.`)
  if (applying.has(id)) throw new AutomationError(`Entry ${id} is being applied.`)
  applying.add(id)
  const branch = `kriya/auto-${id}`
  const dir = join(worktreeHome(home), "automations", "work", `apply-${id}`)
  const tree = join(dir, "tree")
  let made = false
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    claimRunDir(dir)
    await git(entry.project, ["worktree", "add", "-b", branch, tree, entry.base])
    made = true
    await git(tree, ["apply", "--check", "--binary", patchFile(home, id)])
    await git(tree, ["apply", "--binary", patchFile(home, id)])
    const filtered = await filteredByProject(tree, (await git(tree, ["ls-files", "-z", "--modified", "--others", "--exclude-standard"])).split("\0").filter(Boolean))
    if (filtered) throw new Error(filterText(filtered))
    await git(tree, ["add", "-A"])
    const named = (await git(tree, ["config", "user.email"]).catch(() => "")).trim()
    const who = named ? [] : ["-c", "user.name=Kriya automation", "-c", "user.email=automation@kriya.invalid"]
    await git(tree, [...who, "commit", "-q", "--no-verify", "-m", `Kriya automation: ${entry.name} (${entry.occurrence})`])
  } catch (error) {
    // The worktree first: git refuses to delete a branch a worktree still has checked out
    await removeWorktrees(entry.project, [tree])
    // Only the branch this call made: one that was there before is the person's
    if (made) await git(entry.project, ["branch", "-D", branch]).catch(() => undefined)
    throw new AutomationError(`Couldn't apply ${id}: ${error.message}`)
  } finally {
    await removeWorktrees(entry.project, [tree], dir)
    applying.delete(id)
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
 * One timer tick: every due definition starts, each occurrence once; projects side by side (startRun).
 * One that still runs from before isn't due again until it ends. Engine and skip events go to the run
 * record of the project (session `automation-<id>`).
 * @returns {Promise<object[]>} the queue entries made, once every run has ended
 */
export async function tick({ home = kriyaHome(), env = process.env, now = () => new Date(), run = runAutomationChild, onEntry = () => {} } = {}) {
  const blocked = automationsBlocked(env)
  const { automations } = loadAutomations(home)
  const state = readJson(stateFile(home), {})
  const runs = []
  for (const def of automations) {
    if (def.paused) continue
    const last = [state.lastRun?.[def.id], state.resumed?.[def.id]].filter(Boolean).sort().at(-1)
    const occurrence = dueOccurrence(def, last, now())
    if (!occurrence) continue
    if (blocked) {
      // Once per occurrence, not every minute
      if (state.skipped?.[def.id] !== occurrence) {
        record(def.project, `automation-${def.id}`, "skip", { engine: "automations", reason: blocked }, { home })
        changeState(home, (s) => ({ ...s, skipped: { ...s.skipped, [def.id]: occurrence } }))
      }
      continue
    }
    let started
    try {
      started = startRun(def, { home, env, run, occurrence })
    } catch (error) {
      if (error instanceof AutomationError) continue // Still running: the next tick looks again
      throw error
    }
    // Marked as it starts, so a crash mid-run never repeats the occurrence
    changeState(home, (s) => ({ ...s, lastRun: { ...s.lastRun, [def.id]: occurrence } }))
    runs.push(started.then((entry) => (onEntry(entry), entry)))
  }
  return Promise.all(runs)
}

/** The host's timer: a tick a minute while the host runs (no new service); returns a stop function that also ends its runs */
export function startTimer({ every = 60_000, ...options } = {}) {
  const home = options.home ?? kriyaHome()
  let over = false
  const beat = () => over || tick(options).catch((error) => process.stderr.write(`kriya automations: ${error.message}\n`))
  const timer = setInterval(beat, every)
  timer.unref?.()
  recoverRuns(home).catch((error) => process.stderr.write(`kriya automations: ${error.message}\n`)).then(beat)
  return () => {
    over = true
    clearInterval(timer)
    for (const [key, stop] of stops) if (key.startsWith(`${home}\n`)) stop.abort()
  }
}

/** For the page and `kriya automations`: definitions with their next run, refused ones, the queue */
export function overview(home = kriyaHome(), now = new Date()) {
  const { automations, refused } = loadAutomations(home)
  const state = readJson(stateFile(home), {})
  return {
    automations: automations.map((a) => ({ ...a, next: nextOccurrence(a.schedule, now).toISOString(), lastRun: state.lastRun?.[a.id] ?? null })),
    refused,
    running: listRunning(home).map(({ pid, ...r }) => r),
    queue: listQueue(home).map(({ base, ...e }) => e),
  }
}
