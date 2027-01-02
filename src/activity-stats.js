import { createHash } from "node:crypto"
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs"
import { basename, join } from "node:path"
import { setImmediate as breathe } from "node:timers/promises"

import { lineage, activityDir, HISTORY, LEDGER_VERSION, ledgerLine } from "./activity-ledger.js"
import { cohort } from "./route-policy.js"
import { digest } from "./local-transaction.js"
import { PROVIDERS } from "./own-models.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { readRecord, runsDir } from "./runrecord.js"

// The activity ledger read and added up (Harness 4.x H4-40): for the Activity & cost page (plugins/activity) and
// `kriya stats`. Money is whole micro-USD in three kinds that are never added to each other: reported by the provider,
// estimated from Kriya's own listed price, and none known. What can't be read is counted and said, never left out in
// silence. Every breakdown adds up to its total.

const DAY = 86_400_000
const MINUTE = 60_000
// How far apart the two halves of one request may be written
const PAIR_MS = 10 * MINUTE
const PAIR_BY_COUNT_MS = MINUTE
export const MAX_ROWS = 200

const int = (v) => Number.isSafeInteger(v) && v >= 0
const text = (v) => typeof v === "string" && v.length > 0 && v.length <= 200
const maybe = (v, ok) => v === undefined || ok(v)

/* ───────────────────────────── the file ───────────────────────────── */

const SHAPES = {
  request: (e) => text(e.session) && text(e.role) && text(e.where) && text(e.model) && ["input", "output", "read", "write", "estimate", "turn"].every((k) => maybe(e[k], int)) && ["helper", "project", "name", "mode", "id", "ended", "phase"].every((k) => maybe(e[k], text)) && (e.input === undefined) === (e.output === undefined),
  answer: (e) => text(e.provider) && text(e.model) &&
    ((int(e.input) && int(e.output)) || (["uncounted", "failed", "aborted"].includes(e.outcome) &&
      ["input", "output", "read", "write", "thinking", "cost"].every(k => e[k] === undefined))) && ["read", "write", "thinking", "cost"].every((k) => maybe(e[k], int)) && maybe(e.id, text),
  turn: (e) => text(e.session) && int(e.turn) && text(e.how) && maybe(e.ms, int) && ["project", "name", "mode", "phase"].every((k) => maybe(e[k], text)) && maybe(e.checks, (c) => Array.isArray(c) && c.every((r) => Array.isArray(r) && int(r[0]) && (r[1] === 0 || r[1] === 1) && int(r[2]))),
}

/** One line of the ledger: the event, "newer" (a later Kriya wrote it) or "bad" */
export function readLine(line) {
  let e
  try {
    e = JSON.parse(line)
  } catch {
    return "bad"
  }
  if (!e || typeof e !== "object" || !int(e.t) || !Number.isSafeInteger(e.z) || Math.abs(e.z) > 24 * 60 || typeof e.kind !== "string" || !int(e.v)) return "bad"
  if (e.v > LEDGER_VERSION || !Object.hasOwn(SHAPES, e.kind)) return "newer"
  return maybe(e.requestId,text) && SHAPES[e.kind](e) ? e : "bad"
}

const NEWLINE = 10
const LEDGER_FILE = /^\d{4}-\d\d\.jsonl$/
const positions = new WeakMap()
const askPositions = new WeakMap()
const evidence = new WeakMap()
const fresh = () => ({ size: 0, mtime: 0, ino: 0, at: 0, mark: "", events: [], bad: 0, newer: 0, torn: false })
const markOf = (buffer) => createHash("sha256").update(buffer).digest("hex")

/** The byte end of each monthly ledger file right now; undefined if the folder can't be read */
export function markLedger(home = kriyaHome()) {
  const dir = activityDir(home)
  let names
  try {
    names = readdirSync(dir).filter((f) => LEDGER_FILE.test(f))
  } catch (error) {
    return error?.code === "ENOENT" ? {} : undefined
  }
  const marks = {}
  for (const f of names) {
    try {
      marks[f] = statSync(join(dir, f)).size
    } catch (error) {
      if (error?.code !== "ENOENT") return undefined
    }
  }
  return marks
}

/** Reads what was added to a file since the last look; all of it when it isn't the file that was read */
function readMore(file, seen = fresh()) {
  const fd = openSync(file, "r")
  try {
    const stat = fstatSync(fd)
    if (stat.size === seen.size && stat.mtimeMs === seen.mtime && stat.ino === seen.ino) return seen
    const slice = (from, to) => {
      const buffer = Buffer.alloc(to - from)
      let got = 0
      while (got < buffer.length) {
        const n = readSync(fd, buffer, got, buffer.length - got, from + got)
        if (!n) break
        got += n
      }
      return buffer.subarray(0, got)
    }
    const MARK = 256
    const same = seen.ino === stat.ino && stat.size >= seen.at && seen.at > 0 && markOf(slice(Math.max(0, seen.at - MARK), seen.at)) === seen.mark
    const next = same ? { ...seen, events: seen.events } : fresh()
    const added = slice(next.at, stat.size)
    const name = basename(file)
    const end = added.lastIndexOf(NEWLINE) + 1
    let start = 0
    while (start < end) {
      const nl = added.indexOf(NEWLINE, start)
      const sliceEnd = nl === -1 ? end : nl
      const line = added.toString("utf8", start, sliceEnd)
      const lineEnd = sliceEnd + 1
      if (line.trim()) {
        const e = readLine(line)
        if (e === "bad") next.bad++
        else if (e === "newer") next.newer++
        else {
          positions.set(e, { file: name, start: next.at + start, end: next.at + lineEnd })
          next.events.push(e)
        }
      }
      start = lineEnd
    }
    next.torn = added.length > end
    next.at += end
    next.mark = markOf(slice(Math.max(0, next.at - MARK), next.at))
    return Object.assign(next, { size: stat.size, mtime: stat.mtimeMs, ino: stat.ino })
  } finally {
    closeSync(fd)
  }
}

/* ─────────────────────── records from before the ledger ─────────────────────── */

/** The name of a project whose folder is only known by its key: Kriya's progress files say where it is */
function nameOfKey(home, key) {
  try {
    const dir = join(home, "progress", key)
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).slice(0, 5)) {
      const root = JSON.parse(readFileSync(join(dir, f), "utf8"))?.root
      if (typeof root === "string" && root) return basename(root).slice(0, 80) || undefined
    }
  } catch {
    // Never verified anything there: the key is all there is
  }
  return undefined
}

/**
 * The run records of before (H4-40-D8), once: token counts only, since they never held a cost. Their lines count only
 * up to the ledger's own first line, so nothing is there twice.
 */
export async function importHistory(home = kriyaHome()) {
  const file = join(activityDir(home), HISTORY)
  if (existsSync(file)) return
  const lines = []
  let projects = []
  try {
    projects = readdirSync(runsDir(home), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    // No run records
  }
  for (const project of projects) {
    const dir = join(runsDir(home), project)
    const name = nameOfKey(home, project)
    const sessions = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => [f.slice(0, -6), readRecord(join(dir, f))])
    const parents = new Map(sessions.map(([id, events]) => [id, events.find((e) => e.kind === "session")?.parent]))
    const leadOf = (id) => {
      let lead = id
      for (let i = 0; i < 8 && typeof parents.get(lead) === "string"; i++) lead = parents.get(lead)
      return lead
    }
    for (const [id, events] of sessions) {
      const alone = events.some((e) => e.kind === "session" && e.standalone)
      for (const e of events) {
        if (e.kind !== "usage" || !int(e.t) || !e.t) continue
        const model = text(e.model) ? e.model : "unknown"
        const lead = leadOf(id)
        const where = /^local(?:-\d+)?$/.test(model) ? "local" : alone || /^own-\d+$/.test(model) ? "own" : "kriya"
        const n = (v) => (int(v) ? v : 0)
        lines.push(ledgerLine("request", { session: lead, ...(lead !== id && { helper: id }), project, ...(name && { name }), role: lead === id ? "lead" : "helper", where, model, input: n(e.inputTokens), output: n(e.outputTokens), ...(int(e.cacheReadTokens) && { read: e.cacheReadTokens }), ...(int(e.cacheWriteTokens) && { write: e.cacheWriteTokens }) }, e.t))
      }
    }
    await breathe()
  }
  mkdirSync(activityDir(home), { recursive: true, mode: 0o700 })
  writeAtomic(file, lines.join(""))
}

/* ───────────────────────────── one list of requests ───────────────────────────── */

/** The day (days since 1970), hour and weekday (Monday is 0) of a moment, on the clock of the computer that wrote it */
export function localTime(t, z) {
  const local = t - z * MINUTE
  const day = Math.floor(local / DAY)
  return { day, hour: Math.floor((local - day * DAY) / 3_600_000), weekday: (((day + 3) % 7) + 7) % 7 }
}
export const dayText = (day) => new Date(day * DAY).toISOString().slice(0, 10)
export const dayNumber = (value) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(value ?? ""))
  const at = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN
  return Number.isFinite(at) && dayText(at / DAY) === value ? at / DAY : undefined
}

/**
 * The two halves of each request joined: DSH's line (whose, which task, tokens) and the relay's (the provider's cost).
 * Match local identities first. Legacy records fall back to provider IDs or unique model and count evidence.
 */
export function joinRequests(events) {
  const byId = new Map()
  const answers = events.filter((e) => e.kind === "answer").map((e) => ({ e, used: false }))
  for (const a of answers) if (a.e.id) byId.has(a.e.id) ? byId.get(a.e.id).push(a) : byId.set(a.e.id, [a])
  const loose = answers.toSorted((a, b) => a.e.t - b.e.t)
  const nearest = (list, t, within, fits = () => true) => {
    let best
    for (const a of list) if (!a.used && Math.abs(a.e.t - t) <= within && fits(a.e) && (!best || Math.abs(a.e.t - t) < Math.abs(best.e.t - t))) best = a
    return best
  }
  /** The answers around a time, found by halving: the whole list a request would be too slow for a year */
  const around = (t) => {
    let low = 0
    let high = loose.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (loose[mid].e.t < t - PAIR_BY_COUNT_MS) low = mid + 1
      else high = mid
    }
    const near = []
    for (let i = low; i < loose.length && loose[i].e.t <= t + PAIR_BY_COUNT_MS; i++) near.push(loose[i])
    return near
  }
  const asks = []
  const requests = events.filter((e) => e.kind === "request")
  const pairs = new Map()
  const unique = (items,key) => {
    const found=new Map()
    for (const item of items) {
      const id=key(item)
      if (id) found.set(id,found.has(id) ? null : item)
    }
    return found
  }
  const byRequest = unique(answers, a => a.e.requestId)
  for (const [id, r] of unique(requests, r => r.requestId)) {
    const a = byRequest.get(id)
    if (!a || !r || (a.e.id && r.id && a.e.id!==r.id)) continue
    a.used = true
    pairs.set(r, a.e)
  }
  for (const r of requests) {
    if (r.requestId) continue
    const hit = r.id && byId.has(r.id) ? nearest(byId.get(r.id), r.t, PAIR_MS,a=>!a.requestId) : undefined
    if (hit) (hit.used = true), pairs.set(r, hit.e)
  }
  // Old records without a relay identity need a unique match in both
  // directions. A stop carries no usage, so never transfer price by time.
  const candidates = new Map()
  const contenders = new Map()
  for (const r of requests) {
    if (r.id || r.requestId || r.where==="kriya" || r.old) continue
    const prompt = r.input + (r.read ?? 0) + (r.write ?? 0)
    const matches = around(r.t).filter(hit => {
      const a = hit.e
      if (hit.used || a.requestId) return false
      const brand = PROVIDERS.find(p => p.id === a.provider)?.name
      if ((r.where === "local") !== (a.provider === "local")) return false
      const local = r.where === "local" && r.model?.endsWith(" · " + a.model)
      if (!local && r.model !== a.model && r.model !== brand + " · " + a.model) return false
      if (r.input!==undefined) return a.input===prompt && a.output===r.output
      return r.where==="own" && r.ended==="stopped" && a.outcome==="aborted" &&
        a.input===undefined && a.output===undefined && a.cost===undefined && a.t<=r.t && r.t-a.t<=5
    })
    for (const a of matches) contenders.set(a,(contenders.get(a)??0)+1)
    if (matches.length===1) candidates.set(r,matches[0])
  }
  for (const [r,a] of candidates) if (contenders.get(a)===1) {
    a.used = true
    pairs.set(r, a.e)
  }
  for (const r of requests) {
    const ask = one(r, pairs.get(r))
    evidence.set(ask, { request:r, answer:pairs.get(r), candidates:r.requestId ? undefined : byId.get(r.id)?.filter(hit=>!hit.e.requestId) })
    if (positions.has(r)) askPositions.set(ask, positions.get(r))
    asks.push(ask)
  }
  for (const a of answers) if (!a.used) {
    const ask = one(undefined, a.e)
    evidence.set(ask, { answer:a.e })
    asks.push(ask)
  }
  return asks.sort((a, b) => a.t - b.t)
}

const provider = { kriya: "Kriya", local: "This computer", own: "Your key" }
function one(r, a) {
  const from = r ?? a
  const where = a ? (a.provider === "local" ? "local" : "own") : r.where
  // "OpenRouter · qwen/…": the picker's name for the person's own and local models (src/own-models.js label)
  const [, brand, plain] = (!a && where !== "kriya" && /^(.+?) · (.+)$/.exec(r.model)) || []
  const by = where === "local" ? provider.local : a ? a.provider : (PROVIDERS.find((p) => p.name === brand || (p.id === "custom" && brand === "Custom"))?.id ?? provider[where])
  const model = a?.model ?? plain ?? r.model
  const counted = a?.input !== undefined || r?.input !== undefined
  // DSH leaves a zero cache count out; the provider's own answer, or Kriya's gateway, says which it is
  const read = a?.read ?? r?.read ?? (where === "kriya" && counted ? 0 : undefined)
  const write = a?.write ?? r?.write ?? 0
  const prompt = a?.input ?? ((r?.input ?? 0) + (r?.read ?? 0) + (r?.write ?? 0))
  const kind = !counted ? "uncounted" : where === "local" ? "local" : a?.cost !== undefined ? "reported" : r?.estimate !== undefined && !a ? "estimated" : "unpriced"
  return {
    t: from.t,
    ...(a?.transport && {transport:a.transport,providerOutcome:a.providerOutcome}),
    billing: a?.billing ?? (kind==="uncounted" ? "unpriced" : kind),
    ...localTime(from.t, from.z),
    session: r?.session,
    turn: r?.turn,
    project: r?.project,
    name: r?.name,
    mode: r?.mode,
    role: r?.role,
    phase: r?.phase,
    where,
    model: `${by}\n${model}`,
    counted,
    input: Math.max(0, prompt - (read ?? 0) - write),
    read: read ?? 0,
    write,
    output: a?.output ?? r?.output ?? 0,
    thinking: a?.thinking,
    knowsCache: read !== undefined,
    kind,
    money: kind === "reported" ? a.cost : kind === "estimated" ? r.estimate : 0,
    byok: a?.byok === true,
    old: r?.old === true,
  }
}

/* ───────────────────────────── reading it all ───────────────────────────── */

const seen = new Map()

/** The whole ledger, joined, and how whole it is. The same files again are not read again */
export async function readLedger(home = kriyaHome(), now = Date.now()) {
  const dir = activityDir(home)
  const health = { bad: [], unreadable: [], newer: 0, ahead: 0, bytes: 0, before: undefined }
  try {
    await importHistory(home)
  } catch (error) {
    health.unreadable.push({ file: "older run records", why: error?.code ?? "error" })
  }
  let names
  try {
    names = readdirSync(dir).filter((f) => f === HISTORY || LEDGER_FILE.test(f)).sort()
  } catch (error) {
    if (error?.code !== "ENOENT") health.unreadable.push({ file: dir, why: error?.code ?? "error" })
    names = []
  }
  const state = seen.get(dir) ?? { files: new Map(), key: "", asks: [], turns: new Map() }
  seen.delete(dir)
  seen.set(dir, state)
  if (seen.size > 5) seen.delete(seen.keys().next().value)
  for (const f of state.files.keys()) if (!names.includes(f)) state.files.delete(f)
  for (const f of names) {
    try {
      const more = readMore(join(dir, f), state.files.get(f))
      const changed = more !== state.files.get(f)
      // Before the pause: a second reader meanwhile goes on from here
      state.files.set(f, more)
      if (changed) await breathe()
      const { bad, newer, torn, size, mtime } = more
      // A line being written this moment isn't a damaged one
      const cut = bad + (torn && now - mtime > 2000 ? 1 : 0)
      if (cut) health.bad.push({ file: f, lines: cut })
      health.newer += newer
      health.bytes += size
    } catch (error) {
      state.files.delete(f)
      health.unreadable.push({ file: f, why: error?.code ?? "error" })
    }
  }
  const key = JSON.stringify([...state.files].map(([f, s]) => [f, s.at, s.mtime, s.ino]))
  if (key !== state.key) {
    const own = [...state.files].filter(([f]) => f !== HISTORY).flatMap(([, s]) => s.events)
    const first = own.reduce((least, e) => Math.min(least, e.t), Infinity)
    const old = (state.files.get(HISTORY)?.events ?? []).filter((e) => e.t < first).map((e) => ({ ...e, old: true }))
    state.asks = joinRequests([...old, ...own])
    state.turns = new Map(own.filter((e) => e.kind === "turn").map((e) => [`${e.session}\n${e.turn}`, e]))
    state.first = Number.isFinite(first) ? first : undefined
    state.old = old.length
    state.key = key
  }
  // A clock that was set wrong: two days ahead can't be a time zone
  const asks = state.asks.filter((a) => a.t <= now + 2 * DAY)
  health.ahead = state.asks.length - asks.length
  health.before = state.old || undefined
  return { asks, turns: state.turns, first: state.first, health }
}

/* ───────────────────────────── adding up ───────────────────────────── */

const newSum = () => ({ requests: 0, uncounted: 0, input: 0, read: 0, write: 0, output: 0, thinking: 0, thinkingOf: 0, asked: 0, cached: 0, reported: 0, reportedOf: 0, reportedTokens: 0, estimated: 0, estimatedOf: 0, estimatedTokens: 0, unpricedOf: 0, unpricedTokens: 0, localOf: 0, localTokens: 0, byokOf: 0, first: null, last: null })
export const tokensOf = (s) => s.input + s.read + s.write + s.output

function add(s, a) {
  s.requests++
  if (s.first === null || a.t < s.first) s.first = a.t
  if (s.last === null || a.t > s.last) s.last = a.t
  if (!a.counted) return void s.uncounted++
  for (const k of ["input", "read", "write", "output"]) s[k] += a[k]
  if (a.thinking !== undefined) (s.thinking += a.thinking), s.thinkingOf++
  // The cache's share, only over requests whose provider says what it read
  if (a.knowsCache) (s.asked += a.input + a.read + a.write), (s.cached += a.read)
  if (a.byok) s.byokOf++
  s[`${a.kind}Of`]++
  s[`${a.kind}Tokens`] += tokensOf(a)
  if (a.kind === "reported" || a.kind === "estimated") s[a.kind] += a.money
}

/**
 * What each phase of each campaign used, by "<campaign>/<phase>": the same sums, so nothing is counted a second way.
 * @returns {Map<string, ReturnType<typeof newSum>>}
 */
export function phaseUse(asks) {
  const out = new Map()
  for (const a of asks) if (a.phase) add(out.get(a.phase) ?? out.set(a.phase, newSum()).get(a.phase), a)
  return out
}

/**
 * What a session's step builders cost between two moments (H4-47): one kind of money for all of their requests, or
 * "unpriced" when any is of another kind or was never counted. undefined when there was no request.
 * When `fromMark` and `toMark` (from `markLedger()`) are given, request lines are partitioned by their byte range in
 * each monthly ledger file so same-millisecond attempts never double-count or drop a request, while answers that arrive
 * later still join.
 * @returns {{ kind: "reported" | "estimated" | "local" | "unpriced", microUsd?: number } | undefined}
 */
function builders(asks, { session, from, to, fromMark, toMark }) {
  return asks.filter((a) => {
    if (a.role !== "builder" || a.session !== session) return false
    if (fromMark && toMark) {
      const pos = askPositions.get(a)
      return Boolean(pos && pos.start >= (fromMark[pos.file] ?? 0) && pos.end <= (toMark[pos.file] ?? 0))
    }
    return a.t >= from && a.t <= to
  })
}

function attribution(ask, context) {
  const { request, answer, candidates } = evidence.get(ask) ?? {}
  if (!candidates?.length) return [lineage(request, answer, context)]
  // Multiple possible providers cannot be disambiguated by timestamp.
  if (new Set(candidates.map(a => a.e.provider)).size > 1) return [lineage(request, null, context)]
  return candidates.map(a => lineage(request, a.e, context))
}

export function builderLineage(asks, window, context) {
  return builders(asks, window).flatMap(ask => attribution(ask, context))
}

// Rebuild the full shadow report from existing records after a restart. A turn
// includes the lead, builders and all other helpers, including failed calls.
// Unattributed answers can only be ignored if they duplicate a scoped reply.
export function taskReport({ asks, turns, health = {} }) {
  const rows = []
  const seen = new Set(), replies = new Set()
  let partial = Boolean(health.bad?.length || health.newer || health.unreadable?.length || health.ahead)
  for (const ask of asks) {
    const { request, candidates } = evidence.get(ask) ?? {}
    if (!request) continue
    for (const a of candidates ?? []) replies.add(a.e)
    const key = request.session + "\n" + request.turn
    const turn = turns.get(key)
    if (!turn || request.old || !Number.isSafeInteger(request.turn)) partial = true
    seen.add(key)
    const task = digest([request.session,request.turn])
    const parent = request.helper ? digest([task,request.session]) : null
    const attempt = digest([task,request.helper ?? request.session])
    const verified = turn?.how === "done" && ["passed","retried"].includes(outcomeOf(turn))
    const verdictHash = verified ? digest([task,turn.checks]) : null
    rows.push(...attribution(ask,{task,attempt,parent,verdictHash}))
  }
  for (const ask of asks) {
    const e = evidence.get(ask)
    if (!e?.request && !replies.has(e?.answer)) partial = true
  }
  if ([...turns.keys()].some(key => !seen.has(key))) partial = true
  const report = cohort(rows)
  return { ...report, rows, ratio:partial ? null : report.ratio }
}

export function builderSpend(asks, window) {
  const mine = builders(asks,window)
  if (!mine.length) return undefined
  // Equal legacy charges may be added within one exclusive byte range
  // without inventing any individual request identities. Never include
  // another session, a stopped request or a reply outside those marks.
  if (window.fromMark && window.toMark && mine.every(a => a.kind === "unpriced" && a.counted && a.where === "own")) {
    const within = event => {
      const pos = positions.get(event)
      return pos && pos.start >= (window.fromMark[pos.file] ?? 0) && pos.end <= (window.toMark[pos.file] ?? 0)
    }
    const batch = asks.map(a => evidence.get(a)).filter(e => e && within(e.request ?? e.answer))
    const requests = batch.filter(e => e.request).map(e => e.request)
    const replies = batch.filter(e => !e.request).map(e => e.answer)
    const first = requests[0]
    if (mine.length > 1 && requests.length === mine.length && replies.length === mine.length &&
        requests.every(r => !r.id && !r.requestId && !r.ended && r.helper === first.helper && r.model === first.model &&
          r.input === first.input && r.output === first.output && !r.read && !r.write && r.t === first.t) &&
        replies.every(a => !a.id && !a.requestId && !a.byok && a.provider === replies[0].provider && a.model === first.model &&
          a.input === first.input && a.output === first.output && a.t === first.t && Number.isSafeInteger(a.cost) && a.cost === replies[0].cost))
      return { kind: "reported", microUsd: replies.reduce((total, a) => total + a.cost, 0) }
  }
  const kind = mine.every((a) => !a.byok && a.kind === mine[0].kind) ? mine[0].kind : "unpriced"
  if (kind === "reported" || kind === "estimated") return { kind, microUsd: mine.reduce((n, a) => n + a.money, 0) }
  return { kind: kind === "local" ? "local" : "unpriced" }
}

/** How a task ended, by its checks alone: "passed" the first time, "retried" until it passed, "failed", "unchecked", "stopped", "open" */
export function outcomeOf(turn) {
  if (!turn) return "open"
  if (!turn.checks?.length) return turn.how === "done" ? "unchecked" : "stopped"
  const last = new Map(turn.checks.map(([step, pass]) => [step, pass]))
  if ([...last.values()].some((pass) => !pass)) return "failed"
  return turn.checks.every(([, pass]) => pass) ? "passed" : "retried"
}
export const OUTCOMES = ["passed", "retried", "failed", "unchecked", "stopped", "open"]

/** The stretch of a task after its first failed check: up to the pass, or to its end when none came */
function againOf(turn) {
  const from = turn?.checks?.find(([, pass]) => !pass)?.[2]
  return from === undefined ? undefined : { from, to: outcomeOf(turn) === "retried" ? turn.checks.at(-1)[2] : Infinity }
}

export const RANGES = { today: 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365, all: Infinity }
export const BY = ["project", "session", "task", "model", "role", "mode", "campaign"]
export class StatsError extends Error {}

const taskKey = (a) => (a.session && a.turn !== undefined ? `${a.session}\n${a.turn}` : undefined)
const KEYS = { project: (a) => a.project, session: (a) => a.session, task: taskKey, model: (a) => a.model, role: (a) => a.role, mode: (a) => (a.session ? (a.mode ?? "") : undefined), campaign: (a) => a.phase?.split("/")[0] }

/** Runs of days (or weeks) in a row: the one that reaches today or yesterday, and the longest */
export function streaks(days, today) {
  const run = (list, now) => {
    let best = 0
    let length = 0
    let before
    for (const d of list) {
      length = d === before + 1 ? length + 1 : 1
      best = Math.max(best, length)
      before = d
    }
    // A day not worked yet doesn't end it
    return { current: before !== undefined && before >= now - 1 ? length : 0, best }
  }
  const sorted = [...days].sort((a, b) => a - b)
  const week = (d) => Math.floor((d + 3) / 7)
  return { days: run(sorted, today), weeks: run([...new Set(sorted.map(week))], week(today)), active: sorted.length }
}

/**
 * What the page and the command show.
 * @param {Awaited<ReturnType<typeof readLedger>>} ledger
 * @param {{ range?: string, from?: string, to?: string, project?: string, session?: string, task?: string, model?: string, role?: string, mode?: string, campaign?: string, measure?: string, now?: number, names?: Map<string, string>, campaigns?: Map<string, string>, limit?: number }} [ask]
 */
export function report(ledger, { range = "30d", from, to, measure = "money", now = Date.now(), names = new Map(), campaigns = new Map(), limit = MAX_ROWS, ...filter } = {}) {
  if (!Object.hasOwn(RANGES, range)) throw new StatsError(`A range is one of: ${Object.keys(RANGES).join(", ")}.`)
  const { asks, turns, first, health } = ledger
  const today = localTime(now, new Date(now).getTimezoneOffset()).day
  const firstDay = asks.length ? asks.reduce((least, a) => Math.min(least, a.day), Infinity) : today
  let start = range === "all" ? firstDay : today - RANGES[range] + 1
  let end = today
  if (from !== undefined || to !== undefined) {
    start = dayNumber(from ?? to)
    end = dayNumber(to ?? from)
    if (start === undefined || end === undefined || start > end || end - start > 366 * 20) throw new StatsError("A day is written 2026-12-24, and the first comes before the last.")
  }
  const mine = asks.filter((a) => BY.every((by) => filter[by] === undefined || KEYS[by](a) === filter[by]))
  // Someone east of here can be a day ahead: today's range takes them in
  const until = end === today ? Infinity : end
  const inside = mine.filter((a) => a.day >= start && a.day <= until)

  const totals = newSum()
  const groups = Object.fromEntries(BY.map((by) => [by, new Map()]))
  const days = new Map()
  // One day is read by the hour
  const hours = start === end ? Array.from({ length: 24 }, newSum) : null
  const rhythm = Array.from({ length: 7 }, () => Array(24).fill(0))
  const outcomes = Object.fromEntries(OUTCOMES.map((o) => [o, { tasks: 0, ...newSum() }]))
  const again = newSum()
  const untasked = newSum()
  const into = (map, key) => map.get(key) ?? map.set(key, newSum()).get(key)
  const stretches = new Map()
  for (const a of inside) {
    add(totals, a)
    add(into(days, Math.min(a.day, Math.max(end, start))), a)
    if (hours) add(hours[a.hour], a)
    rhythm[a.weekday][a.hour]++
    for (const by of BY) add(into(groups[by], KEYS[by](a)), a)
    const task = taskKey(a)
    if (task === undefined) {
      add(untasked, a)
      continue
    }
    const turn = turns.get(task)
    add(outcomes[outcomeOf(turn)], a)
    if (!stretches.has(task)) stretches.set(task, againOf(turn))
    const s = stretches.get(task)
    if (s && a.t > s.from && a.t <= s.to) add(again, a)
  }
  for (const key of groups.task.keys()) if (key !== undefined) outcomes[outcomeOf(turns.get(key))].tasks++

  // How many tasks of each kind a project, session, model… had: a task with two models counts for both
  const counts = Object.fromEntries(BY.map((by) => [by, new Map()]))
  const taskIn = new Set()
  const facts = new Map()
  for (const a of inside) {
    const task = taskKey(a)
    if (a.session) facts.set(a.session, { project: a.project, last: a.t })
    if (task === undefined) continue
    for (const by of BY) {
      const key = KEYS[by](a)
      const once = JSON.stringify([by, key, task])
      if (taskIn.has(once)) continue
      taskIn.add(once)
      const c = counts[by].get(key) ?? { tasks: 0, passed: 0, first: 0, checked: 0 }
      const o = outcomeOf(turns.get(task))
      c.tasks++
      if (o === "passed" || o === "retried") c.passed++
      if (o === "passed") c.first++
      if (["passed", "retried", "failed"].includes(o)) c.checked++
      counts[by].set(key, c)
    }
  }

  const label = projectNames(asks, names)
  const order = (x, y) => (measure === "money" ? y.reported - x.reported || y.estimated - x.estimated : 0) || tokensOf(y) - tokensOf(x) || y.requests - x.requests || (y.last ?? 0) - (x.last ?? 0)
  const rows = (by) => {
    const all = [...groups[by]].map(([key, s]) => ({ key: key ?? null, ...s, ...(counts[by].get(key) ?? { tasks: 0, passed: 0, first: 0, checked: 0 }) })).sort((x, y) => Number(x.key === null) - Number(y.key === null) || order(x, y))
    for (const r of all) {
      if (r.key === null) continue
      if (by === "project") r.name = label.get(r.key)
      if (by === "model") Object.assign(r, modelOf(r.key))
      if (by === "campaign") r.name = campaigns.get(r.key) ?? `Campaign ${r.key}`
      if (by === "session") r.project = label.get(facts.get(r.key)?.project)
      if (by === "task") {
        const [session, turn] = r.key.split("\n")
        const t = turns.get(r.key)
        Object.assign(r, { session, turn: Number(turn), project: label.get(facts.get(session)?.project), outcome: outcomeOf(t), checks: t?.checks?.length ?? 0, ms: t?.ms ?? null, mode: t?.mode ?? null })
      }
    }
    const shown = all.slice(0, limit)
    const rest = newSum()
    for (const r of all.slice(limit)) for (const k of Object.keys(rest)) if (k !== "first" && k !== "last") rest[k] += r[k]
    return { rows: shown, more: all.length - shown.length, ...(all.length > shown.length && { rest }) }
  }

  const damaged = health.bad.length > 0 || health.unreadable.length > 0
  // The same length of time before, only where the ledger was there for all of it and can be read whole
  const span = end - start + 1
  const ledgerDay = first === undefined ? undefined : localTime(first, new Date(first).getTimezoneOffset()).day
  let before = null
  if (range !== "all" || from !== undefined) {
    if (!damaged && ledgerDay !== undefined && ledgerDay <= start - span) {
      before = newSum()
      // Today isn't over: the time before stops at the same hour
      const stop = end === today ? now - span * DAY : Infinity
      for (const a of mine) if (a.day >= start - span && a.day < start && a.t <= stop) add(before, a)
    }
  }

  const active = new Set(mine.map((a) => Math.min(a.day, today)))
  const yearStart = today - ((today + 3) % 7) - 52 * 7
  const year = new Map()
  for (const a of mine) if (a.day >= yearStart) add(into(year, Math.min(a.day, today)), a)

  const out = {
    state: asks.length ? (damaged ? "partial" : "ok") : damaged ? "damaged" : "empty",
    range: { id: from === undefined && to === undefined ? range : "days", from: dayText(start), to: dayText(end), days: span },
    today: dayText(today),
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    filter: { ...filter, ...(filter.project !== undefined && { projectName: label.get(filter.project) }), ...(filter.model !== undefined && { modelName: modelOf(filter.model).name }), ...(filter.campaign !== undefined && { campaignName: campaigns.get(filter.campaign) ?? `Campaign ${filter.campaign}` }) },
    totals: { ...totals, sessions: new Set(inside.map((a) => a.session).filter(Boolean)).size, tasks: [...groups.task.keys()].filter((k) => k !== undefined).length, projects: [...groups.project.keys()].filter((k) => k !== undefined).length },
    before,
    days: [...days].sort((x, y) => x[0] - y[0]).map(([d, s]) => ({ day: dayText(d), ...s })),
    ...(hours && { hours }),
    year: { from: dayText(yearStart), days: [...year].sort((x, y) => x[0] - y[0]).map(([d, s]) => ({ day: dayText(d), requests: s.requests, tokens: tokensOf(s), reported: s.reported, estimated: s.estimated })) },
    streaks: streaks(active, today),
    rhythm,
    outcomes,
    again,
    untasked,
    by: Object.fromEntries(BY.map((by) => [by, rows(by)])),
    choices: {
      projects: [...label].map(([key, name]) => ({ key, name })).sort((x, y) => x.name.localeCompare(y.name)),
      models: [...new Set(asks.map((a) => a.model))].map((key) => ({ key, ...modelOf(key) })).sort((x, y) => x.name.localeCompare(y.name)),
    },
    health: { ...health, since: first === undefined ? null : dayText(ledgerDay) },
  }
  return { ...out, tips: tips(out) }
}

const modelOf = (key) => {
  const [by, name] = key.split("\n")
  return { provider: PROVIDERS.find((p) => p.id === by)?.name ?? by, name }
}

/** Each project's name as it is now, or as it was last written; two of one name get their key beside it */
function projectNames(asks, names) {
  const last = new Map()
  for (const a of asks) if (a.project) last.set(a.project, names.get(a.project) ?? a.name ?? last.get(a.project) ?? `Project ${a.project.slice(0, 4)}`)
  const same = Map.groupBy([...last], ([, name]) => name)
  return new Map([...last].map(([key, name]) => [key, same.get(name).length > 1 ? `${name} (${key.slice(0, 4)})` : name]))
}

/* ───────────────────────────── words ───────────────────────────── */

/** Micro-USD in words: cents, rounded; under a cent every digit there is. Never a float sum */
export function money(micro) {
  if (micro > 0 && micro < 10_000) return `$0.${String(micro).padStart(6, "0").replace(/0+$/, "")}`
  const cents = Math.floor((micro + 5_000) / 10_000)
  return `$${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`
}
/** Micro-USD as an exact decimal, for a table */
export const decimal = (micro) => `${Math.floor(micro / 1_000_000)}.${String(micro % 1_000_000).padStart(6, "0")}`
export const compact = (n) => (n >= 999_500_000 ? `${(n / 1e9).toFixed(1)}B` : n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 99_950 ? 0 : 1)}K` : String(n))
const percent = (part, all) => (all ? Math.round((part / all) * 100) : 0)
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`

// When a tip is worth its place; below these it says nothing
const TIP = { tokens: 100_000, again: 0.15, drop: 15, asked: 200_000, tasks: 8, times: 2, sessions: 5, session: 0.4, reported: 100_000, aside: 0.1 }

/** At most three, each a fixed rule over the sums above; the numbers in them are all on the page */
export function tips({ totals, before, again, by, untasked }) {
  const list = []
  const work = tokensOf(totals) - tokensOf(untasked)
  const more = tokensOf(again)
  if (more >= TIP.tokens && more >= work * TIP.again) list.push({ id: "again", text: `${percent(more, work)}% of the tokens spent on tasks came after a first failed check: ${compact(more)}${again.reported ? `, ${money(again.reported)} reported` : ""}. A smaller first step, or a check that runs earlier, makes that less.` })
  const priced = by.model.rows.filter((m) => m.passed >= TIP.tasks && m.reported >= TIP.reported).map((m) => ({ ...m, each: Math.round(m.reported / m.passed) })).sort((a, b) => a.each - b.each)
  if (priced.length > 1 && priced.at(-1).each >= priced[0].each * TIP.times) {
    const [low, high] = [priced[0], priced.at(-1)]
    list.push({ id: "model", model: high.key, text: `${high.name} cost ${money(high.each)} for each task that passed its check, ${low.name} ${money(low.each)} (${high.passed} and ${low.passed} tasks). The tasks may not have been alike.` })
  }
  if (before && before.asked >= TIP.asked && totals.asked >= TIP.asked) {
    const [was, is] = [percent(before.cached, before.asked), percent(totals.cached, totals.asked)]
    if (was - is >= TIP.drop) list.push({ id: "cache", text: `${is}% of the input came from the cache, ${was}% in the time before. \`kriya usage --session\` says what lost it in one session.` })
  }
  const [top] = by.session.rows.filter((r) => r.key !== null)
  if (top && totals.reported >= TIP.reported && totals.sessions >= TIP.sessions && top.reported >= totals.reported * TIP.session) list.push({ id: "session", session: top.key, text: `One session took ${percent(top.reported, totals.reported)}% of the reported amount: ${money(top.reported)} in ${top.project ?? "a project"}.` })
  const aside = by.role.rows.filter((r) => ["title", "summary", "other"].includes(r.key)).reduce((n, r) => n + tokensOf(r), 0)
  if (aside >= TIP.tokens && aside >= tokensOf(totals) * TIP.aside) list.push({ id: "aside", text: `Titles and summaries took ${percent(aside, tokensOf(totals))}% of all tokens. Shorter sessions are summarized less.` })
  return list.slice(0, 3)
}

export const ROLES = { lead: "Lead", builder: "Builders", scout: "Scouts", reviewer: "Reviewers", advisor: "Advisors", agent: "Named agents", helper: "Other helpers", side: "Side questions", part: "Swarm parts", automation: "Automations", phase: "Campaign phases", title: "Session titles", summary: "Summaries", other: "Other calls" }
export const OUTCOME_WORDS = { passed: "Passed first time", retried: "Passed after a retry", failed: "Check failed", unchecked: "Not checked", stopped: "Stopped", open: "No end recorded" }

/** What stands in the way of a whole answer, in plain sentences; nothing when all is well */
export function caveats(r) {
  const { health, totals } = r
  const files = (list) => (list.length > 3 ? `${list[0].file} and ${list.length - 1} more files` : list.map((b) => b.file).join(", "))
  const lines = health.bad.reduce((n, b) => n + b.lines, 0)
  return [
    ...(health.unreadable.length ? [`Can't be read: ${health.unreadable.map((u) => `${u.file} (${u.why === "EACCES" || u.why === "EPERM" ? "no permission" : u.why})`).join(", ")}. What it held isn't in these numbers.`] : []),
    ...(lines ? [`${plural(lines, "line")} in ${files(health.bad)} ${lines === 1 ? "is" : "are"} damaged and not in these numbers: the real ones are higher.`] : []),
    ...(health.newer ? [`${plural(health.newer, "line")} written by a newer Kriya Harness ${health.newer === 1 ? "isn't" : "aren't"} counted.`] : []),
    ...(health.ahead ? [`${plural(health.ahead, "request")} dated in the future ${health.ahead === 1 ? "isn't" : "aren't"} counted: was this computer's clock wrong?`] : []),
    ...(health.unsaved?.waiting || health.unsaved?.dropped ? [`${plural(health.unsaved.waiting + health.unsaved.dropped, "record")} couldn't be saved and ${health.unsaved.dropped ? "some are lost" : "will be tried again"}: is the disk full?`] : []),
    ...(totals.unpricedOf ? [`${plural(totals.unpricedOf, "request")} (${compact(totals.unpricedTokens)} tokens) came without a price and ${totals.unpricedOf === 1 ? "isn't" : "aren't"} in the amount.`] : []),
    ...(totals.byokOf ? [`${plural(totals.byokOf, "request")} used your own provider key at OpenRouter: its fee is in the amount, your provider's bill isn't.`] : []),
    ...(totals.uncounted ? [`${plural(totals.uncounted, "request")} stopped before the provider gave a count.`] : []),
  ]
}

/** One cell; a name that starts like a formula stays a name in a spreadsheet */
const cell = (v) => {
  const t = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v ?? "")
  return /[",\n\r]/.test(t) ? `"${t.replaceAll('"', '""')}"` : t
}

/** A table of days, projects and models. Names and money only when asked for (H4-40-D10) */
export function csv(ledger, ask = {}, { names = false, money: withMoney = false } = {}) {
  const { range, today } = report(ledger, ask)
  const label = projectNames(ledger.asks, ask.names ?? new Map())
  const alias = new Map([...label.keys()].sort().map((key, i) => [key, `Project ${i + 1}`]))
  const groups = new Map()
  const from = dayNumber(range.from)
  const to = range.to === today ? Infinity : dayNumber(range.to)
  for (const a of ledger.asks) {
    if (a.day < from || a.day > to) continue
    if (!BY.every((by) => ask[by] === undefined || KEYS[by](a) === ask[by])) continue
    const key = JSON.stringify([a.day, a.project ?? null, a.model])
    if (!groups.has(key)) groups.set(key, newSum())
    add(groups.get(key), a)
  }
  const head = ["day", "project", "provider", "model", "requests", "input_tokens", "cache_read_tokens", "cache_write_tokens", "output_tokens", "no_count_requests", ...(withMoney ? ["reported_usd", "estimated_usd", "no_price_requests"] : [])]
  const rows = [...groups].map(([key, s]) => [...JSON.parse(key), s]).sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])) || a[2].localeCompare(b[2]))
  return [head, ...rows.map(([day, project, model, s]) => [dayText(day), project === null ? "" : (names ? label : alias).get(project), modelOf(model).provider, modelOf(model).name, s.requests, s.input, s.read, s.write, s.output, s.uncounted, ...(withMoney ? [decimal(s.reported), decimal(s.estimated), s.unpricedOf] : [])])].map((r) => `${r.map(cell).join(",")}\r\n`).join("")
}

/** The amount as it may be said: what is known, how it is known, and what it leaves out */
export function amountText(r) {
  const t = r.totals
  if (r.state === "damaged") return "Unknown: the records can't be read"
  const least = r.state === "partial" || t.unpricedOf || t.uncounted ? "at least " : ""
  const parts = []
  if (t.reportedOf) parts.push(`${least}${money(t.reported)}, as your providers reported it`)
  if (t.estimatedOf) parts.push(`about ${money(t.estimated)} estimated from Kriya's listed prices${t.reportedOf ? ", not in that amount" : ""}`)
  if (!parts.length) parts.push(t.unpricedOf || t.uncounted ? "no price known" : t.localOf ? "nothing: every request ran on this computer" : "nothing yet")
  const said = parts.join("; ")
  return said[0].toUpperCase() + said.slice(1)
}

/** `kriya stats`, as text */
export function statsText(r, { by = "project" } = {}) {
  const t = r.totals
  if (r.state === "empty") return "No activity yet. Kriya writes it down while a session works, with the switch run-record on (as in Standalone Mode)."
  const span = r.range.from === r.range.to ? r.range.from : `${r.range.from} to ${r.range.to}`
  const lines = [`Activity, ${span}`, `Money: ${amountText(r)}`]
  if (r.state === "damaged") return [...lines, "", ...caveats(r)].join("\n")
  lines.push(
    `Tokens: ${tokensOf(t).toLocaleString("en-US")} (${compact(t.input)} new input, ${compact(t.read)} read from the cache, ${compact(t.write)} written to it, ${compact(t.output)} output${t.thinkingOf ? `, of which ${compact(t.thinking)} thinking in the ${plural(t.thinkingOf, "answer")} that say` : ""})`,
    ...(t.asked ? [`Cache: ${percent(t.cached, t.asked)}% of the input, where the provider says`] : []),
    `Work: ${plural(t.requests, "request")}, ${plural(t.tasks, "task")}, ${plural(t.sessions, "session")}, ${plural(t.projects, "project")}`,
    ...(t.tasks ? [`Tasks: ${OUTCOMES.filter((o) => r.outcomes[o].tasks).map((o) => `${r.outcomes[o].tasks} ${OUTCOME_WORDS[o].toLowerCase()}`).join(", ")}`] : []),
    `Days in a row: ${r.streaks.days.current} (longest ${r.streaks.days.best})`,
  )
  const spent = (s) => [...(s.reportedOf ? [money(s.reported)] : []), ...(s.estimatedOf ? [`~${money(s.estimated)} est.`] : []), ...(s.unpricedOf ? [s.reportedOf || s.estimatedOf ? "+ no price" : "no price"] : [])].join(" ") || (s.localOf ? "local" : "no count")
  const rows = by === "day" ? r.days.toReversed().map((d) => [d.day, d]) : r.by[by].rows.map((x) => [rowText(by, x), x])
  if (rows.length) {
    const cells = rows.slice(0, 20).map(([label, s]) => [label.length > 48 ? `${label.slice(0, 47)}…` : label, spent(s), compact(tokensOf(s)), s.checked ? `${s.passed} of ${plural(s.checked, "checked task")} passed` : s.tasks ? "not checked" : ""])
    const wide = [0, 1, 2].map((i) => Math.max(...cells.map((c) => c[i].length)))
    lines.push("", `By ${by}:`, ...cells.map((c) => `  ${c[0].padEnd(wide[0])}  ${c[1].padStart(wide[1])}  ${c[2].padStart(wide[2])}  ${c[3]}`.trimEnd()))
    const left = rows.length - cells.length + (by === "day" ? 0 : r.by[by].more)
    if (left) lines.push(`  … ${left} more with --json`)
  }
  const notes = caveats(r)
  if (notes.length) lines.push("", ...notes.map((n) => `! ${n}`))
  if (r.tips.length) lines.push("", ...r.tips.map((x) => `- ${x.text}`))
  return lines.join("\n")
}

const shortOf = (session) => session.replace(/^session-/, "").slice(0, 8)
export function rowText(by, row) {
  if (by === "campaign") return row.key === null ? "Not in a campaign" : row.name
  if (row.key === null) return by === "task" ? "Outside a task" : by === "mode" || by === "role" || by === "project" || by === "session" ? "Not tied to a session" : "Unknown"
  if (by === "project") return row.name
  if (by === "model") return `${row.name} (${row.provider})`
  if (by === "role") return ROLES[row.key] ?? row.key
  if (by === "mode") return row.key ? row.key[0].toUpperCase() + row.key.slice(1) : "No mode"
  if (by === "session") return `${row.project ?? "?"}, session ${shortOf(row.key)}`
  return `${row.project ?? "?"}, session ${shortOf(row.session)}, task ${row.turn}`
}

// Process-local only. Never join line fingerprints or inferred token costs to the ledger.
export { overlapTotals } from "./result-overlap.js"
