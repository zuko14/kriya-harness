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

/**
 * The level for one step.
 * @param {{ cls: string, attempt?: number, offered: string[], stats?: any, adaptive?: boolean }} input
 * @returns {{ level: string | undefined, reason: "static" | "adapted" | "moved back" | "too few samples" }}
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
  return rate(dear) - rate(cheap) <= WITHIN_POINTS ? { level: cheaper, reason: "adapted" } : { level, reason: "static" }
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
