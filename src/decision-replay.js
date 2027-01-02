import { createHash, randomBytes } from "node:crypto"
import { existsSync, readdirSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"
import { kriyaHome, writeAtomic } from "./paths.js"
import { privateDir, sidecar } from "./private-sidecar.js"
import { projectKey } from "./runrecord.js"
import { projectRoot } from "./skill-switches.js"

const label = () => randomBytes(16).toString("hex")
const limit = 4096
const policies = ["tool", "gateway", "campaign", "ledger"]
const events = ["open", "grant", "deny", "cancel", "final"]
const transitions = ["pending", "dispatch", "cancelled", "denied", "account", "complete", "ignored"]
const statuses = ["ok", "error", "stopped"]
const shapes = ["none", "counted", "missing"]

// This reducer has no I/O. The caller decides whether a dispatch or accounting
// transition is live, or just a simulated effect.
export function decision(policyClass) {
  let state
  return (event) => {
    if (event === "open" && !state) return (state = "pending")
    if (!state || event === "open") throw new Error("Unmatched call")
    if (event === "cancel" && ["pending", "dispatch"].includes(state)) return (state = "cancelled")
    if (event === "deny" && state === "pending") return (state = "denied")
    if (event === "grant" && state === "pending") return (state = "dispatch")
    if (event === "final" && state === "dispatch") return (state = policyClass === "ledger" ? "account" : "complete")
    return "ignored"
  }
}

// Independent specification in terms of the ordering of prior answers.
function oracle(prior, event, policy) {
  if (event === "open") return "pending"
  if (prior.has("cancel") || prior.has("deny") || prior.has("final")) return "ignored"
  if (event === "cancel") return "cancelled"
  if (event === "final") return prior.has("grant") ? (policy === "ledger" ? "account" : "complete") : "ignored"
  if (prior.has("grant")) return "ignored"
  return event === "grant" ? "dispatch" : "denied"
}

const denied = () => {
  throw new Error("Live adapters forbidden in replay")
}
export const offlineAdapters = Object.freeze({ shell: denied, network: denied, file: denied })
const columns = ["build", "seq", "delta", "event", "opaqueCall", "policyClass", "status", "usageShape", "expectedTransition"]
export function replay(rows, options = {}) {
  if (Reflect.ownKeys(options).length) throw new Error("Live adapters forbidden in replay")
  if (!Array.isArray(rows) || !rows.length || rows.length > limit) throw new Error("Invalid capture")
  const calls = new Map()
  const result = { transitions: [], historyDivergence: null, policyDivergence: null }
  let at = 0
  for (const [i, row] of rows.entries()) {
    const { build, seq, delta, event, opaqueCall, policyClass, status, usageShape, expectedTransition } = row
    if (
      Object.keys(row).some((k) => !columns.includes(k)) ||
      build !== 1 ||
      seq !== i + 1 ||
      !Number.isSafeInteger(delta) ||
      delta < 0 ||
      !Number.isSafeInteger((at += delta)) ||
      typeof opaqueCall !== "string" ||
      !/^[a-f0-9]{32}$/.test(opaqueCall) ||
      !policies.includes(policyClass) ||
      !events.includes(event) ||
      !statuses.includes(status) ||
      !shapes.includes(usageShape) ||
      !transitions.includes(expectedTransition)
    )
      throw new Error("Unsupported build or invalid sequence or event")
    if (event === "open" && !calls.has(opaqueCall)) calls.set(opaqueCall, { policyClass, step: decision(policyClass), prior: new Set() })
    const call = calls.get(opaqueCall)
    if (call?.policyClass !== policyClass) throw new Error("Unmatched call")
    if (event === "final" && !call.prior.has("grant") && !call.prior.has("deny") && !call.prior.has("cancel")) throw new Error("Unmatched call")
    const transition = call.step(event)
    const expected = oracle(call.prior, event, policyClass)
    // Late answers are observations, not changes to the oracle's accepted history.
    if (expected !== "ignored") call.prior.add(event)
    result.transitions.push({ seq, at, transition })
    if (transition !== expected) result.policyDivergence ??= { seq, expected, transition }
    if (transition !== expectedTransition) result.historyDivergence ??= { seq, expected: expectedTransition, transition }
  }
  return result
}

const active = new Map()
const fingerprint = (rows) => createHash("sha256").update(JSON.stringify(rows, columns.slice().sort())).digest("hex")
function location({ cwd, home = kriyaHome(), session }) {
  if (!cwd) throw new Error("Missing project")
  const root = projectRoot(cwd)
  const project = projectKey(root)
  const outside = (path) => {
    const rel = relative(root, path)
    return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)
  }
  if (!outside(home)) throw new Error("Capture inside project")
  const dir = privateDir(home, "decision-replay", project)
  if (!outside(dir)) throw new Error("Capture inside project")
  return { dir, key: dir + "\0" + session, project }
}
export function captures(opts) {
  return readdirSync(location(opts).dir)
    .filter((x) => /^[a-f0-9]{32}\.json$/.test(x))
    .map((x) => x.slice(0, -5))
}
export function readCapture(opts) {
  const { dir, key, project } = location(opts)
  const id = opts.id ?? active.get(key)?.id
  const data = id && sidecar(dir, id).read()
  if (!data) return []
  if (data.v !== 1 || data.toolVersion !== 1 || data.project !== project || data.subjectHash !== fingerprint(data.rows)) throw new Error("Invalid replay")
  replay(data.rows)
  return data.rows
}
export function deleteCapture(opts) {
  const { dir, key } = location(opts)
  const id = opts.id ?? active.get(key)?.id
  if (!id) return
  const file = sidecar(dir, id)
  file.locked(file.remove)
  for (const [k, v] of active) if (v.id === id) active.delete(k)
}

function traceWarning({ home = kriyaHome(), cwd }, stage) {
  const message = "Decision replay incomplete (" + stage + ")."
  process.emitWarning(message)
  try {
    const rel = cwd && relative(projectRoot(cwd), home)
    if (!rel || !(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))) return
    writeAtomic(join(home, "trace-health.json"), JSON.stringify({ stage, message, at: Date.now() }) + "\n")
  } catch {
    // The warning above also reaches stderr when storage itself is unavailable.
  }
}

export function capture(opts) {
  if ((opts.env ?? process.env).KRIYA_RUN_RECORD !== "on" || !opts.session) return null
  try {
    const { dir, key, project } = location(opts)
    if (active.has(key)) return active.get(key)
    const id = label()
    const file = sidecar(dir, id)
    const calls = new Map(),
      rows = []
    let last
    const log = (event, call, { policyClass = "tool", status = "ok", usageShape = "none", expectedTransition } = {}) => {
      if ((opts.env ?? process.env).KRIYA_RUN_RECORD !== "on" || active.get(key) !== log || rows.length >= limit) return
      try {
        if (!events.includes(event) || !policies.includes(policyClass) || !statuses.includes(status) || !shapes.includes(usageShape)) throw new Error()
        if (event === "open") calls.set(call, { opaqueCall: label(), step: decision(policyClass), policyClass })
        const current = calls.get(call)
        if (!current || current.policyClass !== policyClass) throw new Error()
        const transition = current.step(event)
        const now = Math.floor(performance.now())
        rows.push({
          build: 1,
          seq: rows.length + 1,
          delta: Math.max(0, now - (last ?? now)),
          event,
          opaqueCall: current.opaqueCall,
          policyClass,
          status,
          usageShape,
          expectedTransition: transitions.includes(expectedTransition) ? expectedTransition : transition,
        })
        last = now
        if (location(opts).dir !== dir) throw new Error()
        file.locked(() => {
          if (rows.length > 1 && !existsSync(join(dir, id + ".json"))) throw new Error()
          file.write({
            v: 1,
            project,
            subjectHash: fingerprint(rows),
            inputs: [],
            toolVersion: 1,
            observedAt: Date.now(),
            state: "unknown",
            reason: "Awaiting offline review",
            rows,
          })
        })
      } catch {
        active.delete(key)
        traceWarning(opts, "write")
      }
    }
    log.id = id
    if (active.size >= 32) active.delete(active.keys().next().value)
    active.set(key, log)
    return log
  } catch {
    traceWarning(opts, "create")
    return null
  }
}

// Open a typed boundary. Raw session and call IDs never enter the trace.
export function boundary(opts, policyClass) {
  const log = capture(opts)
  const call = Symbol()
  const step = decision(policyClass)
  const send = (event, status = "ok", usageShape = "none") => {
    const transition = step(event)
    log?.(event, call, { policyClass, status, usageShape, expectedTransition: transition })
    return transition
  }
  send("open")
  return send
}
