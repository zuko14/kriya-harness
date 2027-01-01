import { exclusive } from "./local-transaction.js"
import { mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { visible } from "./expectations.js"
import { kriyaHome, writeAtomic } from "./paths.js"

// The person's limit on a connector that spends (Harness 4.0 H4-20): at most so many paid calls, or so much, in one
// session. It only ever refuses: every call still asks first (src/my-mcp.js mayRun), and the question says how many
// there were. Counted before the call goes out, so a call that fails, or one more at the same moment, counts too.
//
// - What a service charges is only known where its answer says so. A call that reports nothing counts as a call and
//   adds nothing to the amount, so the number of calls is the limit that always holds.
// - Amounts are whole millionths of the service's own unit (credits, dollars): never a float, never converted.

const MAX_SESSIONS = 200
const ID = /^[A-Za-z0-9._-]{1,200}$/
export const MICRO = 1_000_000

export class SpendError extends Error {}

/** A limit as the person types it: a number of calls, an amount with up to six decimals, or both */
export function parseLimit(calls, amount) {
  const given = (v) => v !== undefined && v !== null && String(v).trim() !== ""
  if (given(calls) && !/^\d{1,5}$/.test(String(calls).trim())) throw new SpendError("A number of calls is a whole number, e.g. 5.")
  const parts = given(amount) ? /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(String(amount).trim()) : undefined
  if (parts === null) throw new SpendError("An amount is a number such as 2 or 0.50, in the unit the service counts in.")
  if (!given(calls) && !parts) throw new SpendError("Give a number of calls, an amount, or both.")
  return { ...(given(calls) && { calls: Number(calls) }), ...(parts && { micros: Number(parts[1]) * MICRO + Number((parts[2] ?? "").padEnd(6, "0")) }) }
}

const fileOf = (home) => join(home, "connectors", "spend.json")
function readAll(home) {
  try {
    const all = JSON.parse(readFileSync(fileOf(home), "utf8"))
    const record = (v) => v && typeof v === "object" && !Array.isArray(v)
    const count = (n) => Number.isSafeInteger(n) && n >= 0
    if (!record(all) || !Object.values(all).every((servers) => record(servers) &&
      Object.values(servers).every((v) => record(v) && count(v.calls) && count(v.micros)))) throw new TypeError()
    return all
  } catch (error) {
    // None yet. A file that can't be read must not read as "nothing spent"
    if (error.code === "ENOENT") return {}
    throw new Error("Kriya can't read its count of paid calls (~/.kriya/connectors/spend.json), so none is made. Reconcile the original records before continuing.", { cause: error })
  }
}
function writeAll(all, home) {
  mkdirSync(dirname(fileOf(home)), { recursive: true, mode: 0o700 })
  writeAtomic(fileOf(home), `${JSON.stringify(Object.fromEntries(Object.entries(all).slice(-MAX_SESSIONS)))}\n`)
}

/** What one session has sent to one server: { calls, micros } */
export const spentOn = (session, server, home = kriyaHome()) => ({ calls: 0, micros: 0, ...readAll(home)[session]?.[server] })

/** What each session sent to one server, the one used last at the end */
export const spentPer = (server, home = kriyaHome()) => Object.entries(readAll(home)).filter(([, by]) => by?.[server]).map(([session, by]) => ({ session, calls: 0, micros: 0, ...by[server] }))

function change(session, server, home, by) {
  if (!ID.test(String(session))) throw new SpendError("Invalid session")
  const { [session]: mine = {}, ...rest } = readAll(home)
  const was = { calls: 0, micros: 0, ...mine[server] }
  // The session used last stays longest
  const calls = was.calls + (by.calls ?? 0)
  const micros = was.micros + (by.micros ?? 0)
  if (![calls,micros].every(n => Number.isSafeInteger(n) && n >= 0)) throw new SpendError("Invalid connector total")
  writeAll({ ...rest, [session]: { ...mine, [server]: { calls, micros } } }, home)
}

export const amountText = (micros) => String(micros / MICRO)

/** The tighter of two limits, each part for itself; undefined without either (H4-43 D11) */
export function tighter(a, b) {
  const least = (k) => [a?.[k], b?.[k]].filter((v) => v !== undefined).sort((x, y) => x - y)[0]
  const [calls, micros] = [least("calls"), least("micros")]
  return calls === undefined && micros === undefined ? undefined : { ...(calls !== undefined && { calls }), ...(micros !== undefined && { micros }) }
}

/** Why one more paid call may not be made, or undefined. `own`: the part of the limit that was set for this session alone */
export function overLimit(server, { calls, micros }) {
  const { limit, own } = server
  if (!limit) return undefined
  const raise = (k) => `${own?.[k] === limit[k] ? "It was set when this session was started and holds to its end; the person can start another session with another limit." : `The person can change it: kriya mcp limit ${server.id} <calls>, or the MCP page.`} Don't look for another way to make the call.`
  if (limit.calls !== undefined && calls >= limit.calls) return `This session's limit for ${server.name} is reached: ${calls} of at most ${limit.calls} paid call${limit.calls === 1 ? "" : "s"}. ${raise("calls")}`
  if (limit.micros !== undefined && micros >= limit.micros) return `This session's limit for ${server.name} is reached: it reported ${amountText(micros)} spent, of at most ${amountText(limit.micros)}. ${raise("micros")}`
  return undefined
}

/** Counts one call as made, or says why it may not be */
export function takeCall(session, server, home = kriyaHome()) {
  return exclusive(fileOf(home) + ".lock", () => {
    const why = overLimit(server, spentOn(session, server.id, home))
    if (!why) change(session, server.id, home, { calls: 1 })
    return why
  })
}

/** What the person reads in the question: "paid call 3 of at most 5 this session" */
export function spendNote(server, { calls, micros }) {
  const { limit } = server
  return `paid call ${calls + 1}${limit?.calls !== undefined ? ` of at most ${limit.calls}` : ""} this session${micros ? `, ${amountText(micros)} reported spent${limit?.micros !== undefined ? ` of at most ${amountText(limit.micros)}` : ""}` : limit?.micros !== undefined ? `, at most ${amountText(limit.micros)} in all` : ""}${limit ? "" : ", no limit set"}`
}

const COST = /^(?:cost|total_?cost|cost_?usd|credit_?cost|credits?_?(?:used|spent|charged|consumed)|amount_?charged)$/i
/** What an answer says the call cost, in millionths; undefined when it says nothing. The largest one: a total beside its parts is one cost */
export function reportedMicros(objects) {
  let most
  const walk = (value, depth) => {
    if (!value || typeof value !== "object" || depth > 5) return
    for (const [key, v] of Object.entries(value).slice(0, 100)) {
      if (COST.test(key) && ["number","string"].includes(typeof v) && /^(?:\d{1,9})(?:\.\d{1,6})?$/.test(String(v))) {
        const { micros } = parseLimit(null,String(v))
        if (most === undefined || micros > most) most = micros
      }
      walk(v, depth + 1)
    }
  }
  for (const o of objects) walk(o, 0)
  return most
}
export const addSpent = (session, server, micros, home = kriyaHome()) => void (micros > 0 && exclusive(fileOf(home) + ".lock", () => change(session, server.id, home, { micros })))

/** A deleted session leaves no count behind */
export function dropSpend(session, home = kriyaHome()) {
  return exclusive(fileOf(home) + ".lock", () => drop(session, home))
}
function drop(session, home) {
  let all
  try {
    all = readAll(home)
  } catch {
    return
  }
  if (!Object.hasOwn(all, session)) return
  delete all[session]
  writeAll(all, home)
}

// Advisory prose from an already authorized response. Never fetch a quote
// to learn whether fetching quotes is billable.
export function priceOf({ result }) {
  const text = (result?.content ?? []).map(b => typeof b?.text === "string" ? b.text : "").join(" ").replace(/\s+/g, " ").trim()
  return text && !result.isError ? visible(text).slice(0, 160) : undefined
}
