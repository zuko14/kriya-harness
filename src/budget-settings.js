// Person-owned limits. Money stays in own-models.json and the relay's spend counter.
import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { kriyaHome, writeAtomic } from "./paths.js"
import { projectKey } from "./runrecord.js"
import { budgetRoot } from "./skill-switches.js"

export const PRESETS = Object.freeze({
  standard: Object.freeze({ mode: "standard", maxSteps: 150, maxMinutes: 60, maxRepeats: 10, builderSteps: 40, builderMinutes: 15 }),
  long: Object.freeze({ mode: "long", maxSteps: 400, maxMinutes: 180, maxRepeats: 10, builderSteps: 80, builderMinutes: 30 }),
  continuous: Object.freeze({ mode: "continuous", maxSteps: null, maxMinutes: null, maxRepeats: 12, builderSteps: 80, builderMinutes: null }),
})
export const VARIABLES = {
  maxSteps: "KRIYA_MAX_STEPS",
  maxMinutes: "KRIYA_TURN_MINUTES",
  maxRepeats: "KRIYA_MAX_REPEATS",
  builderSteps: "KRIYA_BUILDER_STEPS",
  builderMinutes: "KRIYA_BUILDER_MINUTES",
}
const fields = Object.keys(VARIABLES)
const record = (o) => !!o && typeof o === "object" && !Array.isArray(o)
const only = (o, allowed) => record(o) && Object.keys(o).every((k) => allowed.includes(k))
const between = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max
const projectId = (key) => typeof key === "string" && /^[a-f0-9]{16}$/.test(key)
export class BudgetError extends Error {}

export function validLimits(o) {
  if (!only(o, ["mode", ...fields, "softSpendWarnPct"])) return false
  if ("softSpendWarnPct" in o && !between(o.softSpendWarnPct, 50, 95)) return false
  if (o.mode !== "custom")
    return typeof o.mode === "string" && Object.hasOwn(PRESETS, o.mode) && fields.every((k) => o[k] === PRESETS[o.mode][k])
  return fields.every((k) => (k === "maxRepeats" ? between(o[k], 2, 100) : o[k] === null || between(o[k], 1, Number.MAX_SAFE_INTEGER)))
}

const fileOf = (home) => join(home, "budgets.json")
// Node's built-in SQLite holds a cross-process OS lock that is released
// even on process death. The lock database contains no settings or keys.
export function serialized(file, work) {
  const lock = new DatabaseSync(file + ".lock", { timeout: 5000 })
  try {
    lock.exec("BEGIN IMMEDIATE")
    return work()
  } finally {
    lock.close()
  }
}

// Own-model writes always replace the inode. Include nanoseconds for an
// ABA change, without hashing or copying the person's credentials.
export function capRevision(home) {
  const s = lstatSync(join(home, "own-models.json"), { bigint: true, throwIfNoEntry: false })
  return s ? [s.dev, s.ino, s.ctimeNs, s.mtimeNs].join("-") : null
}

const held = new Set()
function restoreBudget(file, prior) {
  for (const path of [file, file + ".good"]) {
    if (prior === null) rmSync(path, { force: true })
    else writeAtomic(path, prior)
  }
}

export function withBudgetLock(home, work) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = fileOf(home)
  return serialized(file, () => {
    held.add(file)
    try {
      const pending = file + ".pending"
      if (lstatSync(pending, { throwIfNoEntry: false })) {
        const { revision, prior } = JSON.parse(readFileSync(pending, "utf8"))
        // The cap rename is the commit point. Recover an interrupted first
        // half before admitting another reader or writer.
        if (revision === capRevision(home)) restoreBudget(file, prior)
        rmSync(pending)
      }
      return work()
    } finally {
      held.delete(file)
    }
  })
}

const legacyLimits = new Map()
function read(home, backup=false) {
  const empty = { v: 1, global: null, projects: {} }
  try {
    const file = fileOf(home) + (backup ? ".good" : "")
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return { data: empty }
    if (stat.isFile()) {
      const data = JSON.parse(readFileSync(file, "utf8"))
      if (
        only(data, ["v", "global", "projects", "revision"]) &&
        (data.revision === undefined || typeof data.revision === "string") &&
        data.v === 1 &&
        (data.global === null || validLimits(data.global)) &&
        record(data.projects) &&
        Object.entries(data.projects).every(([id, value]) => projectId(id) && validLimits(value))
      ) {
        if (!backup && !data.revision) legacyLimits.set(home, structuredClone(data))
        else if (!backup) legacyLimits.delete(home)
        return { data }
      }
    }
  } catch {
    // An unreadable file has exactly the same protections as invalid content.
  }
  const previous = backup ? null : legacyLimits.get(home) ?? read(home,true).data
  return {
    data: previous ?? empty,
    damaged: true,
    error: "Cannot read budgets.json. Using last saved limits when available, otherwise defaults, with launch limits. Repair or move the file before saving.",
  }
}

export function saveBudget(home, key, value) {
  return withBudgetLock(home,()=>commitBudget(home,key,value))
}

// Keep the prior budget for rollback. The cap writer uses atomic rename and
// runs last, so no backup ever contains model keys or a second source of prices.
export function commitBudget(home, key, value, writeCap) {
  if ((key !== null && !projectId(key)) || (value !== null && !validLimits(value))) throw new BudgetError("Invalid limits or project.")
  const { data, error } = read(home)
  if (error) throw new BudgetError(error)
  const file = fileOf(home)
  const prior = lstatSync(file,{throwIfNoEntry:false}) ? readFileSync(file) : null
  data.revision = randomUUID()
  if (key === null) data.global = value
  else if (value === null) delete data.projects[key]
  else data.projects[key] = value
  const next = JSON.stringify(data, null, 2) + "\n"
  const pending = file + ".pending"
  if (writeCap) writeAtomic(pending, JSON.stringify({ revision: capRevision(home), prior: prior?.toString() ?? null }))
  try {
    writeAtomic(file + ".good", next)
    writeAtomic(file, next)
    writeCap?.()
    legacyLimits.delete(home)
  } catch (error) {
    restoreBudget(file, prior)
    if (writeCap) rmSync(pending)
    throw error
  }
  if (writeCap) rmSync(pending)
}

export function resolveBudget(cwd, { env = process.env, home = kriyaHome() } = {}) {
  const file = fileOf(home)
  if (!held.has(file) && lstatSync(file + ".pending", { throwIfNoEntry: false }))
    return withBudgetLock(home, () => resolveBudget(cwd, { env, home }))
  const { data, ...problem } = read(home)
  const key = cwd ? projectKey(budgetRoot(cwd)) : null
  const project = data.projects[key] ?? null
  const effective = { ...PRESETS.standard, ...data.global, ...project }
  const configured = { ...effective }
  const sources = {}
  for (const k of ["mode", ...fields, "softSpendWarnPct"])
    sources[k] = Object.hasOwn(project ?? {}, k) ? "project" : Object.hasOwn(data.global ?? {}, k) ? "global" : "default"
  for (const k of fields) {
    const n = Number(env[VARIABLES[k]])
    if (env.KRIYA_BUDGET === "off" && k.startsWith("max")) effective[k] = null
    else if (Number.isSafeInteger(n) && n > 0) effective[k] = n
    else continue
    sources[k] = "env"
  }
  return { key, savedRevision:data.revision, configured, nextTurn:{...effective}, global: data.global, project, effective, sources, ...problem }
}

// A person may reduce a running limit, increases wait for a fresh turn.
export function tighten(snapshot, current) {
  for (const k of fields) if (current[k] != null && (snapshot[k] === null || current[k] < snapshot[k])) snapshot[k] = current[k]
  return snapshot
}

// The web connection verifies the signed cookie before dispatch. Require a browser
// on the same loopback origin as well, rejecting token and agent transports.
export function localBrowser(request, peer) {
  const url = new URL(request.url),
    h = request.headers
  const origin = h.get("origin")
  // DSH's fetch bridge builds an internal URL and passes the original Host.
  if (url.hostname === "dsh.internal") {
    if (!h.get("host") || !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h.get("host"))) return false
    url.host = h.get("host")
  }
  return (
    (!peer || peer.principal?.kind === "owner") &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    (!h.has("host") || h.get("host") === url.host) &&
    /(?:^|;\s*)dsh-auth-[\w-]+=.+/.test(h.get("cookie") ?? "") &&
    h.get("sec-fetch-site") === "same-origin" &&
    !h.has("authorization") &&
    ![...h.keys()].some((k) => /^x-(?:(?:kriya|dsh)-)?(?:agent|subagent|tool|session)/.test(k)) &&
    (origin === url.origin || (request.method === "GET" && !origin)) &&
    (request.method === "GET" || h.get("content-type")?.split(";")[0] === "application/json")
  )
}

// Registered builders have a separate clock. The general guard still enforces repeats.
export const activeBuilders = new Set()
export const runningTurns = new Map()
export const runningBuilders = new Map()
export function activeLimits(session) {
  const lead = runningTurns.get(session)
  const builders = [...runningBuilders.values()].filter(b=>b.session===session).map(b=>({...b.limits}))
  return lead || builders.length ? { ...lead, builders } : null
}
