import { digest, snapshot, transaction, requireLocal } from "./local-transaction.js"
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome } from "./paths.js"

// The governor (Harness 3.0 HX9, HXD-21; Kriya-Tavi docs/kriya-harness/upgrade_3.0/
// AGENTS_AND_PARALLELISM.md §6.1): one pace for every model request of a Kriya host process tree,
// kept by the local relay (src/gateway-proxy.js). Rate: the device isn't told its limit, so it
// starts at 54 requests a minute (90% of the default 60), halves on a 429 and adds one back after
// each quiet minute (AIMD), never above where it started. Concurrency: 4 remote slots, 1 per local
// model server. Priority: main > side > sub > background; a waiting main request goes first.
// Spend: past the person's daily window, background work stops first, then subagents; main work
// keeps the server's own refusal as the hard guard. Pure: time and timers are injected.

export const START_RPM = 54
export const REMOTE_SLOTS = 4
export const LOCAL_SLOTS = 1
export const ROLES = Object.freeze(["main", "side", "sub", "background"])
export const WINDOW_MS = 60_000
// Spend window shares at which a role stops (main never stops here)
export const STOP_AT = Object.freeze({ background: 0.8, sub: 0.95 })
// Bounded queue: past this, the lowest-priority newcomer is refused rather than held forever
export const MAX_QUEUE = 500

export class GovernorRefusal extends Error {
  constructor(message, code = "kriya_governor") {
    super(message)
    this.code = code
  }
}

/** A role from a relay path (`/p/<role>/…`); anything else is main */
export const roleOf = (value) => (ROLES.includes(value) ? value : "main")

/** Splits `/p/<role>/rest?query` into { role, url }; a URL without the prefix is main, unchanged */
export function stripRole(url) {
  const m = /^\/p\/([a-z]+)(\/.*)?$/.exec(String(url ?? ""))
  if (!m) return { role: "main", url, tagged: false }
  return { role: roleOf(m[1]), url: m[2] ?? "/", tagged: true }
}

/**
 * @param {{ rpm?: number, remote?: number, local?: number, now?: () => number, setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void, spend?: () => { used: number, cap: number } | null }} options
 */
/** Share of the window a start stays counted after it (latency jitter between relay and gateway) */
export const GUARD = 0.05

export function createGovernor({ rpm = START_RPM, remote = REMOTE_SLOTS, local = LOCAL_SLOTS, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, spend = () => null, windowMs = WINDOW_MS } = {}) {
  const ceiling = Math.max(1, Math.floor(rpm))
  const pace = () => ({ rate: ceiling, lastChange: now(), starts: [] })
  const shared = pace()
  // One of the person's own models that answered 429, by its id: only that model slows down, never the lead with it
  const models = new Map()
  const pacesOf = (item) => [shared, models.get(item.model)].filter(Boolean)
  let remoteBusy = 0
  const localBusy = new Map()
  const queue = []
  let timer = null
  let seq = 0
  const counts = { served: 0, limited: 0, refused: 0, bypassed: 0, waitedMs: 0 }

  // Additive increase: one more a minute for each quiet minute since the last change
  const recover = (p) => {
    const quiet = Math.floor((now() - p.lastChange) / windowMs)
    if (quiet > 0 && p.rate < ceiling) {
      p.rate = Math.min(ceiling, p.rate + quiet)
      p.lastChange += quiet * windowMs
    } else if (quiet > 0) p.lastChange = now()
  }
  // A start stays counted a little past the window: the gateway counts arrivals, not admissions, and a
  // slow-forwarded burst followed by a fast one a window later would otherwise land in one gateway window
  const held = windowMs + Math.round(windowMs * GUARD)
  const prune = (p) => {
    const edge = now() - held
    while (p.starts.length && p.starts[0] <= edge) p.starts.shift()
  }
  const full = (p) => p.starts.length >= Math.floor(p.rate)
  // Local model servers aren't rate-limited by Kriya: only their slot counts
  const open = (item) => Boolean(item.local) || !pacesOf(item).some(full)
  const slotFree = (item) => (item.local ? (localBusy.get(item.local) ?? 0) < local : remoteBusy < remote)
  const pick = () => {
    let best = -1
    for (let i = 0; i < queue.length; i++) {
      const a = queue[i]
      if (!slotFree(a) || !open(a)) continue
      if (best === -1 || ROLES.indexOf(a.role) < ROLES.indexOf(queue[best].role) || (a.role === queue[best].role && a.seq < queue[best].seq)) best = i
    }
    return best
  }
  function pump() {
    for (const p of [shared, ...models.values()]) {
      recover(p)
      prune(p)
    }
    for (let i = pick(); i !== -1; i = pick()) start(queue.splice(i, 1)[0])
    // What has a slot but no room in its window: woken when the first of those windows opens
    const waits = queue.filter(slotFree).map((item) => Math.max(...pacesOf(item).filter(full).map((p) => p.starts[0] + held - now())))
    if (timer) clearTimer(timer)
    timer = null
    if (!waits.length) return
    timer = setTimer(() => {
      timer = null
      pump()
    }, Math.max(5, Math.min(...waits)))
    timer?.unref?.()
  }
  function start(item) {
    if (item.local) localBusy.set(item.local, (localBusy.get(item.local) ?? 0) + 1)
    else {
      remoteBusy += 1
      for (const p of pacesOf(item)) p.starts.push(now())
    }
    counts.served += 1
    counts.waitedMs += now() - item.at
    let done = false
    item.go(() => {
      if (done) return
      done = true
      if (item.local) {
        const n = (localBusy.get(item.local) ?? 1) - 1
        if (n <= 0) localBusy.delete(item.local)
        else localBusy.set(item.local, n)
      } else remoteBusy -= 1
      pump()
    })
  }

  return {
    /**
     * Waits for a slot; resolves with release(). Refuses background/sub work past the spend window, only for a
     * request billed to the person's own paid keys (`ownPaid`): a local model or Kriya's own tiers cost them nothing here
     */
    acquire({ role = "main", local: server = null, model, ownPaid = true, signal } = {}) {
      const r = roleOf(role)
      const s = ownPaid ? spend?.() : null
      if (s && s.cap > 0 && STOP_AT[r] !== undefined && s.used >= s.cap * STOP_AT[r]) {
        counts.refused += 1
        return Promise.reject(new GovernorRefusal(`Kriya paused ${r === "sub" ? "subagent" : "background"} work: today's spend window is nearly used (main work goes on).`, "kriya_spend_window"))
      }
      if (queue.length >= MAX_QUEUE && r !== "main") {
        counts.refused += 1
        return Promise.reject(new GovernorRefusal("Kriya has too many requests waiting; try again in a minute."))
      }
      return new Promise((go, refuse) => {
        // The caller left while waiting: its place goes, and no start is spent on an answer nobody reads
        const gone = () => {
          const i = queue.indexOf(item)
          if (i >= 0) queue.splice(i, 1)
          refuse(signal.reason)
          pump()
        }
        const item = { role: r, local: server, model, at: now(), seq: seq++, go: (release) => (signal?.removeEventListener("abort", gone), go(release)) }
        if (signal?.aborted) return refuse(signal.reason)
        signal?.addEventListener("abort", gone, { once: true })
        queue.push(item)
        pump()
      })
    },
    /** An upstream answer's status: a 429 halves the rate (multiplicative decrease), only `model`'s when it is one of the person's own */
    observe(status, model) {
      if (status !== 429) return
      counts.limited += 1
      if (model && !models.has(model)) models.set(model, pace())
      const p = models.get(model) ?? shared
      p.rate = Math.max(1, Math.floor(p.rate / 2))
      p.lastChange = now()
    },
    bypassed() {
      counts.bypassed += 1
    },
    state() {
      recover(shared)
      prune(shared)
      const queued = Object.fromEntries(ROLES.map((r) => [r, queue.filter((q) => q.role === r).length]))
      return { rpm: Math.floor(shared.rate), ceiling, inFlight: remoteBusy + [...localBusy.values()].reduce((a, b) => a + b, 0), lastMinute: shared.starts.length, queued, ...counts }
    },
    close() {
      if (timer) clearTimer(timer)
      timer = null
    },
  }
}

/** The person's governor settings (~/.kriya/governor.json, `kriya governor set`); code defaults otherwise */
export const governorFile = (home = kriyaHome()) => join(home, "governor.json")
const DEFAULTS = Object.freeze({ rpm: START_RPM, remote: REMOTE_SLOTS, maxSessions: 3, notifications: false })
const int = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi
const VALID = { rpm: (n) => int(n, 1, 600), remote: (n) => int(n, 1, 16), maxSessions: (n) => int(n, 1, 6), notifications: (b) => typeof b === "boolean" }
export function governorSettings(home = kriyaHome()) {
  let v = {}
  try {
    v = JSON.parse(readFileSync(governorFile(home), "utf8")) ?? {}
  } catch {}
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, VALID[k](v[k]) ? v[k] : d]))
}
export function saveGovernorSettings(patch, home = kriyaHome()) {
  for (const [k, v] of Object.entries(patch)) {
    if (!VALID[k]) throw new Error(`${k} isn't a governor setting (rpm, remote, maxSessions, notifications).`)
    if (!VALID[k](v)) throw new Error(`${k} can't be ${JSON.stringify(v)} (rpm 1–600, remote 1–16, maxSessions 1–6, notifications true/false).`)
  }
  const next = { ...governorSettings(home), ...patch }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  writeFileSync(governorFile(home), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  return next
}

/** Where a running host's relay writes its state for `kriya governor` (no content, counts only) */
export const governorStateFile = (home = kriyaHome()) => join(home, "governor-state.json")

// The host supplies its currently configured destinations. The only payload
// this offline review can return is a short list of opaque content digests.
const money = (value) => typeof value === "string" && /^(0|[1-9]\d{0,39})$/.test(value)
function transferPlan(task, pause, { endpoint, tools, tokens, privacy, references }, configured) {
  const route = Object.hasOwn(configured, endpoint) && configured[endpoint]
  if (
    !pause ||
    pause.transferred ||
    !route ||
    !route.version ||
    !route.unit ||
    !Array.isArray(tools) ||
    !Array.isArray(route.tools) ||
    !tools.every((t) => typeof t === "string" && route.tools.includes(t)) ||
    !Number.isSafeInteger(tokens) ||
    tokens < 1 ||
    !Number.isSafeInteger(route.context) ||
    tokens > route.context ||
    !Array.isArray(route.privacy) ||
    !privacy ||
    !route.privacy.includes(privacy) ||
    !Array.isArray(references) ||
    references.length > 16 ||
    !references.every((r) => typeof r === "string" && /^[a-f0-9]{64}$/.test(r)) ||
    !money(route.remaining) ||
    !money(route.bound) ||
    BigInt(route.bound) > BigInt(route.remaining)
  )
    throw Error("Transfer denied")
  const hash = digest([task, pause, endpoint, tools, tokens, privacy, references, route])
  return { endpoint, references, unit: route.unit, maximum: route.bound, hash }
}

// Independent of deletable replay captures. No request bodies or account keys.
export function outage(home = kriyaHome(), task) {
  return storedOutage(home, digest(task), task)
}

export function outageCommand(args, home = kriyaHome()) {
  const [choice = "list", id, revision, flag] = args
  const dir = join(home, "task-outages")
  requireLocal(dir)
  if (choice === "list" && args.length <= 1) {
    let files
    try { files = readdirSync(dir) } catch (e) { if (e.code === "ENOENT") return []; throw e }
    return files.filter(f => /^[a-f0-9]{64}[.]json$/.test(f)).flatMap(f => {
      const key = f.slice(0, -5)
      const pause = storedOutage(home, key).read()
      return pause ? [{ id: key, revision: digest(pause), pause }] : []
    })
  }
  if (!/^[a-f0-9]{64}$/.test(id) || !/^[a-f0-9]{64}$/.test(revision) ||
      !(choice === "wait" && args.length === 3 || choice === "retry" && args.length === 4 && flag === "--reconciled"))
    throw Error("Use kriya outage list, wait <id> <revision> or retry <id> <revision> --reconciled")
  const gate = storedOutage(home, id)
  if (!gate.read()) throw Error("No such pause")
  const pause = gate.resume({ choice, confirmed: true, reconciled: flag === "--reconciled", revision })
  return { id, pause: pause ?? null }
}

function storedOutage(home, id, task) {
  const file = join(home, "task-outages", id + ".json")
  const read = () => snapshot(file, { pause: null }).pause
  return {
    read,
    id,
    qualify: () => requireLocal(join(home, "task-outages")),
    preview: (request, configured) => transferPlan(task, read(), request, configured),
    pause(record) {
      return transaction(file, { pause: null }, (state) => {
        if (!Number.isSafeInteger(record.attempts) || record.attempts < 0 || !Number.isSafeInteger(record.backoff) || record.backoff < 0)
          throw Error("Invalid outage record")
        if (!state.pause) {
          state.generation = (state.generation ?? 0) + 1
          state.pause = {
            generation: state.generation,
            attempts: record.attempts,
            backoff: record.backoff,
            interrupted: Boolean(record.interrupted),
            spend: money(record.spend) ? record.spend : null,
            at: Date.now(),
          }
        } else if (record.interrupted) state.pause.interrupted = true
        return state.pause
      })
    },
    resume(request, configured = {}) {
      const { choice, confirmed, reconciled, approval } = request
      return transaction(file, { pause: null }, (state) => {
        if (!state.pause || confirmed !== true) throw Error("Explicit choice required")
        if (request.revision && request.revision !== digest(state.pause)) throw Error("Pause changed. Review again.")
        if (choice === "wait") return state.pause
        if (state.pause.interrupted && reconciled !== true) throw Error("Reconcile interrupted effects first")
        if (choice === "transfer") {
          const plan = transferPlan(task, state.pause, request, configured)
          if (approval !== plan.hash) throw Error("Transfer denied")
          state.pause.transferred = approval
          return plan
        }
        if (choice !== "retry" || state.pause.transferred) throw Error("Retry unavailable")
        state.pause = null
      })
    },
  }
}
