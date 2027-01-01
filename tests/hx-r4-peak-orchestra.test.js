import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { builderGuard, stepTool } from "../plugins/loop/index.js"
import { phaseArgs } from "../src/campaigns.js"
import { runStep, savePlan } from "../src/loop.js"
import { cascadeTierFor, criticalFailure, headCantHelp, limitedModels, sessionOrchestrated, tierFor } from "../src/orchestra.js"
import { projectRoot, safeRealpath } from "../src/skill-switches.js"
import { confirmCheck, MAX_ATTEMPTS, readProgress, verifyStep } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Peak Alignment, H4-46 (HXD-39): which failures get the head, and which never do. Decided by code from what
// the ledger recorded; a flake is reported, never turned into a pass.

const TWO = { head: "head", worker: "worker" }
const THREE = { ...TWO, coder: "coder" }
const HAZARD = (what) => ({ kind: "regression hazard", output: `src/a.js [${what}] total is gone but src/b.js still uses it` })

test("PEAK-10: the classes the head can't help with, and the ones it gets at once", () => {
  for (const p of [{ kind: "environment" }, { kind: "environment", gates: ["G-SAST"] }, { kind: "assertion", flaky: true }, { kind: "assertion", personOnly: true }]) assert.equal(headCantHelp(p), true, JSON.stringify(p))
  for (const p of [undefined, {}, { kind: "assertion" }, { kind: "timeout" }, { kind: "flaky", gates: ["G-FLAKE"] }, { kind: "assertion", flaky: "yes" }]) assert.equal(headCantHelp(p), false, JSON.stringify(p))
  // Critical wins over the mark: the work did that, whatever else the check does
  const critical = [{ kind: "tests changed" }, { kind: "contract changed" }, ...["G-SAST", "G-SECRETS", "G-TENANT", "G-CONTRACT", "G-API"].map((g) => ({ kind: "gate", gates: [g] })), HAZARD("removed export"), HAZARD("broken signature")]
  for (const p of critical) {
    assert.equal(criticalFailure(p), true, JSON.stringify(p))
    assert.equal(headCantHelp({ ...p, flaky: true, personOnly: true }), false, JSON.stringify(p))
  }
  for (const p of [HAZARD("missing await"), HAZARD("altered default"), { kind: "assertion", output: "[removed export]" }, { kind: "gate", gates: ["G-UI"] }, { kind: "gate", gates: ["G-DETECT"] }]) assert.equal(criticalFailure(p), false, JSON.stringify(p))
  // The flaky test is an sdet step's own work
  assert.equal(headCantHelp({ kind: "assertion", flaky: true }, "sdet"), false)
  assert.equal(headCantHelp({ kind: "environment" }, "sdet"), true)
})

test("PEAK-11: no attempt number, repeat, force or setting takes such a failure to the head; every other one goes as before", () => {
  const stuck = [{ kind: "environment", sig: "x" }, { kind: "assertion", sig: "x", flaky: true }, { kind: "assertion", sig: "x", personOnly: true }]
  for (const previous of stuck)
    for (const attempt of [2, 3, 4])
      for (const more of [{}, { force: true }, { earlier: { sig: "x" } }, { escalateAfter: 0 }, { cartridgeEscalate: 1 }]) {
        assert.equal(tierFor({ orchestra: TWO, attempt, previous, ...more }), "worker", JSON.stringify({ previous, attempt, more }))
        assert.equal(cascadeTierFor({ orchestra: THREE, attempt, previous, step: { role: "security" }, ...more }), "coder", JSON.stringify({ previous, attempt, more }))
      }
  // A step the head builds from the start isn't handed down by a flake; by a broken machine it is, as before
  for (const more of [{ architect: true }, { specTests: true }, { role: "architect" }]) assert.equal(tierFor({ orchestra: TWO, attempt: 2, previous: stuck[1], ...more }), "head")
  assert.equal(cascadeTierFor({ orchestra: THREE, attempt: 2, previous: stuck[1], step: { role: "designer" } }), "head")
  assert.equal(tierFor({ orchestra: TWO, attempt: 2, previous: stuck[0], architect: true }), "worker")
  // The same without the marks
  const previous = { kind: "assertion", sig: "x" }
  assert.deepEqual([1, 2, 3, 4].map((attempt) => tierFor({ orchestra: TWO, attempt, ...(attempt > 1 && { previous }) })), ["worker", "worker", "head", "head"])
  assert.equal(tierFor({ orchestra: TWO, attempt: 2, previous, earlier: { sig: "x" } }), "head")
  assert.equal(tierFor({ orchestra: TWO, attempt: 2, previous, force: true }), "head")
  for (const p of [{ kind: "gate", gates: ["G-API"] }, HAZARD("removed export")]) assert.deepEqual([tierFor({ orchestra: TWO, attempt: 2, previous: p }), cascadeTierFor({ orchestra: THREE, attempt: 2, previous: p, step: {} })], ["head", "head"])
  assert.equal(tierFor({ orchestra: undefined, attempt: 4, previous: stuck[1] }), undefined, "no orchestra, no level")
})

const FAIL = { exitCode: 1, timedOut: false, output: "AssertionError: 1 !== 2\n  at a.test.js:3" }
const PASS = { exitCode: 0, timedOut: false, output: "ok" }

/** One step over a check with the answers given, in a folder whose files stay "t0" unless a builder says otherwise */
async function step({ before = [PASS], answers = [FAIL], builds = () => {}, orchestra = { ...TWO, tier: (input) => tierFor({ orchestra: TWO, ...input, role: input.step?.role }) }, role } = {}) {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-peak-")))
  writeFileSync(join(dir, "package.json"), "{}")
  confirmCheck(dir, "npm test")
  savePlan(dir, "s", { goal: "g", steps: [{ title: "one", done_when: "it works", ...(role && { role }) }] }, undefined, { v2: true, roles: [role].filter(Boolean) })
  const tree = { now: "t0" }
  const verify = (label, result) => verifyStep({ cwd: dir, sessionId: "s", step: label, guard: true, v2: { readOnly: false }, tree: async () => ({ fingerprint: tree.now, changed: [] }), run: async () => result })
  // The check on the files as they were, before the step
  for (const result of before) await verify("before", result)
  const tiers = []
  const restored = []
  let asked = 0
  const result = await runStep({
    cwd: dir, sessionId: "s", n: 1, orchestra,
    spawn: async (_prompt, _label, live) => (tiers.push(live.tier), { output: [], ...builds(live, tiers.length, tree) }),
    verify: (label) => verify(label, answers[Math.min(asked++, answers.length - 1)]),
    guard: { snapshot: async () => tree.now, restore: async (to) => void restored.push(to) },
  })
  return { result, tiers, restored, runs: readProgress(projectRoot(dir), "s").runs.filter((r) => r.step !== "before") }
}

test("PEAK-12: a flaky failure that comes again with nothing changed ends the step as flaky: no head, no pass, and the files stay", async () => {
  const r = await step()
  assert.deepEqual(r.tiers, ["worker", "worker"])
  assert.equal(r.result.status, "blocked")
  assert.match(r.result.stalled, /both answers on the same files \(flaky\)/)
  assert.deepEqual(r.restored, [], "files that also passed aren't undone")
  assert.ok(r.runs.every((run) => run.status === "fail" && run.flaky.now === "fail"))
  // The same failure where the check never passed on these files is no flake: one attempt by the head, as before
  const real = await step({ before: [] })
  assert.deepEqual(real.tiers.slice(0, 3), ["worker", "worker", "head"])
  assert.match(real.result.stalled, /the same failure again with no file changed/)
  assert.equal(real.restored.length, 1)
})

test("PEAK-13: a flake can still pass by the check itself, and a failure on changed files goes to the head as ever", async () => {
  const passes = await step({ answers: [FAIL, PASS] })
  assert.deepEqual([passes.result.status, passes.tiers, passes.runs.map((r) => r.status)], ["pass", ["worker", "worker"], ["fail", "pass"]])
  // Each builder changes the files, so each failure stands on files that never passed
  const changed = await step({ answers: [1, 2, 3, 4].map((n) => ({ ...FAIL, output: `AssertionError: case ${n}` })), builds: (_live, n, tree) => void (tree.now = `t${n}`) })
  assert.deepEqual(changed.tiers, ["worker", "worker", "head", "head"])
  assert.equal(changed.result.attempts, MAX_ATTEMPTS)
  // A step whose work is the flaky test goes up as ever
  assert.ok((await step({ role: "sdet" })).tiers.includes("head"))
})

test("PEAK-14: a builder that changed nothing because its command is the person's doesn't take the head either", async () => {
  const asks = (live) => void (live.personOnly = true)
  const r = await step({ before: [], builds: asks })
  assert.deepEqual(r.tiers, ["worker", "worker"])
  assert.match(r.result.stalled, /a command only the person runs/)
  // It changed files too: then the failure is the work's
  const worked = await step({ before: [], builds: (live, n, tree) => (asks(live), void (tree.now = `t${n}`)) })
  assert.ok(worked.tiers.includes("head"))
  // The builder guard is what sets it, by the guard's own answer
  const guard = builderGuard({ maxSteps: 5, maxMinutes: 5 }, { message: (t) => t, personsOnly: (exec) => exec.arguments?.command === "gh pr merge 3" })
  const live = {}
  guard.start("b", live)
  await guard.preExecute({ agent: { id: "b" }, name: "bash", arguments: { command: "npm test" } }, async () => "ran")
  assert.equal(live.personOnly, undefined)
  assert.equal(await guard.preExecute({ agent: { id: "b" }, name: "bash", arguments: { command: "gh pr merge 3" } }, async () => "ran"), "ran", "it only looks")
  assert.equal(live.personOnly, true)
})

test("PEAK-15: without an orchestra nothing of this exists: same attempts, same reason, same rollback", async () => {
  const r = await step({ orchestra: null, builds: (live) => void (live.personOnly = true) })
  assert.deepEqual(r.tiers, [undefined, undefined])
  assert.equal(r.result.stalled, "the same failure again with no file changed")
  assert.deepEqual(r.restored, ["t0"])
})

test("PEAK-16: a worker whose provider fails after a flaky failure isn't replaced by the head; after a real one it is", async () => {
  const dies = (_live, n) => (n === 2 ? { stopReason: "error" } : {})
  const flaky = await step({ builds: dies })
  assert.deepEqual([flaky.result.status, flaky.tiers], ["interrupted", ["worker", "worker"]])
  const real = await step({ before: [], builds: dies })
  assert.deepEqual(real.tiers.slice(0, 3), ["worker", "worker", "head"])
})

test("PEAK-17: a rate-limited worker pauses before transfer, including a flaky or environment failure; one model's rest is its own, and a phase is a process of its own", async () => {
  const limited = limitedModels()
  limited.note("worker")
  /** The step's first run failed like this; then the tool is called again, with the worker's model at rest */
  const tiersAfter = async (before, failure) => {
    freshHome()
    const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-peak-")))
    writeFileSync(join(dir, "package.json"), "{}")
    confirmCheck(dir, "npm test")
    savePlan(dir, "s", { goal: "g", steps: [{ title: "one", done_when: "it works" }] })
    const verify = (label, result) => verifyStep({ cwd: dir, sessionId: "s", step: label, guard: true, v2: { readOnly: false }, tree: async () => ({ fingerprint: "t0", changed: [] }), run: async () => result })
    for (const result of before) await verify("before", result)
    if (failure) await verify("1 one", failure)
    const seen = []
    const orchestra = { ...TWO, tier: (input) => tierFor({ orchestra: TWO, ...input }) }
    const tool = stepTool({ isBuilder: () => false, cwd: async () => dir, limited, orchestra, guardSteps: () => ({ snapshot: async () => "t0" }), spawn: async (_e, _p, _l, live) => (seen.push(live.tier), { output: [] }), verify: (_e, _c, label) => verify(label, PASS) })
    await assert.rejects(tool.execute({ step: 1 }, { agent: { id: "s", session: { id: "s" } }, signal: new AbortController().signal }), /Provider paused/)
    return seen
  }
  assert.deepEqual(await tiersAfter([]), [])
  assert.deepEqual(await tiersAfter([], FAIL), [])
  assert.deepEqual(await tiersAfter([PASS], FAIL), [], "flaky")
  assert.deepEqual(await tiersAfter([], { exitCode: 127, timedOut: false, output: "sh: pytest: command not found" }), [], "the machine")
  assert.deepEqual([limited.has("coder"), limited.has("head")], [false, false], "other models go on")
  assert.equal(limitedModels().has("worker"), false, "another process, a campaign's phase among them, starts with none")
  // A session on one model the person chose, Video's among them, isn't split at all: no limit moves its steps to another
  assert.deepEqual(["orchestra", "worker", "own-3"].map((model) => sessionOrchestrated(TWO, "orchestra", model)), [true, false, false])
  // A phase names no model, so there is none a rate limit could swap behind the person's back
  assert.ok(!phaseArgs({ mode: "auto", work: "lean" }, {}).some((a) => /tier|model/.test(a)))
})
