import { AsyncLocalStorage } from "node:async_hooks"
import { catalogIdentity } from "./catalog-identity.js"
import { createHash, randomUUID } from "node:crypto"
import { subscribe } from "node:diagnostics_channel"
import { boundary } from "./decision-replay.js"
import { appendFileSync, mkdirSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"

import { servedTierPrice } from "./forecast.js"
import { kriyaHome } from "./paths.js"
import { projectKey, redact } from "./runrecord.js"
import { projectRoot, safeRealpath } from "./skill-switches.js"
import { readProgress } from "./verify.js"

// The activity ledger (Harness 4.x H4-40, switch run-record; Kriya-Tavi docs/kriya-harness/upgrade_4.0/
// ACTIVITY_COST_SPEC.md): what was used and what it cost, kept for good in ~/.kriya/activity/<YYYY-MM>.jsonl. Run
// records rotate and go with their session; this is only ever appended to. Two processes write it: the local relay,
// which sees the provider's cost, and DSH's, which knows the session. src/activity-stats.js joins the two by the
// provider's own answer id. Times, ids, counts and names only: never a prompt, an answer, a file, a path or a title.

// The session and relay run in separate processes. Stamp only the local
// chat request created while this iterator is running. Never send a session ID.
const correlation = new AsyncLocalStorage()
const taskScope = new AsyncLocalStorage()

// Keyguard supplies identity even when activity recording is disabled.
export function taskStream(session, next) {
  if (!session) return next()
  const task = createHash("sha256").update(String(session)).digest("hex")
  const run = fn => taskScope.run(task, fn)
  const stream = run(next)
  if (!stream?.[Symbol.asyncIterator]) return stream
  const source = run(() => stream[Symbol.asyncIterator]())
  return {
    [Symbol.asyncIterator]() { return this },
    next: (...args) => run(() => source.next(...args)),
    return: (...args) => run(() => source.return?.(...args) ?? { done: true }),
    throw: error => run(() => source.throw?.(error) ?? Promise.reject(error)),
  }
}
subscribe("undici:request:create", ({request}) => {
  const trace = correlation.getStore()
  const task = taskScope.getStore()
  if ((!trace && !task) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(String(request.origin)) ||
      !/^\/(?:p\/[a-z]+\/)?api\/harness\/v1\/chat\/completions\/?(?:\?|$)/.test(request.path)) return
  try {
    if (task) request.addHeader("x-kriya-task", task)
    if (!trace) return
    const id = randomUUID()
    request.addHeader("x-kriya-request-id",id)
    trace.requestId = id
  } catch {
    // A transport without header support retains the provider-ID fallback.
  }
})

export const LEDGER_VERSION = 1
export const HISTORY = "history.jsonl"
export const activityDir = (home = kriyaHome()) => join(home, "activity")
// Lines a full or locked disk refused, kept for the next write
const MAX_WAITING = 1000
const MAX_CHECKS = 200

const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : undefined)
// eslint-disable-next-line no-control-regex
const word = (v, most = 120) => (typeof v === "string" && v ? redact(v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, most)) : undefined)
const answerId = (v) => (typeof v === "string" && /^[\w.:/-]{1,160}$/.test(v) ? v : undefined)

/** A line as it stands in the file. A line break on both sides: one cut off by a crash never spoils the next */
export function ledgerLine(kind, fields, t) {
  return `\n${JSON.stringify({ v: LEDGER_VERSION, t, z: new Date(t).getTimezoneOffset(), kind, ...fields })}\n`
}

/**
 * The one way in. Never throws: counting never stops a session. What can't be written waits for the next write.
 * @param {{ home?: string, now?: () => number, append?: typeof appendFileSync, log?: (text: string) => void }} [options]
 */
export function activityLedger({ home = kriyaHome(), now = Date.now, append = appendFileSync, log = () => {} } = {}) {
  const dir = activityDir(home)
  let waiting = []
  let dropped = 0
  let said = false
  return {
    write(kind, fields, t = now()) {
      waiting.push([join(dir, `${new Date(t).toISOString().slice(0, 7)}.jsonl`), ledgerLine(kind, fields, t)])
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        // One append a line: several Kriya processes write the same file at once
        while (waiting.length) {
          append(waiting[0][0], waiting[0][1], { mode: 0o600 })
          waiting.shift()
        }
        said = false
        return true
      } catch (error) {
        if (waiting.length > MAX_WAITING) dropped += waiting.splice(0, waiting.length - MAX_WAITING).length
        if (!said) log(`activity can't be saved in ${dir} (${error?.code ?? error?.name ?? "error"}); it is kept and tried again`)
        said = true
        return false
      }
    },
    /** Lines not in the file: still kept, and given up */
    unsaved: () => ({ waiting: waiting.length, dropped }),
  }
}

let here
/** DSH's process writes through this one; the page says what it couldn't save */
export const ledgerHere = () => (here ??= activityLedger({ log: (text) => process.stderr.write(`kriya: ${text}\n`) }))

/** The project a folder belongs to. A worktree (a Swarm part, an automation) counts for the repository it is of */
export function activityProject(cwd) {
  let root = projectRoot(cwd)
  try {
    const main = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/m.exec(readFileSync(join(root, ".git"), "utf8"))
    if (main) root = safeRealpath(resolve(root, main[1]))
  } catch {
    // A plain repository (.git is a folder) or none
  }
  return { project: projectKey(root), name: word(basename(root) || root, 80) }
}

/** Whose model a picker id is, and its name: "local", the person's "own", or "kriya" */
export function askedModel(id, env = process.env) {
  const asked = String(id ?? "")
  const real = [env.KRIYA_CASCADE_PICK, env.KRIYA_ORCHESTRA_PICK].includes(asked) && asked ? (env.KRIYA_ORCHESTRA_HEAD ?? asked) : asked && asked === env.KRIYA_LOCAL_LEAD_PICK ? "local" : asked
  let names
  try {
    names = JSON.parse(env.KRIYA_MODEL_NAMES || "{}") ?? {}
  } catch {
    names = {}
  }
  // In Standalone a Kriya tier is only a name for one of the person's own models
  const where = /^local(?:-\d+)?$/.test(real) ? "local" : /^own-\d+$/.test(real) || env.KRIYA_STANDALONE === "on" ? "own" : "kriya"
  return { id: real, where, model: word(typeof names[real] === "string" ? names[real] : real) ?? "unknown" }
}

/** Tokens at a listed price (micro-USD per million tokens), rounded up; cached input at the full price, so at most this */
export const estimate = ({ prompt, output }, price) => Number((BigInt(prompt) * BigInt(price.inputPerMTok) + BigInt(output) * BigInt(price.outputPerMTok) + 999_999n) / 1_000_000n)

/** The campaign and phase this process works for, "c1a2b3c/p2" (src/campaigns.js sets it); undefined anywhere else */
export const phaseOf = (env = process.env) => (/^c[0-9a-f]{6}\/(?:p\d{1,2}|plan)$/.test(env.KRIYA_CAMPAIGN_PHASE ?? "") ? env.KRIYA_CAMPAIGN_PHASE : undefined)

/** What a request was for, from what DSH and Kriya's own labels say. The label itself is never kept: it can hold a step's title */
export function roleOf({ header, label = "", purpose, env = process.env }) {
  if (purpose) return purpose === "session-title" ? "title" : purpose === "compaction" ? "summary" : "other"
  if (header?.origin !== "subagent") return phaseOf(env) ? "phase" : env.KRIYA_AUTOMATION_CHILD === "1" ? "automation" : env.KRIYA_SWARM_CHILD === "1" ? "part" : "lead"
  if (/^Step \d+:/.test(label)) return "builder"
  if (label === "Scout") return "scout"
  if (label === "Side") return "side"
  if (label === "Advice") return "advisor"
  if (label.startsWith("@")) return "agent"
  if (/review|critic|tie-break/i.test(label)) return "reviewer"
  return "helper"
}

const ENDS = { completed: "done", "max-tokens": "done", aborted: "stopped", interrupted: "stopped", blocked: "stopped" }

/**
 * DSH's side of the ledger: one line for each model request, one for each ended turn. It only listens.
 * @param {{ headerOf: (id: string) => any, eventsOf?: (id: string) => any[] | undefined, modeOf?: (id: string) => string | undefined, ledger: { write: (kind: string, fields: any, t?: number) => any }, env?: any, now?: () => number, progress?: typeof readProgress }} host
 */
export function activityRecorder({ headerOf, eventsOf = () => undefined, modeOf = () => undefined, ledger, env = process.env, now = Date.now, progress = readProgress }) {
  const turns = new Map()
  const observations = new Map()
  const labels = new Map()
  const phase = phaseOf(env)
  const keep = (map, key, value) => {
    map.delete(key)
    map.set(key, value)
    if (map.size > 500) map.delete(map.keys().next().value)
  }
  /** A helper's label. DSH writes it while the helper is being made, before its events reach a listener (HXR-272) */
  const labelOf = (id) => {
    if (!labels.has(id)) {
      const event = eventsOf(id)?.find((e) => e?.type === "subagent/descriptor")
      if (event) keep(labels, id, String(event.data?.label ?? ""))
    }
    return labels.get(id)
  }
  /** The session the person sees: a helper's work counts for its lead's */
  const leadOf = (id) => {
    let lead = id
    for (let i = 0; i < 8; i++) {
      const header = headerOf(lead)
      if (header?.origin !== "subagent" || !header.parentSession) break
      lead = String(header.parentSession)
    }
    return lead
  }
  const place = (id) => {
    const cwd = headerOf(id)?.cwd
    return cwd ? activityProject(cwd) : {}
  }
  const request = (options, usage, finish, trace) => {
    const id = String(options.sessionId)
    const lead = leadOf(id)
    const asked = askedModel(options.model, env)
    const read = count(usage?.cacheReadTokens)
    const write = count(usage?.cacheWriteTokens)
    const input = count(usage?.inputTokens)
    const output = count(usage?.outputTokens)
    // Nothing at all: refused, or stopped before the provider counted. Not a request that cost nothing
    const counted = (input ?? 0) + (output ?? 0) + (read ?? 0) + (write ?? 0) > 0
    const price = asked.where === "kriya" ? servedTierPrice(asked.id, env) : null
    const metrics = {}
    if (Array.isArray(options.tools)) metrics.toolSchemaCount = options.tools.filter(t => !t?.deferLoading).length
    if (lead === id && !options.purpose && Array.isArray(options.messages)) {
      const previous = observations.get(id)
      const marks = options.messages.filter(m => m?.source?.kind === "compact-checkpoint")
      const checkpoint = marks.length + ":" + (marks.at(-1)?.source.compactionId ?? "")
      const prompt = counted && (input != null || read != null) ? (input ?? 0) + (read ?? 0) + (write ?? 0) : null
      if (marks.length && previous && checkpoint !== previous.checkpoint) {
        metrics.compaction = {
          promptSaved: prompt != null && previous.prompt != null ? previous.prompt - prompt : null,
          cacheReadDelta: read != null && previous.read != null ? read - previous.read : null,
        }
      }
      const entries = options.messages.findLast(m => m?.source?.kind === "skill-catalog")?.source.entries
      const catalog = Array.isArray(entries) ? catalogIdentity(entries) : previous?.catalog
      if (entries) metrics.catalog = !previous?.catalog ? "initial" : previous.catalog === catalog ? "stable" : "changed"
      if (modeOf(id) === "marathon") {
        const cwd = headerOf(id)?.cwd
        try {
          if (!cwd || !progress(projectRoot(cwd), id)?.plan) metrics.prePlanSteps = (previous?.prePlanSteps ?? 0) + 1
        } catch {
          // A damaged plan does not invalidate the usage receipt.
        }
      }
      keep(observations, id, { checkpoint, prompt, read, catalog, prePlanSteps: metrics.prePlanSteps })
    }
    ledger.write("request", {
      ...metrics,
      ...trace,
      session: lead,
      ...(lead !== id && { helper: id }),
      ...(turns.has(lead) && { turn: turns.get(lead).turn }),
      ...place(lead),
      ...(modeOf(lead) && { mode: word(modeOf(lead), 40) }),
      role: roleOf({ header: headerOf(id), label: labelOf(id), purpose: options.purpose, env }),
      ...(phase && { phase }),
      where: asked.where,
      model: asked.model,
      ...(counted ? { input: input ?? 0, output: output ?? 0, ...(read !== undefined && { read }), ...(write !== undefined && { write }) } : { ended: word(finish?.reason?.kind ?? finish?.reason, 40) ?? "stopped" }),
      ...(answerId(finish?.replayState?.response?.responseId) && { id: finish.replayState.response.responseId }),
      ...(counted && price && { estimate: estimate({ prompt: (input ?? 0) + (read ?? 0) + (write ?? 0), output: output ?? 0 }, price), price: [price.inputPerMTok, price.outputPerMTok] }),
    })
  }
  return {
    stream(options, next) {
      if (!options?.sessionId) return next()
      const trace = {}
      const stream = correlation.run(trace,next)
      const source = stream[Symbol.asyncIterator]()
      const scoped = {
        [Symbol.asyncIterator]() { return this },
        next: () => correlation.run(trace,()=>source.next()),
        return: () => correlation.run(trace,()=>source.return?.() ?? {done:true}),
      }
      return (async function* () {
        let cwd
        try {
          if (env.KRIYA_RUN_RECORD === "on") cwd = headerOf(String(options.sessionId))?.cwd
        } catch {
          // Missing session metadata disables capture only.
        }
        const step = boundary({ cwd, session: options.sessionId, env }, "ledger")
        step("grant")
        let accounted = false
        let usage
        let finish
        try {
          for await (const chunk of scoped) {
            if (chunk?.type === "usage") usage = chunk.usage
            if (chunk?.type === "finish" && step("final", "ok", usage ? "counted" : "missing") === "account") {
              finish = chunk
              accounted = true
            }
            yield chunk
          }
        } finally {
          try {
            if (accounted || step("final", "stopped", usage ? "counted" : "missing") === "account") request(options, usage, finish, trace)
          } catch {
            // Counting never stops a session
          }
        }
      })()
    },
    event(session, event) {
      const id = String(session?.id ?? "")
      if (!id) return
      if (event?.type === "subagent/descriptor") keep(labels, id, String(event.data?.label ?? ""))
      if (event?.type === "turn/start") keep(turns, id, { turn: count(event.data?.turn) ?? 0, at: now() })
      if (event?.type !== "turn/end") return
      const turn = turns.get(id)
      if (!turn || headerOf(id)?.origin === "subagent") return
      try {
        ledger.write("turn", {
          session: id,
          turn: turn.turn,
          ...place(id),
          ...(modeOf(id) && { mode: word(modeOf(id), 40) }),
          ...(phase && { phase }),
          how: ENDS[event.data?.reason?.kind] ?? "error",
          ms: Math.max(0, now() - turn.at),
          ...checksOf(id, turn.at),
        })
      } catch {
        // Counting never stops a session
      }
    },
  }
  /** The checks this turn ran, from the session's progress file: [step, passed, time]. A step is a number: its name can quote the person */
  function checksOf(id, since) {
    const cwd = headerOf(id)?.cwd
    if (!cwd) return {}
    let runs
    try {
      runs = progress(projectRoot(cwd), id).runs
    } catch {
      return {}
    }
    const steps = new Map()
    const checks = []
    // The baseline is how things stood before the work
    for (const run of runs.filter((r) => Date.parse(r.at) >= since && r.step !== "baseline")) {
      if (!steps.has(run.step)) steps.set(run.step, steps.size + 1)
      checks.push([steps.get(run.step), run.status === "pass" ? 1 : 0, Date.parse(run.at)])
    }
    return checks.length ? { checks: checks.slice(-MAX_CHECKS) } : {}
  }
}

/** The relay's side: one answer of the person's own or local model, as the provider counted it (src/gateway-proxy.js answerOf) */
export function answerFields({ provider, model, answer }) {
  if (!answer) return undefined
  return {
    ...(answerId(answer.id) && { id: answer.id }),
    provider: word(provider, 60) ?? "unknown",
    model: word(model) ?? "unknown",
    input: answer.prompt,
    output: answer.output,
    ...(answer.read !== undefined && { read: answer.read }),
    ...(answer.write !== undefined && { write: answer.write }),
    ...(answer.thinking !== undefined && { thinking: answer.thinking }),
    ...(provider !== "local" && answer.cost !== undefined && { cost: answer.cost }),
    ...(answer.byok && { byok: true }),
  }
}

/** The relay's listener: every answer with a count, written down */
export function answerLedger(log, ledger = activityLedger({ log })) {
  return (seen) => {
    const fields = answerFields(seen)
    const meta = {
      ...(seen.requestId && {requestId:seen.requestId}),
      ...(seen.transport && {transport:seen.transport,providerOutcome:seen.providerOutcome,billing:seen.billing}),
    }
    if (["failed", "aborted", "uncounted"].includes(seen.outcome)) {
      ledger.write("answer", {
        provider: word(seen.provider, 60), model: word(seen.model), ...fields, ...meta,
        outcome: seen.outcome, status: count(seen.status),
      })
    } else if (fields) ledger.write("answer", {...fields,...meta})
  }
}

// The legacy display record uses numeric placeholders. Shadow attribution
// instead requires explicit evidence on the original ledger entries.
export function lineage(request, answer, { task, attempt, parent, verdictHash }) {
  const matched = request?.requestId || answer?.requestId
    ? request?.requestId === answer?.requestId && !(request?.id && answer?.id && request.id !== answer.id)
    : request?.id && request.id === answer?.id
  const local = request?.where === "local" || answer?.provider === "local"
  const reported = matched && Number.isSafeInteger(answer.cost) && answer.cost >= 0
  const estimated = !answer && Number.isSafeInteger(request?.estimate)
  const kind = local ? "local" : reported ? (answer.byok ? "fee-only" : "reported") : estimated ? "estimated" : "unknown"
  return {
    task,
    attempt,
    parent,
    request: request?.requestId ?? request?.id ?? null,
    provider: matched ? answer.provider : request?.where,
    model: matched ? answer.model : request?.model,
    usageSchema: matched ? "chat-completions-v1" : "ledger-v1",
    kind,
    coverage: kind === "reported" ? "total" : kind,
    unit: reported || estimated ? "USD" : null,
    micros: !local && reported ? String(answer.cost) : !local && estimated ? String(request.estimate) : null,
    verdictHash,
  }
}
