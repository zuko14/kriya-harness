import assert from "node:assert/strict"
import { test } from "node:test"

import { forecast, MIN_RUNS, modelClass, ROUGH_REQUESTS, runsFrom, servedTierPrice } from "../src/forecast.js"
import { launchEnv, modelPrices, planTiers } from "../src/launch.js"
import { BACK_AFTER, bound, chooseLevel, lighterStructure, MIN_SAMPLES, recordOutcome, RouteError, staticLevel } from "../src/route-policy.js"

// HXT-FC-01…04 and HXT-RP-01…06 (Harness 3.0 HX11, PERFORMANCE_ENGINE §5 and §8)

const events = (n, { mode = "quick", model = "budget", requests = 4, input = 1000, output = 100 } = {}) =>
  Array.from({ length: n }, (_, i) => [
    { session: `s${i}`, kind: "session", work: mode, model },
    ...Array.from({ length: requests }, () => ({ session: `s${i}`, kind: "usage", model, inputTokens: input, outputTokens: output })),
  ]).flat()

test("HXT-FC-01: fewer than 10 runs → the fixed table, marked rough", () => {
  const f = forecast({ mode: "quick", cls: "C2", runs: runsFrom(events(MIN_RUNS - 1)) })
  assert.equal(f.basis, "rough")
  assert.equal(f.requests, ROUGH_REQUESTS.quick)
  assert.equal(f.runs, MIN_RUNS - 1)
})

test("HXT-FC-02: 10 runs or more → averages from the person's own run records", () => {
  const runs = runsFrom(events(MIN_RUNS, { requests: 4, input: 1000, output: 100 }))
  assert.equal(modelClass({ model: "budget" }), "C2")
  const f = forecast({ mode: "quick", cls: "C2", runs })
  assert.deepEqual({ basis: f.basis, requests: f.requests, inputTokens: f.inputTokens, outputTokens: f.outputTokens }, { basis: "your runs", requests: 4, inputTokens: 4000, outputTokens: 400 })
  // Another class or mode doesn't borrow them
  assert.equal(forecast({ mode: "boost", cls: "C2", runs }).basis, "rough")
})

test("HXT-FC-03: no price → cost null and price unknown, never a number", () => {
  for (const price of [undefined, null, { inputPerMTok: 1.5, outputPerMTok: 2 }, { inputPerMTok: -1, outputPerMTok: 0 }]) {
    const f = forecast({ mode: "quick", cls: "C3", price })
    assert.equal(f.costMicroUsd, null)
    assert.equal(f.price, "unknown")
  }
})

test("HXT-FC-04: a known price → integer micro-USD, rounded up", () => {
  const f = forecast({ mode: "quick", cls: "C1", price: { inputPerMTok: 1_000_000, outputPerMTok: 3_000_001 } })
  // 8 requests × 6000 in, 8 × 600 out
  assert.equal(f.costMicroUsd, Math.ceil((48_000 * 1_000_000 + 4_800 * 3_000_001) / 1_000_000))
  assert.ok(Number.isSafeInteger(f.costMicroUsd))
  assert.equal(modelClass({ provider: "local", model: "x" }), "C1")
  assert.equal(modelClass({ model: "unknown-model" }), "C3")
})

test("HXT-RP-01: the static defaults", () => {
  assert.deepEqual(["explore", "read", "summarise"].map((c) => staticLevel(c)), ["worker", "worker", "worker"])
  assert.deepEqual(["plan", "milestone", "review", "critic"].map((c) => staticLevel(c)), ["head", "head", "head", "head"])
  assert.deepEqual([1, 2, 3, 4].map((attempt) => staticLevel("build", { attempt })), ["worker", "worker", "head", "head"])
  assert.equal(staticLevel("side"), "session")
})

test("HXT-RP-02: the result is always an offered level", () => {
  assert.equal(bound("head", ["worker"]), "worker")
  assert.equal(bound("worker", ["head"]), "head")
  assert.equal(bound("coder", ["head", "worker"]), "worker")
  const stats = { review: { head: { n: 40, pass: 30, streak: 0 }, worker: { n: 40, pass: 30, streak: 0 } } }
  for (const offered of [["head"], ["worker"], ["head", "worker"], ["head", "coder", "worker"]])
    for (const cls of ["explore", "plan", "review", "build"]) assert.ok(offered.includes(chooseLevel({ cls, offered, stats, adaptive: true }).level), `${cls} ${offered}`)
})

test("HXT-RP-03: adaptive off → static, whatever the samples say", () => {
  const stats = { review: { head: { n: 100, pass: 50 }, worker: { n: 100, pass: 50 } } }
  assert.deepEqual(chooseLevel({ cls: "review", offered: ["head", "worker"], stats, adaptive: false }), { level: "head", reason: "static" })
})

test("HXT-RP-04: a move needs ≥ 20 samples on both levels and a delivered rate within 5 points", () => {
  const offered = ["head", "worker"]
  const s = (dn, dp, cn, cp) => ({ review: { head: { n: dn, pass: dp }, worker: { n: cn, pass: cp } } })
  assert.equal(chooseLevel({ cls: "review", offered, stats: s(MIN_SAMPLES, 20, MIN_SAMPLES - 1, 19), adaptive: true }).reason, "too few samples")
  assert.deepEqual(chooseLevel({ cls: "review", offered, stats: s(20, 18, 20, 17), adaptive: true }), { level: "worker", reason: "adapted" })
  assert.equal(chooseLevel({ cls: "review", offered, stats: s(20, 20, 20, 18), adaptive: true }).level, "head")
})

test("HXT-RP-05: three consecutive failures after a move go back, and it is recorded", () => {
  let stats = {}
  let back = false
  for (let i = 0; i < BACK_AFTER; i++) ({ stats, movedBack: back } = recordOutcome(stats, { cls: "review", level: "worker", pass: false, adapted: true }))
  assert.equal(back, true)
  assert.equal(stats.review.back, true)
  const full = { ...stats, review: { ...stats.review, head: { n: 40, pass: 40 }, worker: { n: 40, pass: 40 } } }
  assert.deepEqual(chooseLevel({ cls: "review", offered: ["head", "worker"], stats: full, adaptive: true }), { level: "head", reason: "moved back" })
  // A success in between resets the streak
  let s2 = {}
  for (const pass of [false, false, true, false, false]) s2 = recordOutcome(s2, { cls: "build", level: "worker", pass, adapted: true }).stats
  assert.equal(s2.build.back, undefined)
})

test("HXT-RP-06: approvals, risk and gates aren't step classes; the C4 lighter structure is off by default", () => {
  for (const cls of ["approval", "risk", "gate"]) assert.throws(() => staticLevel(cls), RouteError)
  assert.throws(() => chooseLevel({ cls: "approval", offered: ["head"] }), RouteError)
  assert.equal(lighterStructure("C4", {}), false)
  assert.equal(lighterStructure("C4", { KRIYA_ROUTE_POLICY: "on" }), false)
  assert.equal(lighterStructure("C4", { KRIYA_ROUTE_POLICY: "on", KRIYA_ROUTE_LIGHT_C4: "on" }), true)
  assert.equal(lighterStructure("C3", { KRIYA_ROUTE_POLICY: "on", KRIYA_ROUTE_LIGHT_C4: "on" }), false)
})

test("HXR-44: served tier prices flow from GET /models into forecast, never from shell, unknown stays null", async () => {
  const data = [
    { id: "budget", object: "model", owned_by: "kriya", price: { inputPerMTok: 140000, outputPerMTok: 280000 } },
    { id: "balanced", object: "model", owned_by: "kriya", price: null },
    { id: "escalation", object: "model", owned_by: "kriya", price: { inputPerMTok: 1.5, outputPerMTok: 2 } },
  ]
  assert.deepEqual(modelPrices(data, ["budget", "balanced", "escalation"]), {
    budget: { inputPerMTok: 140000, outputPerMTok: 280000 },
  })
  const device = { url: "https://k.example", token: "t1" }
  const tiers = await planTiers(device, async () => ({ data }))
  assert.deepEqual(tiers.prices, { budget: { inputPerMTok: 140000, outputPerMTok: 280000 } })
  // Shell-supplied KRIYA_MODEL_PRICES is stripped when the server sends none
  const spoofed = launchEnv(device, { KRIYA_MODEL_PRICES: '{"budget":{"inputPerMTok":1,"outputPerMTok":1}}' })
  assert.equal("KRIYA_MODEL_PRICES" in spoofed, false)
  // Valid server prices reach env and forecast; unpriced/own/bad stay null ("price unknown")
  const env = launchEnv(device, {}, undefined, "budget", ["budget", "balanced"], {}, {}, [], undefined, false, null, null, false, tiers.prices)
  assert.deepEqual(servedTierPrice("budget", env), { inputPerMTok: 140000, outputPerMTok: 280000 })
  assert.equal(servedTierPrice("balanced", env), null)
  assert.equal(servedTierPrice("own-1", env), null)
  assert.equal(servedTierPrice("budget", { KRIYA_MODEL_PRICES: "{bad" }), null)
  const priced = forecast({ mode: "quick", cls: "C2", price: servedTierPrice("budget", env) })
  assert.equal(priced.price, "known")
  assert.ok(Number.isSafeInteger(priced.costMicroUsd) && priced.costMicroUsd > 0)
  const unpriced = forecast({ mode: "quick", cls: "C3", price: servedTierPrice("balanced", env) })
  assert.equal(unpriced.costMicroUsd, null)
  assert.equal(unpriced.price, "unknown")
})
