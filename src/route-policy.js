import { mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"

// Routing per step (Harness 3.0 HX11, switch route-policy; Kriya-Tavi
// docs/kriya-harness/upgrade_3.0/PERFORMANCE_ENGINE.md §5, HXD-14 approved by the owner
// 2026-12-19): which orchestra level a step class runs on, chosen by code from the levels the
// owner offers (signed in) or the person configured (Standalone). Static defaults first; with
// enough local outcomes a class may move to the next cheaper offered level (≥ 20 samples on both,
// delivered rate within 5 points) and moves back after 3 consecutive failures there. Bounded to the
// offered levels; approvals, risk classes and gates are not step classes and never routed here.
// Harness 4.x H4-47 (HXD-40): where what the deliveries cost is known on both levels, the move also needs the cheaper
// level to have been cheaper for each one it delivered. A cost can only keep a class where it is, never move it.

export const MIN_SAMPLES = 20
export const WITHIN_POINTS = 5
export const BACK_AFTER = 3
// Dearest first
export const LEVELS = Object.freeze(["head", "coder", "worker"])

export const STEP_CLASSES = Object.freeze(["explore", "read", "summarise", "plan", "milestone", "review", "critic", "build", "side"])

export class RouteError extends Error {}

/** The static default for a step class (PERFORMANCE §5's table); "session" is the session's own model */
export function staticLevel(cls, { attempt = 1 } = {}) {
  if (!STEP_CLASSES.includes(cls)) throw new RouteError(`${cls} isn't a step class; routing never applies to approvals, risk or gates.`)
  if (cls === "side") return "session"
  if (["explore", "read", "summarise"].includes(cls)) return "worker"
  if (cls === "build") return attempt <= 2 ? "worker" : "head"
  return "head"
}

/** A level the owner or person offers: the wanted one, else the nearest offered one no dearer than wanted when possible */
export function bound(level, offered) {
  const list = LEVELS.filter((l) => offered.includes(l))
  if (level === "session" || !list.length) return level === "session" ? "session" : undefined
  if (list.includes(level)) return level
  const want = LEVELS.indexOf(level)
  return list.find((l) => LEVELS.indexOf(l) > want) ?? list.at(-1)
}

/**
 * Where an attempt's outcome is kept. Attempts 3 and later of a build only happen on steps the cheaper level already
 * failed twice: counted with first attempts, easy passes there would "prove" that level equal and end the escalation.
 */
export const statsKey = (cls, attempt = 1) => (cls === "build" && attempt > 2 ? "build:takeover" : cls)

const cheaperThan = (level, offered) => LEVELS.filter((l) => offered.includes(l)).find((l) => LEVELS.indexOf(l) > LEVELS.indexOf(level))
const rate = (s) => (s?.n ? (s.pass * 100) / s.n : 0)

// The kinds of money two levels are compared in, best first. Never one kind with the other; "unpriced" and "local" have
// no amount to compare, and an unknown cost is never 0
const COMPARED = ["reported", "estimated"]
/** What each delivery cost, failed attempts included: whole micro-USD, rounded up */
const perDelivery = (s) => Number((BigInt(s.microUsd) + BigInt(s.pass) - 1n) / BigInt(s.pass))

/** Both levels' cost for each verified delivery, in the first kind of money both have MIN_SAMPLES attempts in; undefined without one */
export function deliveryCosts(stats, a, b) {
  for (const kind of COMPARED) {
    const [x, y] = [a, b].map((level) => stats?.[level]?.spent?.[kind])
    if (!(x?.n >= MIN_SAMPLES && y?.n >= MIN_SAMPLES && x.pass && y.pass)) continue
    const of = (s) => ({ perDelivery: perDelivery(s), microUsd: s.microUsd, delivered: s.pass, attempts: s.n })
    return { kind, [a]: of(x), [b]: of(y) }
  }
  return undefined
}

/**
 * The level for one step.
 * @param {{ cls: string, attempt?: number, offered: string[], stats?: any, adaptive?: boolean }} input
 * @returns {{ level: string | undefined, reason: "static" | "adapted" | "moved back" | "too few samples" | "costs more", cost?: any }}
 *   cost: the numbers of both levels, when there were any to compare
 */
export function chooseLevel({ cls, attempt = 1, offered, stats = {}, adaptive = false }) {
  const level = bound(staticLevel(cls, { attempt }), offered)
  if (!adaptive || level === "session" || !level) return { level, reason: "static" }
  const cheaper = cheaperThan(level, offered)
  if (!cheaper) return { level, reason: "static" }
  const s = stats[statsKey(cls, attempt)] ?? {}
  if (s.back) return { level, reason: "moved back" }
  const dear = s[level]
  const cheap = s[cheaper]
  if (!(dear?.n >= MIN_SAMPLES && cheap?.n >= MIN_SAMPLES)) return { level, reason: "too few samples" }
  if (rate(dear) - rate(cheap) > WITHIN_POINTS) return { level, reason: "static" }
  const cost = deliveryCosts(s, level, cheaper)
  // The model with the lower price can need so many more requests that each delivery costs more
  if (cost && cost[cheaper].perDelivery > cost[level].perDelivery) return { level, reason: "costs more", cost }
  return { level: cheaper, reason: "adapted", ...(cost && { cost }) }
}

/**
 * What one attempt's builder cost, added to its level. An attempt whose requests aren't all of one kind of money counts
 * as unpriced: part of a cost isn't the cost.
 * @param {any} stats
 * @param {{ cls: string, level: string, pass: boolean, spent?: { kind: string, microUsd?: number } }} attempt
 * @returns the new stats (the input is not changed)
 */
export function recordCost(stats, { cls, level, pass, spent }) {
  if (!spent) return stats
  const next = structuredClone(stats ?? {})
  const all = (((next[cls] ??= {})[level] ??= { n: 0, pass: 0, streak: 0 }).spent ??= {})
  const kind = spent.kind === "local" || (COMPARED.includes(spent.kind) && Number.isSafeInteger(spent.microUsd) && spent.microUsd >= 0) ? spent.kind : "unpriced"
  const sum = (all[kind] ??= { n: 0, pass: 0, ...(COMPARED.includes(kind) && { microUsd: 0 }) })
  sum.n++
  if (pass) sum.pass++
  if (COMPARED.includes(kind)) sum.microUsd += spent.microUsd
  return next
}

const STEP_NAMES = { build: "First two attempts at a step", "build:takeover": "Third attempt and later" }
const KIND_NAMES = { reported: "as the provider reported it", estimated: "estimated from Kriya's prices", unpriced: "no cost known", local: "on this computer" }
const dollars = (micro) => `$${Math.floor(micro / 1_000_000)}.${String(micro % 1_000_000).padStart(6, "0")}`

/** A decision's numbers in one line, for the run record: "reported: head $0.100000 (20 delivered in 20 attempts), worker …" */
export const costLine = ({ kind, ...by }) => `${kind}: ${Object.entries(by).map(([level, s]) => `${level} ${dollars(s.perDelivery)} (${s.delivered} delivered in ${s.attempts} attempts)`).join(", ")}`

/** The numbers the routing goes by, for the person (`kriya stats`); undefined while no cost was kept */
export function costsText(stats) {
  const lines = []
  for (const [cls, name] of Object.entries(STEP_NAMES))
    for (const level of LEVELS)
      for (const [kind, s] of Object.entries(stats?.[cls]?.[level]?.spent ?? {}))
        lines.push(`  ${name}, ${level}: ${s.pass} delivered in ${s.n} attempt${s.n === 1 ? "" : "s"}, ${kind in KIND_NAMES ? KIND_NAMES[kind] : kind}${COMPARED.includes(kind) ? (s.pass ? `, ${dollars(perDelivery(s))} each` : `, ${dollars(s.microUsd)} and none delivered`) : ""}`)
  return lines.length ? ["What a verified step cost, by level (all time, for routing):", ...lines, `  Levels are compared from ${MIN_SAMPLES} attempts each, and only in the same kind of money.`].join("\n") : undefined
}

/**
 * One verified outcome (a step's verdict from kriya_verify, never model text). After a move, BACK_AFTER
 * consecutive failures on the cheaper level set `back` for the class: it stays on its static level.
 * @returns the new stats (the input is not changed) and whether this outcome moved the class back
 */
export function recordOutcome(stats, { cls, level, pass, adapted = false }) {
  const next = structuredClone(stats ?? {})
  const s = (next[cls] ??= {})
  const l = (s[level] ??= { n: 0, pass: 0, streak: 0 })
  l.n++
  if (pass) {
    l.pass++
    l.streak = 0
  } else l.streak++
  let movedBack = false
  if (adapted && !pass && l.streak >= BACK_AFTER && !s.back) {
    s.back = true
    movedBack = true
  }
  return { stats: next, movedBack }
}

/**
 * The C4 lighter-structure rule (PERFORMANCE §9, HXR-03): cartridges as reference rather than per-step
 * guidance for a frontier model. Off unless route-policy and its own setting are both on.
 */
export const lighterStructure = (cls, env = process.env) => cls === "C4" && env.KRIYA_ROUTE_POLICY === "on" && env.KRIYA_ROUTE_LIGHT_C4 === "on"

export const statsFile = (home = kriyaHome()) => join(home, "route-stats.json")

/** The stats on this computer; empty when missing or broken */
export function readStats(file = statsFile()) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"))
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function writeStats(stats, file = statsFile()) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    writeAtomic(file, JSON.stringify(stats))
    return true
  } catch {
    return false
  }
}

// Shadow only. The ratio stays rational, including for sub-micro averages.
// A repeated key with different evidence removes both versions from totals.
export function cohort(rows) {
  const unique = new Map(),
    quarantine = new Set(),
    delivered = new Set(),
    totals = new Map()
  let complete = true
  for (const r of rows) {
    const { task, attempt, parent, request, provider, model, usageSchema, kind, coverage, unit, micros, verdictHash } = r
    if (![task, attempt, request, provider, model, usageSchema].every((v) => typeof v === "string" && v && v !== "unknown")) complete = false
    const key = JSON.stringify([provider, request])
    const signature = JSON.stringify([task, attempt, parent, model, usageSchema, kind, coverage, unit, micros, verdictHash])
    if (unique.has(key) && unique.get(key).signature !== signature) quarantine.add(key)
    else unique.set(key, { signature, r })
  }
  for (const [key, { r }] of unique) {
    if (quarantine.has(key)) continue
    const valid = typeof r.micros === "string" && /^(0|[1-9]\d*)$/.test(r.micros) && typeof r.unit === "string" && r.unit
    const kind = r.coverage === "fee-only" ? "fee-only" : r.kind
    if (kind !== "reported" || r.coverage !== "total" || !valid) complete = false
    const bucket = JSON.stringify([kind, r.unit])
    if (valid && ["reported", "estimated", "fee-only"].includes(kind)) totals.set(bucket, (totals.get(bucket) ?? 0n) + BigInt(r.micros))
    if (typeof r.verdictHash === "string" && r.verdictHash) delivered.add(r.task)
  }
  const ratio = complete && !quarantine.size && totals.size === 1 && delivered.size ? [String(totals.values().next().value), delivered.size] : null
  return { ratio, collisions: quarantine.size, totals: Object.fromEntries([...totals].map(([k, v]) => [k, String(v)])) }
}
