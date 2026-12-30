import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { waveDEngines } from "../plugins/loop/index.js"
import { activityLedger, activityRecorder } from "../src/activity-ledger.js"
import { builderSpend } from "../src/activity-stats.js"
import { BACK_AFTER, chooseLevel, costsText, deliveryCosts, MIN_SAMPLES, readStats, recordCost, recordOutcome, statsFile, writeStats } from "../src/route-policy.js"
import { readRecord, recordFile } from "../src/runrecord.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"
import { spawnSync } from "node:child_process"

// Harness 4.x Peak Alignment, H4-47 (HXD-40, inside HXD-14): what a verified delivery cost, by kind of money, and the
// one thing it may do: keep a step class where it is.

const offered = ["head", "worker"]
const level = (n, pass, kind, microUsd, more = {}) => ({ n, pass, streak: 0, ...(kind && { spent: { [kind]: { n, pass, microUsd } } }), ...more })
const pick = (head, worker, more = {}) => chooseLevel({ cls: "review", offered, adaptive: true, stats: { review: { head, worker, ...more } } })

test("PEAK-20: of two levels that both meet the bar the cheaper for each delivery is taken, with the numbers", () => {
  const cheap = pick(level(20, 20, "reported", 2_000_000), level(20, 19, "reported", 950_000))
  assert.deepEqual(cheap, { level: "worker", reason: "adapted", cost: { kind: "reported", head: { perDelivery: 100_000, microUsd: 2_000_000, delivered: 20, attempts: 20 }, worker: { perDelivery: 50_000, microUsd: 950_000, delivered: 19, attempts: 20 } } })
  // A low price that needs many more requests: the cheaper model is the dearer delivery
  const dear = pick(level(20, 20, "reported", 2_000_000), level(20, 19, "reported", 1_900_001))
  assert.deepEqual([dear.level, dear.reason, dear.cost.worker.perDelivery], ["head", "costs more", 100_001])
  assert.equal(pick(level(20, 20, "reported", 2_000_000), level(20, 20, "reported", 2_000_000)).level, "worker", "the same cost: today's rule")
  // Failed attempts are paid for too
  assert.equal(deliveryCosts({ head: level(40, 20, "reported", 4_000_000), worker: level(20, 20, "reported", 1) }, "head", "worker").head.perDelivery, 200_000)
})

test("PEAK-21: one kind of money is never compared with another, unpriced is never 0, and without costs the choice is today's", () => {
  const [h, w] = [level(20, 20, "reported", 1), level(20, 20, "reported", 9_000_000)]
  assert.equal(pick(h, w).reason, "costs more")
  for (const other of [level(20, 20, "estimated", 9_000_000), level(20, 20, "unpriced"), level(20, 20, "local"), level(20, 20)]) assert.deepEqual(pick(h, other), { level: "worker", reason: "adapted" })
  assert.deepEqual(pick(level(20, 20), level(20, 20)), { level: "worker", reason: "adapted" })
  // Estimates are compared with estimates, and only where nothing reported can be
  assert.equal(pick(level(20, 20, "estimated", 1), level(20, 20, "estimated", 2 * 20)).cost.kind, "estimated")
  // Too few priced attempts say nothing, however many there were in all
  const few = { n: 60, pass: 60, streak: 0, spent: { reported: { n: MIN_SAMPLES - 1, pass: MIN_SAMPLES - 1, microUsd: 9_000_000 }, unpriced: { n: 41, pass: 41 } } }
  assert.deepEqual(pick(h, few), { level: "worker", reason: "adapted" })
  assert.deepEqual(pick(h, { ...few, spent: { reported: { n: 30, pass: 0, microUsd: 5 } } }), { level: "worker", reason: "adapted" }, "nothing delivered in that money")
})

test("PEAK-22: a cost moves nothing HXD-14 holds: samples, five points, back after three, the offered levels, off", () => {
  const rich = level(20, 20, "reported", 9_000_000)
  const free = (n, pass) => level(n, pass, "reported", 1)
  assert.deepEqual(pick(rich, free(19, 19)), { level: "head", reason: "too few samples" })
  assert.deepEqual(pick(rich, free(20, 18)), { level: "head", reason: "static" })
  assert.deepEqual(pick(rich, free(20, 20), { back: true }), { level: "head", reason: "moved back" })
  const stats = { review: { head: rich, worker: free(20, 20) } }
  assert.deepEqual(chooseLevel({ cls: "review", offered, stats, adaptive: false }), { level: "head", reason: "static" })
  assert.deepEqual(chooseLevel({ cls: "review", offered: ["head"], stats, adaptive: true }), { level: "head", reason: "static" })
  // A dearer level is never moved to, whatever it cost
  assert.deepEqual(chooseLevel({ cls: "build", offered, stats: { build: { worker: rich, head: free(20, 20) } }, adaptive: true }), { level: "worker", reason: "static" })
  let s = {}
  for (let i = 0; i < BACK_AFTER; i++) s = recordCost(recordOutcome(s, { cls: "build", level: "worker", pass: false, adapted: true }).stats, { cls: "build", level: "worker", pass: false, spent: { kind: "reported", microUsd: 5 } })
  assert.equal(s.build.back, true)
})

test("PEAK-23: costs are kept as whole micro-USD by kind; an odd one counts as unpriced and the outcome isn't touched", () => {
  const before = recordOutcome({}, { cls: "build", level: "worker", pass: true }).stats
  const add = (stats, pass, spent) => recordCost(stats, { cls: "build", level: "worker", pass, spent })
  assert.equal(add(before, true, undefined), before, "no request, nothing kept")
  let s = add(before, true, { kind: "reported", microUsd: 1234 })
  s = add(s, false, { kind: "reported", microUsd: 6 })
  s = add(s, true, { kind: "estimated", microUsd: 7 })
  s = add(s, true, { kind: "local" })
  for (const spent of [{ kind: "unpriced" }, { kind: "reported" }, { kind: "reported", microUsd: 0.5 }, { kind: "reported", microUsd: -1 }, { kind: "free", microUsd: 0 }]) s = add(s, true, spent)
  assert.deepEqual(s.build.worker, { n: 1, pass: 1, streak: 0, spent: { reported: { n: 2, pass: 1, microUsd: 1240 }, estimated: { n: 1, pass: 1, microUsd: 7 }, local: { n: 1, pass: 1 }, unpriced: { n: 5, pass: 5 } } })
  assert.equal(before.build.worker.spent, undefined, "the input is not changed")
  assert.equal(costsText(before), undefined)
  const said = costsText(s)
  assert.match(said, /First two attempts at a step, worker: 1 delivered in 2 attempts, as the provider reported it, \$0\.001240 each/)
  assert.match(said, /worker: 5 delivered in 5 attempts, no cost known$/m)
  assert.match(said, /only in the same kind of money/)
})

const ask = (more) => ({ role: "builder", session: "s", t: 50, kind: "reported", money: 10, ...more })
test("PEAK-24: an attempt's cost is its own builder's requests, of one kind, or not known", () => {
  const window = { session: "s", from: 10, to: 100 }
  assert.deepEqual(builderSpend([ask(), ask({ money: 5 }), ask({ t: 101, money: 900 }), ask({ t: 9, money: 900 }), ask({ session: "x", money: 900 }), ask({ role: "lead", money: 900 })], window), { kind: "reported", microUsd: 15 })
  assert.deepEqual(builderSpend([ask(), ask({ kind: "estimated" })], window), { kind: "unpriced" })
  assert.deepEqual(builderSpend([ask(), ask({ kind: "unpriced", money: 0 })], window), { kind: "unpriced" })
  assert.deepEqual(builderSpend([ask(), ask({ kind: "uncounted", money: 0 })], window), { kind: "unpriced" }, "one refused or cut off")
  assert.deepEqual(builderSpend([ask({ kind: "local", money: 0 })], window), { kind: "local" })
  assert.equal(builderSpend([ask({ role: "lead" })], window), undefined)
})

/** The router as the loop plugin builds it, its clock the real one */
function router(home, { resting, env = {} } = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-peak-")))
  const listeners = new Map()
  const ctx = { on: (name, fn) => listeners.set(name, [...(listeners.get(name) ?? []), fn]), get: () => undefined }
  const out = waveDEngines(ctx, { host: {}, folders: new WeakMap(), builders: new Set(), readOnly: () => false, levels: { head: "escalation", worker: "budget" }, ...(resting && { resting }), env: { KRIYA_ROUTE_POLICY: "on", KRIYA_RUN_RECORD: "on", ...env } })
  const agent = { id: "a", session: { id: "s", header: { cwd: dir } } }
  return { out, end: (title, status) => (listeners.get("tools/result") ?? []).forEach((fn) => fn({ name: "kriya_step", agent }, { value: { ...(title && { title }), status } })), notes: () => readRecord(recordFile(dir, "s", home)).filter((e) => e.kind === "route") }
}
/** One builder request in the ledger: DSH's half, and the relay's with the provider's cost */
function spend(home, id, cost) {
  const ledger = activityLedger({ home })
  ledger.write("request", { session: "s", helper: "b", role: "builder", where: "own", model: "x", input: 10, output: 5, id })
  if (cost !== undefined) ledger.write("answer", { provider: "openrouter", model: "x", input: 10, output: 5, cost, id })
}

test("PEAK-25: the router keeps each attempt's reported cost beside its verdict, a retried step's too, and never a guess", async () => {
  const home = freshHome()
  const r = router(home)
  const tier = r.out.tier(() => "budget", "s")
  tier({ attempt: 1, step: { title: "one" } })
  spend(home, "a1", 300)
  spend(home, "a2", 200)
  // It failed: the next attempt's decision says so
  tier({ attempt: 2, step: { title: "one" } })
  await out(r)
  spend(home, "a3", 100)
  r.end("one", "pass")
  await out(r)
  assert.deepEqual(readStats().build.worker, { n: 2, pass: 1, streak: 0, spent: { reported: { n: 2, pass: 1, microUsd: 600 } } })
  tier({ attempt: 1, step: { title: "two" } })
  spend(home, "b1", 100)
  spend(home, "b2") // the provider named no cost
  r.end("two", "pass")
  await out(r)
  assert.deepEqual(readStats().build.worker.spent.unpriced, { n: 1, pass: 1 })
  assert.deepEqual(readStats().build.worker.spent.reported, { n: 2, pass: 1, microUsd: 600 })
})

test("PEAK-25b: same-millisecond boundaries never double-count or drop asks, even with missing or duplicate ids or stopped steps", async () => {
  const home = freshHome()
  const realNow = Date.now
  const at = 1_700_000_000_000
  Date.now = () => at
  try {
    const r = router(home)
    const tier = r.out.tier(() => "budget", "s")
    // Start, a1, a2, attempt 2 transition, a3, and end all share the exact same millisecond; no await between tier(2) and a3
    tier({ attempt: 1, step: { title: "one" } })
    spend(home, "a1", 300)
    spend(home, "a2", 200)
    tier({ attempt: 2, step: { title: "one" } })
    spend(home, "a3", 100)
    r.end("one", "pass")
    await out(r)
    assert.deepEqual(readStats().build.worker, { n: 2, pass: 1, streak: 0, spent: { reported: { n: 2, pass: 1, microUsd: 600 } } })

    // Missing ids and duplicate ids in the same millisecond are each attributed once
    tier({ attempt: 1, step: { title: "two" } })
    spend(home, undefined, 40)
    spend(home, undefined, 40)
    r.end("two", "pass")
    tier({ attempt: 1, step: { title: "three" } })
    spend(home, "dup", 10)
    spend(home, "dup", 15)
    r.end("three", "pass")
    tier({ attempt: 1, step: { title: "four" } })
    spend(home, "mix", 50)
    spend(home, undefined)
    r.end("four", "fail")
    await out(r)
    assert.deepEqual(readStats().build.worker.spent, {
      reported: { n: 4, pass: 3, microUsd: 705 },
      unpriced: { n: 1, pass: 0 },
    })

    // Stopped step followed by another step whose outcome runs first, all in the same millisecond
    tier({ attempt: 1, step: { title: "five" } })
    spend(home, "c1", 40)
    r.end(undefined, undefined)
    tier({ attempt: 1, step: { title: "six" } })
    spend(home, "d1", 7)
    r.end("six", "pass")
    tier({ attempt: 2, step: { title: "five" } })
    r.end("five", "pass")
    await out(r)
    assert.deepEqual(readStats().build.worker.spent, {
      reported: { n: 6, pass: 4, microUsd: 752 },
      unpriced: { n: 1, pass: 0 },
    })
  } finally {
    Date.now = realNow
  }
})

test("PEAK-25c: a late answer still joins its request's attempt, and marks span month rollover", async () => {
  const home = freshHome()
  const realNow = Date.now
  let now = Date.UTC(2026, 11, 31, 23, 59, 59, 999)
  Date.now = () => now
  try {
    const r = router(home)
    const tier = r.out.tier(() => "budget", "s")
    // Request written in attempt 1 before attempt 1 closes; its answer arrives after attempt 2 starts
    tier({ attempt: 1, step: { title: "late" } })
    const ledger = activityLedger({ home })
    ledger.write("request", { session: "s", helper: "b", role: "builder", where: "own", model: "x", input: 10, output: 5, id: "late-1" })
    tier({ attempt: 2, step: { title: "late" } })
    ledger.write("answer", { provider: "openrouter", model: "x", input: 10, output: 5, cost: 250, id: "late-1" })
    r.end("late", "pass")
    await out(r)
    assert.deepEqual(readStats().build.worker.spent, { reported: { n: 1, pass: 0, microUsd: 250 } })

    // Attempt spans 2026-12.jsonl -> 2027-01.jsonl; next step gets only its January request
    tier({ attempt: 1, step: { title: "rollover" } })
    spend(home, "dec", 90)
    now = Date.UTC(2027, 0, 1, 0, 0, 0, 0)
    spend(home, "jan-1", 110)
    r.end("rollover", "pass")
    tier({ attempt: 1, step: { title: "jan-only" } })
    spend(home, "jan-2", 30)
    r.end("jan-only", "pass")
    await out(r)
    assert.deepEqual(readStats().build.worker.spent, { reported: { n: 3, pass: 2, microUsd: 480 } })
  } finally {
    Date.now = realNow
  }
})
const out = async (r) => (await r.out.costs, new Promise((done) => setTimeout(done, 5)))

test("PEAK-26: two steps of a session at once get no cost, and what follows a stopped one isn't its", async () => {
  const home = freshHome()
  const r = router(home)
  const tier = r.out.tier(() => "budget", "s")
  for (const title of ["one", "two"]) tier({ attempt: 1, step: { title } })
  spend(home, "a1", 300)
  r.end("one", "pass")
  r.end("two", "pass")
  await out(r)
  assert.deepEqual(readStats().build.worker, { n: 2, pass: 2, streak: 0 })
  tier({ attempt: 1, step: { title: "three" } })
  spend(home, "c1", 40)
  await new Promise((done) => setTimeout(done, 5))
  r.end(undefined, undefined) // stopped: no answer of its own
  await new Promise((done) => setTimeout(done, 5))
  tier({ attempt: 1, step: { title: "four" } })
  spend(home, "d1", 7)
  r.end("four", "pass")
  await out(r)
  tier({ attempt: 2, step: { title: "three" } })
  await out(r)
  assert.deepEqual(readStats().build.worker.spent, { reported: { n: 2, pass: 1, microUsd: 47 } })
})

test("PEAK-27: a level at rest isn't offered; a step the head can't help with stays where the loop put it; the record has the numbers", async () => {
  const home = freshHome()
  let rest = true
  const r = router(home, { resting: (model) => rest && model === "budget" })
  assert.equal(r.out.tier(() => "escalation", "s")({ attempt: 1, step: { title: "one" } }), "escalation", "the loop gave it to the head")
  r.end("one", "pass")
  assert.deepEqual([readStats().build.head.n, readStats().build.worker], [1, undefined], "kept for the level that built it")
  assert.equal(r.out.tier(() => "budget", "s")({ attempt: 2, step: { title: "two" } }), "budget", "flaky or environment: not the head's")
  r.end("two", "pass")
  // The outcomes speak for the cheaper level: taken when it can answer, not while its model is at rest
  writeStats({ "build:takeover": { head: level(20, 20), worker: level(20, 20) } })
  const third = (title) => r.out.tier(() => "escalation", "s")({ attempt: 3, step: { title } })
  assert.equal(third("resting"), "escalation")
  r.end("resting", "pass")
  rest = false
  assert.equal(third("awake"), "budget")
  r.end("awake", "pass")
  await out(r)
  writeStats({ "build:takeover": { head: level(20, 20, "reported", 20), worker: level(20, 20, "reported", 9_000_000) } })
  assert.equal(r.out.tier(() => "escalation", "s")({ attempt: 3, step: { title: "three" } }), "escalation")
  r.end("three", "pass")
  const kept = r.notes().findLast((e) => e.outcome)
  assert.deepEqual([kept.reason, kept.cost], ["costs more", "reported: head $0.000001 (20 delivered in 20 attempts), worker $0.450000 (20 delivered in 20 attempts)"])
  await out(r)
})

test("PEAK-28: off, no router, no stats file; `kriya stats` says the numbers only once there are some", async () => {
  const home = freshHome()
  const r = router(home, { env: { KRIYA_ROUTE_POLICY: "off" } })
  assert.equal(r.out.tier, undefined)
  assert.deepEqual(readStats(), {})
  mkdirSync(home, { recursive: true })
  const said = () => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "stats"], { encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, KRIYA_SESSION_SHELL: undefined } }).stdout
  const before = said()
  assert.doesNotMatch(before, /verified step cost/)
  writeFileSync(statsFile(home), JSON.stringify(recordCost({}, { cls: "build", level: "worker", pass: true, spent: { kind: "reported", microUsd: 42 } })))
  const after = said()
  assert.ok(after.startsWith(before.trimEnd()), "added at the end")
  assert.match(after, /What a verified step cost, by level[\s\S]*\$0\.000042 each/)
})

test("PEAK-35: a helper's kind is read from its own session, where DSH writes the label before anyone can hear it (HXR-272)", async () => {
  const lines = []
  let looked = 0
  const label = { type: "subagent/descriptor", data: { label: "Step 1: SECRET-TITLE" } }
  const logs = { kid: [{ type: "agent-preset/selected" }, label, { ...label, data: { label: "Scout" } }], bare: [], lead: undefined }
  const r = activityRecorder({ headerOf: (id) => ({ id, ...(id !== "lead" && { origin: "subagent", parentSession: "lead" }) }), eventsOf: (id) => (looked++, logs[id]), ledger: { write: (kind, fields) => lines.push(fields) }, env: {} })
  const asks = async (sessionId) => {
    for await (const _ of r.stream({ sessionId, model: "own-1" }, () => (async function* () { yield { type: "finish" } })())) continue
  }
  for (const id of ["kid", "kid", "bare", "lead"]) await asks(id)
  assert.deepEqual(lines.map((l) => l.role), ["builder", "builder", "helper", "lead"])
  assert.equal(looked, 3, "a label is looked up once")
  assert.doesNotMatch(JSON.stringify(lines), /SECRET/)
})
