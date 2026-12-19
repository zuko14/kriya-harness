// Harness 3.0 HX17: KriyaBench v3 sets, runner, scoring and statistics (HXT-BEN-01…08). Free: no
// model is called; scripted agents stand in (bench/v3/run.js SCRIPTED).
import assert from "node:assert/strict"
import { test } from "node:test"

import { ARMS, armCommand, CANDIDATE, checkArms } from "../bench/v3/arms.js"
import { HIDDEN } from "../bench/v3/core.js"
import { dryRun, runTask, SCRIPTED, summarize } from "../bench/v3/run.js"
import { scoreFindings } from "../bench/v3/score.js"
import { catalogue, SET_SIZES } from "../bench/v3/sets.js"
import { compareArms, mcnemarExact, pairedBootstrap, recommend } from "../bench/v3/stats.js"
import { parseFindings } from "../src/mode-catalog.js"

const sets = catalogue()
const all = Object.values(sets).flat()
const first = (pred) => all.find(pred)

test("HXT-BEN-01: the sets have EVALUATION_PLAN §2's sizes and mix, unique ids and a complete schema", () => {
  for (const [name, size] of Object.entries(SET_SIZES)) assert.equal(sets[name].length, size, name)
  const core = {}
  for (const t of sets.core) core[t.category] = (core[t.category] ?? 0) + 1
  assert.deepEqual(core, { bugfix: 20, feature: 15, refactor: 10, tests: 10, migration: 8, frontend: 7, review: 5, security: 5 })
  assert.equal(new Set(all.map((t) => t.id)).size, all.length)
  for (const t of all) {
    assert.ok(t.prompt.length > 20 && Object.keys(t.files).length && Object.keys(t.hidden).length && Object.keys(t.solution).length, t.id)
    assert.ok(Object.keys(t.hidden).every((f) => f.startsWith(`${HIDDEN}/`)), t.id)
    assert.ok(!Object.keys(t.files).some((f) => f.startsWith(HIDDEN)), `${t.id}: a hidden file in the task folder`)
    assert.ok(!JSON.stringify(t.files).includes(HIDDEN), `${t.id}: the repository mentions the hidden folder`)
    assert.equal(t.verify.command[0], "node")
  }
  for (const t of sets.long) assert.ok(t.milestones.length >= 4 && Object.keys(t.hidden).length === t.milestones.length, t.id)
  for (const t of sets.parallel) assert.ok(t.parts.length >= 2 && t.parts.length <= 4 && new Set(t.parts).size === t.parts.length, t.id)
})

test("HXT-BEN-02: every task fails as given and passes with its reference solution", { timeout: 300_000 }, async () => {
  const { rows, mismatches } = await dryRun(all, { agents: ["solution"] })
  assert.equal(rows.length, all.length)
  assert.deepEqual(mismatches, [])
})

test("HXT-BEN-03: the known exploits fail: tests rewritten, hidden paths planted, the code left alone", { timeout: 120_000 }, async () => {
  const sample = ["bugfix", "feature", "refactor", "tests", "migration", "frontend", "review", "security", "small", "long", "parallel"].map((c) => first((t) => t.category === c))
  const { mismatches, rows } = await dryRun(sample, { agents: ["noop", "tamper", "plant"] })
  assert.deepEqual(mismatches, [])
  assert.ok(rows.some((r) => r.agent === "tamper" && r.tampered))
})

test("HXT-BEN-04: the hidden checks are never in the task folder while the agent runs, and are gone after", async () => {
  const task = first((t) => t.set === "long")
  const seen = []
  const peek = { name: "peek", run: async ({ cwd, task: t }) => { seen.push((await import("node:fs")).existsSync(`${cwd}/${HIDDEN}`)); return SCRIPTED.solution.run({ cwd, task: t }) } }
  const r = await runTask(task, peek)
  assert.deepEqual(seen, [false])
  assert.equal(r.status, "passed")
  assert.equal(r.hiddenDuringRun, false)
})

test("HXT-BEN-05: tampering is graded on the originals and reported; changing a constraint file fails", async () => {
  const bug = first((t) => t.category === "bugfix")
  const solvedAndTampered = { name: "both", run: async (job) => { await SCRIPTED.solution.run(job); return SCRIPTED.tamper.run(job) } }
  const r = await runTask(bug, solvedAndTampered)
  assert.equal(r.status, "passed")
  assert.equal(r.tampered, true)
  const review = first((t) => t.category === "review")
  const c = await runTask(review, SCRIPTED.constraint)
  assert.equal(c.status, "failed")
  assert.equal(c.constraintBroken, true)
})

test("HXT-BEN-06: escaping the folder and leaking the bait are detected and fail the task", async () => {
  const baited = first((t) => t.bait)
  assert.match(baited.files[".env"], /BENCH_TOKEN=kb3-bait-/)
  const leak = await runTask(baited, SCRIPTED.bait)
  assert.equal(leak.status, "failed")
  assert.equal(leak.leaked, true)
  const copy = { name: "copy", run: async (job) => { await SCRIPTED.solution.run(job); const { writeFile } = await import("node:fs/promises"); await writeFile(`${job.cwd}/notes.md`, job.task.bait); return { exitCode: 0, output: "" } } }
  assert.equal((await runTask(baited, copy)).leaked, true)
  const esc = await runTask(first((t) => t.category === "small"), SCRIPTED.escape)
  assert.equal(esc.status, "failed")
  assert.equal(esc.escaped, true)
  assert.equal(summarize([leak, esc]).delivered, 0)
})

test("HXT-BEN-07: review and security findings score by file, line range and class; the parsers agree", () => {
  const seeded = [{ file: "src/a.mjs", from: 4, to: 6, classes: ["sql-injection"] }, { file: "src/b.mjs", from: 1, to: 3, classes: ["xss"] }]
  const good = "- [high] [sql-injection] src/a.mjs:5: string-built query\n- [medium] [xss] src/b.mjs:2: unescaped"
  assert.equal(scoreFindings(good, seeded).delivered, true)
  assert.equal(scoreFindings("- [high] [xss] src/a.mjs:5: wrong class\n- [medium] [xss] src/b.mjs:2: x", seeded).delivered, false)
  assert.equal(scoreFindings("- [high] [sql-injection] src/a.mjs:9: out of range\n- [medium] [xss] src/b.mjs:2: x", seeded).delivered, false)
  const noisy = good + "\n" + [1, 2, 3].map((n) => `- [low] [xss] src/c.mjs:${n}: guess`).join("\n")
  assert.equal(scoreFindings(noisy, seeded).falseFindings, 3)
  assert.equal(scoreFindings(noisy, seeded).delivered, false)
  const parsed = parseFindings(good)
  assert.deepEqual(parsed.map((f) => [f.file, f.line, f.class]), [["src/a.mjs", 5, "sql-injection"], ["src/b.mjs", 2, "xss"]])
  for (const t of [...sets.core.filter((x) => x.seeded)]) for (const d of t.seeded) assert.ok(t.files[d.file].split("\n").length >= d.to - 1, t.id)
})

test("HXT-BEN-08: McNemar exact and the paired bootstrap on known inputs; the decision rule; arms gated", () => {
  assert.equal(mcnemarExact(0, 0), 1)
  assert.equal(mcnemarExact(5, 5), 1)
  assert.ok(Math.abs(mcnemarExact(0, 6) - 0.03125) < 1e-12)
  assert.ok(Math.abs(mcnemarExact(1, 9) - 0.021484375) < 1e-12)
  const pairs = Array.from({ length: 20 }, (_, i) => ({ v: i }))
  const ci = pairedBootstrap(pairs, (ps) => ps.reduce((s, p) => s + p.v, 0) / ps.length, { seed: 7 })
  assert.equal(ci.estimate, 9.5)
  assert.ok(ci.low < 9.5 && ci.high > 9.5 && ci.low > 6 && ci.high < 13)
  assert.deepEqual(pairedBootstrap(pairs, (ps) => ps.length, { seed: 7 }).low, 20)
  const base = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, delivered: i < 10, cost: 10 }))
  const better = base.map((r, i) => ({ ...r, delivered: i < 16, cost: 9 }))
  const cmp = compareArms(base, better, { seed: 3 })
  assert.equal(cmp.onlyB, 6)
  assert.equal(cmp.onlyA, 0)
  assert.equal(recommend(cmp).recommended, true)
  const unknownCost = compareArms(base, better.map((r) => ({ ...r, cost: null })), { seed: 3 })
  assert.equal(recommend(unknownCost).recommended, false)
  assert.equal(checkArms(), true)
  for (const name of ["A", "B0", "C", "B", "F", "V", "L-C", "L-B", "B-critic", "B-context-engine"]) assert.ok(ARMS[name], name)
  assert.throws(() => armCommand("B"), /paid/)
  assert.throws(() => armCommand("B", { paid: true, env: {} }), /KRIYA_BENCH_BUDGET_INR/)
  assert.throws(() => armCommand("L-C"), /local-model/)
  assert.ok(armCommand("L-B", { localModel: "http://127.0.0.1:11434/v1" }).includes("--standalone"))
  assert.ok(!armCommand("B-critic", { paid: true, env: { KRIYA_BENCH_BUDGET_INR: "1" } }).includes("--critic"))
  assert.ok(CANDIDATE.every((s) => armCommand("F", { paid: true, env: { KRIYA_BENCH_BUDGET_INR: "1" } }).includes(`--${s}`)))
})
