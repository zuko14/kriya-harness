// Jobs of a connector (Harness 4.0 H4-20, part of long-jobs): a hosted service answers "queued, request 123", and the
// model then asks again and again, a paid model call each time, or gives up and starts the job twice. Here code reads the
// answer, finds the server's own tool that looks at the job, and waits: growing pauses, a bounded number of looks, and
// the turn's Stop. Nothing is started, cancelled or uploaded: only a tool that takes the job's id and looks.
//
// shortcut: an id and a status are read from JSON, or from plain "Request ID: …" text; a service that says it some other
// way is left to the model as before. Add its words to the sets below when one turns up.

export const LIMITS = Object.freeze({ firstMs: 2000, maxMs: 15_000, totalMs: 10 * 60_000, looks: 80, errors: 3 })

const ID_KEYS = ["request_id", "job_id", "task_id", "generation_id", "prediction_id", "job_set_id"]
const plain = (s) => String(s).toLowerCase().replace(/[^a-z]/g, "")
const same = (a, b) => plain(a) === plain(b)
const set = (words) => new Set(words.split(" "))
const PENDING = set("queued inqueue pending inprogress processing running started starting submitted waiting scheduled created accepted generating rendering working")
const DONE = set("completed complete succeeded success successful finished done ready")
const FAILED = set("failed failure error errored cancelled canceled expired timeout timedout rejected aborted blocked nsfw")
const kindOf = (status) => (PENDING.has(plain(status)) ? "pending" : DONE.has(plain(status)) ? "done" : FAILED.has(plain(status)) ? "failed" : undefined)
const GOOD_ID = /^[\w.:-]{4,200}$/

/** The objects a result holds: its structured content, and each text block that is JSON */
export function objectsOf(result) {
  const out = result?.structuredContent && typeof result.structuredContent === "object" ? [result.structuredContent] : []
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    if (typeof block?.text !== "string" || block.text.length > 1_000_000 || !/^\s*[[{]/.test(block.text)) continue
    try {
      out.push(JSON.parse(block.text))
    } catch {
      // Words that begin like JSON
    }
  }
  return out
}

/** What a result says about a job: { id, status: "pending" | "done" | "failed" | undefined, raw, waitMs }, or undefined */
export function readJob(result) {
  let id
  let status
  let raw = {}
  let wait
  let left = 300
  const walk = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 4 || left-- <= 0) return
    if (!Array.isArray(value)) {
      const idKey = Object.keys(value).find((k) => ID_KEYS.some((i) => same(i, k)) && GOOD_ID.test(String(value[k])))
      const said = ["status", "state", "job_status"].map((k) => value[k]).find((v) => typeof v === "string" && kindOf(v))
      // `id` alone is a job's only beside its status
      const own = idKey ?? (said && GOOD_ID.test(String(value.id ?? "")) ? "id" : undefined)
      if (id === undefined && own) [id, raw] = [String(value[own]), value]
      status ??= said && kindOf(said)
      const seconds = Number(value.poll_after_seconds ?? value.retry_after ?? value.poll_interval)
      if (wait === undefined && seconds > 0) wait = seconds * 1000
    }
    for (const v of Object.values(value)) walk(v, depth + 1)
  }
  for (const o of objectsOf(result)) walk(o, 0)
  if (id === undefined && status === undefined) {
    const text = (result?.content ?? []).map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n").slice(0, 20_000)
    id = /\b(?:request|job|task|generation|prediction)[ _-]?id\b["'`*]*\s*(?:[:=]|is)\s*["'`*]*([\w.:-]{6,200})/i.exec(text)?.[1]
    const word = /\bstatus\b["'`*]*\s*(?:[:=]|is)\s*["'`*]*([A-Za-z_]+)/i.exec(text)?.[1]
    status = word && kindOf(word)
  }
  return id === undefined && status === undefined ? undefined : { id, status, raw, ...(wait && { waitMs: Math.min(60_000, Math.max(1000, wait)) }) }
}

const ACTS = /cancel|delete|remove|stop|abort|submit|create|start|run|generate|upload|list|retry|edit|update|send/i
const LOOKS = /status|check|poll|progress|wait/i
const THING = /job|task|request|generation|prediction|result|output|run/i
const words = (name) => String(name).replace(/([a-z])([A-Z])/g, "$1_$2")
const SEES = /^(?:get|fetch|read|retrieve|query|view|show|status|check|poll|progress|wait|results?|outputs?)$/i
/** Whether a tool's name says it only looks at a job: `get_job_result`, `check_job`, `job_status`; never `cancel_job` or `approve_job` */
const looksAt = (name) => {
  const parts = words(name).split(/[_\W]+/).filter(Boolean)
  return (THING.test(name) || LOOKS.test(name)) && parts.some((p) => SEES.test(p)) && !parts.some((p, i) => ACTS.test(p) && !(i > 0 && /^(?:run|generation|generated)s?$/i.test(p)))
}

/** Whether a call only looked at a job it named */
export const isLook = (tool, args) => looksAt(tool.name) && Object.keys(args ?? {}).some((k) => ID_KEYS.some((i) => same(i, k)) || k === "id")

/** Whether to wait after this answer: it says the job isn't over, or gives a job's id and nothing else */
export const unfinished = (job, hasMedia) => job?.status === "pending" || (job?.status === undefined && Boolean(job?.id) && !hasMedia)

/** The arguments a look at this job takes, or undefined when the tool wants something nobody said */
function argsFor(tool, job, args) {
  const props = tool.inputSchema?.properties ?? {}
  const required = tool.inputSchema?.required ?? []
  const idKey = Object.keys(props).find((k) => ID_KEYS.some((i) => same(i, k))) ?? (Object.hasOwn(props, "id") ? "id" : undefined)
  if (!idKey || !job.id) return undefined
  const simple = (v) => ["string", "number", "boolean"].includes(typeof v) && String(v).length <= 2000
  const out = { [idKey]: job.id }
  for (const key of Object.keys(props)) {
    if (key === idKey) continue
    // What the service gave for this job goes back to it; of the first call only what the look can't do without
    if (Object.hasOwn(job.raw, key) && simple(job.raw[key])) out[key] = job.raw[key]
    else if (required.includes(key) && simple(args?.[key])) out[key] = args[key]
  }
  return required.every((k) => Object.hasOwn(out, k)) ? out : undefined
}

/** The server's own tools that look at this job: `{ check, result? }`, each `{ tool, args }`; undefined when it has none */
export function lookers(tools, tool, job, args) {
  // The call was itself a look at a job it named: the same one again. One that named no job may have started it
  const again = isLook(tool, args) ? { tool, args } : undefined
  if (again) job = { ...job, id: String(args[Object.keys(args).find((k) => ID_KEYS.some((i) => same(i, k)) || k === "id")]) }
  const found = tools.filter((t) => t.name !== tool.name && looksAt(t.name)).map((t) => ({ tool: t, args: argsFor(t, job, args) })).filter((f) => f.args)
  const result = found.find((f) => /result|output/i.test(f.tool.name))
  const check = again ?? found.find((f) => LOOKS.test(f.tool.name)) ?? found.find((f) => f !== result) ?? result
  return check && { check, ...(result && result !== check && { result }) }
}

const pause = (ms, signal) =>
  new Promise((done, stop) => {
    const timer = setTimeout(() => (signal?.removeEventListener("abort", end), done()), ms)
    const end = () => (clearTimeout(timer), stop(new Error("Cancelled.")))
    if (signal?.aborted) return end()
    signal?.addEventListener("abort", end, { once: true })
  })

/**
 * Looks until the job is over or a limit is reached. Never starts it again.
 * @param {{ job: any, look: ReturnType<typeof lookers>, first: any, call: (name: string, args: any, signal?: AbortSignal) => Promise<any>, signal?: AbortSignal, limits?: typeof LIMITS, now?: () => number }} input
 * @returns {Promise<{ result: any, state: "done" | "failed" | "waiting", looks: number, ms: number, error?: string }>}
 */
export async function waitForJob({ job, look, first, call, signal, limits = LIMITS, now = Date.now }) {
  const started = now()
  let result = first
  let looks = 0
  let errors = 0
  let error
  let ms = limits.firstMs
  let asked = job.waitMs
  const over = (state) => ({ result, state, looks, ms: now() - started, ...(error && { error }) })
  while (looks < limits.looks && now() - started < limits.totalMs) {
    await pause(Math.min(asked ?? ms, Math.max(0, limits.totalMs - (now() - started))), signal)
    ms = Math.min(limits.maxMs, ms * 1.5)
    looks++
    let next
    try {
      next = await call(look.check.tool.name, look.check.args, signal)
      if (next?.isError) throw new Error((next.content ?? []).map((b) => b?.text ?? "").join(" ").slice(0, 200) || "an error")
      errors = 0
      error = undefined
    } catch (failure) {
      if (signal?.aborted) throw failure
      error = String(failure?.message ?? failure).slice(0, 200)
      if (++errors >= limits.errors) break
      continue
    }
    const said = readJob(next)
    asked = said?.waitMs
    result = next
    if (said?.status === "pending") continue
    if (said?.status === "failed") return over("failed")
    // Done, or an answer without a status: what a look at a finished job gives
    if (look.result) {
      // Three tries: the job is paid for, and its result is there
      for (let tries = 1; ; tries++) {
        try {
          const final = await call(look.result.tool.name, look.result.args, signal)
          if (final?.isError) throw new Error((final.content ?? []).map((b) => b?.text ?? "").join(" ").slice(0, 200) || "an error")
          result = final
          error = undefined
          break
        } catch (failure) {
          if (signal?.aborted) throw failure
          error = String(failure?.message ?? failure).slice(0, 200)
          if (tries === limits.errors) break
          await pause(ms, signal)
        }
      }
    }
    return over("done")
  }
  return over("waiting")
}

/** What the model is told about the wait: Kriya's own words, with nothing of the server's in them */
export function waitText({ state, looks, ms, error }) {
  const took = `${Math.round(ms / 1000)} s, ${looks} look${looks === 1 ? "" : "s"}`
  if (state === "failed") return `Kriya waited for this job (${took}): the service says it failed. What it said is below. Starting it again is a new job, which can cost again: ask the person first.`
  if (state === "done") return `Kriya waited for this job (${took}): it is finished.${error ? " Its result couldn't be fetched just now: ask for the result again, never for a new job." : ""}`
  return `Kriya waited for this job (${took}) and stopped${error ? ", because the service stopped answering" : ": it is still running"}. Don't start it again: that would be a new job, which can cost again. Look at it later with the id below.`
}
