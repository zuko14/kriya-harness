// KriyaBench v3 statistics (EVALUATION_PLAN §4): paired by task. Delivered is compared with McNemar's
// exact test on the discordant pairs; cost per delivered with a paired bootstrap 90% interval
// (seeded, so a report can be reproduced). Nothing here calls a model.

/** Exact two-sided McNemar p: b = tasks only arm A delivered, c = only arm B */
export function mcnemarExact(b, c) {
  const n = b + c
  if (n === 0) return 1
  let term = Math.pow(0.5, n)
  let tail = 0
  for (let i = 0; i <= Math.min(b, c); i++) {
    tail += term
    term = (term * (n - i)) / (i + 1)
  }
  return Math.min(1, 2 * tail)
}

/** Mulberry32: a small seeded generator, enough for resampling */
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]

/**
 * Paired bootstrap interval for `stat(sampleA, sampleB)` over the same tasks. `pairs` is
 * [{ a, b }] per task; resamples tasks with replacement. Returns { estimate, low, high } or null
 * when the statistic is undefined on the whole sample.
 */
export function pairedBootstrap(pairs, stat, { iterations = 2000, level = 0.9, seed = 1 } = {}) {
  const estimate = stat(pairs)
  if (estimate === null || !Number.isFinite(estimate)) return null
  const next = rng(seed)
  const values = []
  for (let i = 0; i < iterations; i++) {
    const sample = pairs.map(() => pairs[Math.floor(next() * pairs.length)])
    const v = stat(sample)
    if (v !== null && Number.isFinite(v)) values.push(v)
  }
  values.sort((x, y) => x - y)
  const tail = (1 - level) / 2
  return { estimate, low: quantile(values, tail), high: quantile(values, 1 - tail), iterations: values.length }
}

/** Cost per delivered of one side, or null when nothing was delivered or a cost is unknown */
export const costPerDelivered = (rows) => {
  if (rows.some((r) => r.cost === null || r.cost === undefined)) return null
  const delivered = rows.filter((r) => r.delivered).length
  return delivered ? rows.reduce((s, r) => s + r.cost, 0) / delivered : null
}

/**
 * Two arms on the same tasks: Δdelivered (points), McNemar p, its bootstrap interval and the
 * cost-per-delivered intervals; `a` is the baseline. Rows: { id, delivered, cost } (cost in the
 * arm's unit, null when unknown: never an invented price).
 */
export function compareArms(a, b, options = {}) {
  const byId = new Map(b.map((r) => [r.id, r]))
  const pairs = a.filter((r) => byId.has(r.id)).map((r) => ({ a: r, b: byId.get(r.id) }))
  const onlyA = pairs.filter((p) => p.a.delivered && !p.b.delivered).length
  const onlyB = pairs.filter((p) => !p.a.delivered && p.b.delivered).length
  const rate = (side) => (ps) => (ps.length ? (100 * ps.filter((p) => p[side].delivered).length) / ps.length : null)
  const delta = (ps) => (ps.length ? rate("b")(ps) - rate("a")(ps) : null)
  return {
    tasks: pairs.length,
    deliveredA: pairs.filter((p) => p.a.delivered).length,
    deliveredB: pairs.filter((p) => p.b.delivered).length,
    onlyA,
    onlyB,
    p: mcnemarExact(onlyA, onlyB),
    deltaPoints: pairedBootstrap(pairs, delta, options),
    costPerDeliveredA: pairedBootstrap(pairs, (ps) => costPerDelivered(ps.map((p) => p.a)), options),
    costPerDeliveredB: pairedBootstrap(pairs, (ps) => costPerDelivered(ps.map((p) => p.b)), options),
  }
}

/** EVALUATION_PLAN §4's rule, given compareArms(baseline, candidate) and the owner's cost ceiling (ratio) */
export function recommend(cmp, { costCeiling = 1 } = {}) {
  const d = cmp.deltaPoints
  const ca = cmp.costPerDeliveredA
  const cb = cmp.costPerDeliveredB
  if (!d) return { recommended: false, why: "no comparable tasks" }
  const costKnown = ca && cb
  if (d.estimate >= 0 && d.low > -3 && costKnown && cb.high <= ca.estimate) return { recommended: true, why: "rule 1: no loss in delivered, cost per delivered no higher" }
  if (d.estimate > 0 && cmp.p < 0.1 && costKnown && cb.estimate <= ca.estimate * costCeiling) return { recommended: true, why: "rule 2: more delivered (p < 0.1), cost within the ceiling" }
  return { recommended: false, why: costKnown ? "neither rule met" : "cost unknown: neither rule can be met" }
}
