import assert from "node:assert/strict"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { BLUEPRINT, orchestraGuidance, PLAN_STEP_V2, withBlueprint } from "../plugins/loop/index.js"
import { cartridgeSection } from "../src/cartridges.js"
import { critiquePrompt, DIFF_CHARS, diffExcerpt, redactLine, ROOT_CAUSE_STANDARDS } from "../src/critic.js"
import { DEFAULT_CONTEXT } from "../src/local-model.js"
import { BLUEPRINT_CHARS, blueprintLines, builderPrompt, LEDGER_CHARS, ledgerLines, runStep, savePlan, validatePlan } from "../src/loop.js"
import { architectStep, CRITICAL_GATES, criticalFailure, tierFor } from "../src/orchestra.js"
import { SLICE_CHARS } from "../src/contracts.js"
import { confirmCheck, MAX_ATTEMPTS, readProgress, verifyStep } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// Harness 2.0, the frontier head with a cheap worker at its best: the head's
// blueprint per step, escalation decided by code (cartridge escalateAfter,
// head-first architect and spec steps, critical failures), the prior-attempts
// ledger in section [5] with [1]–[4] byte-stable, the diff-aware critic, and
// the worst-case builder prompt inside a 32K local worker. WT-ORC-11…20.

const O = { head: "head-model", worker: "worker-model" }
const orchestra = (extra = {}) => ({ head: O.head, tier: (input) => tierFor({ orchestra: O, ...input, role: input.step?.role, specTests: Boolean(input.step?.specTests), architect: architectStep(input.step), ...extra }) })

const BP = { approach: "Parse the header once in parseOrder and reuse it.", symbols: ["src/orders.ts: parseOrder", "src/orders.ts: createOrder"], edge_cases: ["empty body", "duplicate id"], verify: "Add a test for an empty body in tests/orders.test.js." }

test("WT-ORC-11: a blueprint is read only with the option, cleaned and bounded; off, the plan has none", () => {
  const input = { goal: "g", steps: [{ title: "one", done_when: "x", blueprint: BP }] }
  assert.equal("blueprint" in validatePlan(input).steps[0], false)
  assert.equal("blueprint" in validatePlan(input, { v2: true, strict: true }).steps[0], false)
  const on = validatePlan(input, { blueprint: true }).steps[0].blueprint
  assert.deepEqual(on, { approach: BP.approach, symbols: BP.symbols, edgeCases: BP.edge_cases, verify: BP.verify })
  // A bare string is the approach; nothing usable is no blueprint
  assert.deepEqual(validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", blueprint: "Do it in one place." }] }, { blueprint: true }).steps[0].blueprint, { approach: "Do it in one place.", symbols: [], edgeCases: [], verify: "" })
  assert.equal("blueprint" in validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", blueprint: { approach: "  " } }] }, { blueprint: true }).steps[0], false)
  // Huge input stays inside BLUEPRINT_CHARS once rendered
  const huge = validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", blueprint: { approach: "a".repeat(5000), symbols: Array(50).fill("s".repeat(500)), edge_cases: Array(50).fill("e".repeat(500)), verify: "v".repeat(5000) } }] }, { blueprint: true }).steps[0].blueprint
  assert.ok(blueprintLines(huge).join("\n").length <= BLUEPRINT_CHARS)
  // The plan tool's schema gains the field only when on
  assert.equal(withBlueprint(PLAN_STEP_V2, false), PLAN_STEP_V2)
  assert.equal(withBlueprint(PLAN_STEP_V2, true).properties.blueprint, BLUEPRINT)
})

test("WT-ORC-12: the blueprint renders in section [4], before the attempt-specific [5]; without one, the prompt is as before", () => {
  const plain = validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", files: ["src/orders.ts"] }] }, { blueprint: true })
  const withBp = validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", files: ["src/orders.ts"], blueprint: BP }] }, { blueprint: true })
  assert.equal(builderPrompt(plain, 1, undefined, []), builderPrompt(validatePlan({ goal: "g", steps: [{ title: "one", done_when: "x", files: ["src/orders.ts"] }] }), 1, undefined, []))
  const previous = { attempt: 1, command: "npm test", exitCode: 1, timedOut: false, output: "AssertionError: x", kind: "assertion" }
  const prompt = builderPrompt(withBp, 1, previous, [])
  const at = prompt.indexOf("The lead's blueprint")
  assert.ok(at > prompt.indexOf("Files it is expected to touch") && at < prompt.indexOf("This is attempt 2"), prompt)
  assert.match(prompt, /- Symbols and files to change: src\/orders\.ts: parseOrder; src\/orders\.ts: createOrder/)
  assert.match(prompt, /- Edge and error cases to handle: empty body; duplicate id/)
})

test("WT-ORC-13: escalation by code: cartridge escalateAfter, KRHE's profile first, architect and spec steps on the head from attempt 1", () => {
  const at = (attempt, extra = {}) => tierFor({ orchestra: O, attempt, ...extra })
  assert.deepEqual([1, 2, 3, 4].map((a) => at(a, { cartridgeEscalate: 1 })), ["worker-model", "head-model", "head-model", "head-model"])
  assert.deepEqual([1, 2, 3, 4].map((a) => at(a, { cartridgeEscalate: 1, escalateAfter: 3 })), ["worker-model", "worker-model", "worker-model", "head-model"], "the profile wins over the cartridge")
  assert.deepEqual([1, 2, 3].map((a) => at(a, { cartridgeEscalate: 9 })), ["worker-model", "worker-model", "head-model"], "an out-of-range cartridge value is the default")
  assert.equal(at(1, { specTests: true }), "head-model")
  assert.equal(at(1, { specTests: true, escalateAfter: 4 }), "head-model", "code decides spec steps, not the profile")
  assert.equal(at(1, { architect: true }), "head-model")
  assert.ok(architectStep({ files: [".kriya/contracts/api.openapi.json"] }))
  assert.ok(architectStep({ files: ["./.kriya/contracts/schema.sql"] }))
  assert.ok(!architectStep({ files: ["src/contracts/a.ts"] }))
  assert.ok(!architectStep(undefined))
})

test("WT-ORC-14: a critical failure (contract or tests changed, G-SAST, G-SECRETS, G-TENANT) sends attempt 2 to the head; environment stays on the worker", () => {
  const second = (previous) => tierFor({ orchestra: O, attempt: 2, previous })
  for (const kind of ["contract changed", "tests changed"]) assert.equal(second({ kind }), "head-model", kind)
  for (const gate of CRITICAL_GATES) assert.equal(second({ kind: "gate", gates: [gate] }), "head-model", gate)
  assert.equal(second({ kind: "gate", gates: ["G-UI"] }), "worker-model")
  assert.equal(second({ kind: "assertion" }), "worker-model")
  assert.equal(second({ kind: "environment", gates: ["G-SAST"] }), "worker-model")
  assert.ok(!criticalFailure(undefined))
})

function project(steps = [{ title: "one", done_when: "it works" }], options = {}) {
  freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-peak-")))
  writeFileSync(join(dir, "package.json"), "{}")
  confirmCheck(dir, "npm test")
  savePlan(dir, "s", { goal: "Ship orders", steps }, undefined, options)
  return dir
}
const FAIL = (n) => ({ exitCode: 1, timedOut: false, output: `AssertionError: case ${n}\n  at a.js:${n}` })
const verifier = (dir, results, extra = {}) => {
  let i = 0
  return (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, tree: async () => undefined, run: async () => results[Math.min(i++, results.length - 1)], ...extra })
}

test("WT-ORC-15: runStep uses the step's cartridge escalateAfter, starts spec steps on the head, and escalates after a critical gate", async () => {
  // A security cartridge with escalateAfter 1: attempt 2 on the head
  let dir = project()
  let tiers = []
  const cartridge = async () => ({ id: "kriya-role-security", version: "1.1.0", name: "Security engineer", body: "# Security", escalateAfter: 1 })
  await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (tiers.push(live.tier), { output: [] }), verify: verifier(dir, [FAIL(1), FAIL(2), FAIL(3), FAIL(4)]), orchestra: orchestra(), cartridge })
  assert.deepEqual(tiers, ["worker-model", "head-model", "head-model", "head-model"])
  // KRHE's profile pinned: the cartridge yields
  dir = project()
  tiers = []
  await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (tiers.push(live.tier), { output: [] }), verify: verifier(dir, [FAIL(1), FAIL(2), FAIL(3), FAIL(4)]), orchestra: orchestra({ escalateAfter: 3 }), cartridge })
  assert.deepEqual(tiers, ["worker-model", "worker-model", "worker-model", "head-model"])
  // A spec-test step: every attempt on the head
  dir = project([{ title: "spec", done_when: "red for the right reason", spec_tests: true }], { contracts: ["api"], specTests: true })
  tiers = []
  await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (tiers.push(live.tier), { output: [] }), verify: verifier(dir, [FAIL(1), FAIL(2)]), orchestra: orchestra() })
  assert.ok(tiers.length && tiers.every((t) => t === "head-model"), tiers.join(","))
  // G-SAST fails attempt 1: attempt 2 goes to the head at once
  dir = project()
  tiers = []
  const pass = { exitCode: 0, timedOut: false, output: "" }
  const sast = async () => ({ results: [{ id: "G-SAST", status: "fail", kind: "gate", excerpt: "G-SAST: eval of input" }], failure: { id: "G-SAST", kind: "gate", excerpt: "G-SAST: eval of input at a.js:3" }, contracts: {} })
  await runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async (_p, _l, live) => (tiers.push(live.tier), { output: [] }), verify: verifier(dir, [pass], { gates: sast }), orchestra: orchestra() })
  assert.deepEqual(tiers.slice(0, 2), ["worker-model", "head-model"])
})

test("WT-ORC-16: sections [1]–[4] are byte-stable across attempts; [5] carries the prior-attempts ledger", async () => {
  const dir = project([{ title: "one", done_when: "it works", files: ["src/a.js"], blueprint: BP }], { blueprint: true })
  const prompts = []
  const cartridge = async () => ({ id: "kriya-role-backend", version: "1.1.0", name: "Backend engineer", body: "# Backend\n\nIdempotent writes.", escalateAfter: 2 })
  const r = await runStep({
    cwd: dir,
    sessionId: "s",
    n: 1,
    spawn: async (p, _l, live) => {
      prompts.push(p)
      if (live.attempt === 1) live.adviceNotes = ["Check the header parser first; it drops the last field."]
      return { output: [] }
    },
    verify: verifier(dir, [FAIL(1), FAIL(2), FAIL(3), FAIL(4)], { guard: true }),
    orchestra: orchestra(),
    cartridge,
  })
  assert.equal(r.status, "blocked")
  assert.equal(prompts.length, MAX_ATTEMPTS)
  // Attempt 1's prompt is exactly [1]–[4] plus the fixed instructions; every later prompt starts with it
  for (const p of prompts.slice(1)) assert.ok(p.startsWith(prompts[0]), "the cached prefix must hold")
  assert.ok(prompts[0].startsWith(cartridgeSection("Backend engineer", "# Backend\n\nIdempotent writes.").join("\n")))
  assert.doesNotMatch(prompts[0], /Earlier attempts/)
  assert.match(prompts[1], /- Attempt 1 \(worker\): assertion; signature [0-9a-f]{8}\. Advice it got: "Check the header parser first/)
  assert.match(prompts[3], /- Attempt 3 \(head\): assertion/)
  // The ledger is bounded
  const big = Array.from({ length: 4 }, (_, i) => ({ attempt: i + 1, tier: "worker", kind: "assertion", sig: "abcdef0123456789", gates: ["G-DETECT"], advice: ["x".repeat(400), "y".repeat(400)] }))
  assert.ok(ledgerLines(big).join("\n").length <= LEDGER_CHARS)
  assert.match(ledgerLines(big).join("\n"), /Attempt 4/, "the newest attempt is kept")
  // Without the orchestra, no ledger (as before)
  const plain = project()
  const off = []
  await runStep({ cwd: plain, sessionId: "s", n: 1, spawn: async (p) => (off.push(p), { output: [] }), verify: verifier(plain, [FAIL(1), FAIL(2)]) })
  assert.ok(off.every((p) => !p.includes("Earlier attempts")))
})

test("WT-ORC-17: the critic reads the change: hunks in the prompt, secrets redacted by hash, env files never shown, bounded", () => {
  const key = "sk-ant-" + "a".repeat(40)
  const files = [
    { path: "src/a.js", diff: `--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-const k = 1\n+const apiKey = "${key}"\n+const password = "correct-horse-battery-staple"` },
    { path: ".env.local", diff: "+OPENROUTER_API_KEY=whatever-long-value" },
    { path: "src/b.js", diff: `+const v = "${"MY-LONG-ENV-TOKEN-VALUE"}"` },
  ]
  const out = diffExcerpt(files, DIFF_CHARS, { KRIYA_TEST_TOKEN: "MY-LONG-ENV-TOKEN-VALUE" })
  for (const secret of [key, "correct-horse-battery-staple", "whatever-long-value", "MY-LONG-ENV-TOKEN-VALUE"]) assert.ok(!out.includes(secret), secret)
  assert.match(out, /\[redacted sha256:[0-9a-f]{10}\]/)
  assert.match(out, /\.env\.local: an environment file; its contents aren't shown/)
  assert.equal(redactLine("+const total = sum(items)", {}), "+const total = sum(items)")
  // Bounds: every file cut, the whole within the limit, the rest named
  const many = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.js`, diff: `+${"x".repeat(5000)}` }))
  const cut = diffExcerpt(many, DIFF_CHARS, {})
  assert.ok(cut.length <= DIFF_CHARS + 200, String(cut.length))
  assert.match(cut, /more files? changed/)
  const prompt = critiquePrompt({ role: "backend", plan: { goal: "G", steps: [{ title: "T", doneWhen: "D" }] }, n: 1, changed: ["src/a.js"], diff: out, advisory: true })
  assert.match(prompt, /```diff\n/)
  assert.match(prompt, /recorded for the person as advice/)
  for (const s of ROOT_CAUSE_STANDARDS) assert.ok(prompt.includes(s), s)
  // Without a diff or advisory, those lines aren't there
  assert.doesNotMatch(critiquePrompt({ role: "backend", n: 1 }), /```diff|as advice/)
})

test("WT-ORC-18: the critic gets the step's start and passing trees; the polish stays monotone", async () => {
  const dir = project()
  const seen = []
  const PASS = { exitCode: 0, timedOut: false, output: "" }
  const r = await runStep({
    cwd: dir,
    sessionId: "s",
    n: 1,
    spawn: async () => ({ output: [] }),
    verify: verifier(dir, [PASS, FAIL(1), PASS]),
    guard: { snapshot: async (label) => (label.startsWith("before step") ? "tree-start" : "tree-after") },
    polish: { critique: async (_s, _n, trees) => (seen.push(trees), [{ severity: "major", where: "a.js:1", fix: "Handle empty input" }]), snapshot: async () => "tree-pass", restore: async (tree) => seen.push({ restored: tree }) },
  })
  assert.deepEqual(seen[0], { from: "tree-start", to: "tree-pass" })
  assert.deepEqual(seen[1], { restored: "tree-pass" }, "a polish that breaks the check goes back to the passing files")
  assert.equal(r.status, "pass")
  assert.equal(r.polishReverted, true)
})

test("WT-ORC-19: the worst-case builder prompt leaves a 32K local worker most of its window", () => {
  const long = (n, c = "x") => c.repeat(n)
  const plan = validatePlan(
    {
      goal: long(2000),
      kind: "feature_dag",
      steps: Array.from({ length: 7 }, (_, i) => ({ title: `${i} ${long(300)}`, done_when: long(1000), files: Array(30).fill(long(400)), blueprint: { approach: long(5000), symbols: Array(50).fill(long(500)), edge_cases: Array(50).fill(long(500)), verify: long(5000) } })),
      invariants: Array(30).fill("y".repeat(400)), // not the same path as `files`: a plan can't forbid what it changes (LIVE-36)
      acceptance: Array(10).fill(long(400)),
    },
    { v2: true, strict: true, blueprint: true }
  )
  const previous = { attempt: 3, command: "npm test", exitCode: 1, timedOut: false, output: long(20000), kind: "assertion", note: long(400) }
  const history = Array.from({ length: 3 }, (_, i) => ({ attempt: i + 1, tier: "worker", kind: "assertion", sig: "abcdef0123456789", gates: ["G-DETECT"], rolledBack: true, advice: [long(300), long(300)] }))
  const prompt = builderPrompt(plan, 7, previous, Array(10).fill(long(200)), { briefing: [long(1500)], cartridge: { name: "Database engineer", body: long(6000) }, slices: long(SLICE_CHARS + 80), polish: [], history })
  // Conservative: 3 characters a token (code and English average ~3.5–4)
  const tokens = Math.ceil(prompt.length / 3)
  assert.ok(tokens < DEFAULT_CONTEXT * 0.4, `worst case ${tokens} tokens of ${DEFAULT_CONTEXT}`)
  if (process.env.KRIYA_SHOW_BUDGET) console.log(`worst-case builder prompt: ${prompt.length} characters, about ${tokens} tokens of ${DEFAULT_CONTEXT}`)
})

test("WT-ORC-20: the head's guidance names only the tools that exist and stays constant", () => {
  const all = orchestraGuidance({ recon: true, blueprint: true, specTests: true, milestones: true })
  assert.match(all, /code_outline, code_impact/)
  assert.match(all, /kriya_milestones/)
  assert.match(all, /spec_tests: true/)
  assert.match(all, /blueprint/)
  const bare = orchestraGuidance()
  for (const word of ["code_outline", "kriya_milestones", "spec_tests", "blueprint"]) assert.ok(!bare.includes(word), word)
  assert.equal(orchestraGuidance({ recon: true }), orchestraGuidance({ recon: true }))
  // The ledger never reaches the progress file as builder text: builders record numbers only
  const dir = project()
  assert.equal(readProgress(dir, "s").builders, undefined)
})

test("WT-ORC-21: the head/worker split comes only from the ledger: builder tiers, recorded tokens, reviews and advice", async () => {
  const { levelSplit } = await import("../src/runstrip.js")
  const { LOCAL_WORKER } = await import("../src/local-model.js")
  const L = { head: "head-model", worker: LOCAL_WORKER }
  assert.equal(levelSplit({ builders: [{ step: "1", steps: 3 }] }, L), null, "no tiers recorded: nothing to show")
  assert.equal(levelSplit({ builders: [{ tier: "head-model" }] }, undefined), null, "no orchestra: nothing to show")
  const split = levelSplit(
    {
      builders: [
        { tier: LOCAL_WORKER, tokens: 12_400, advice: 1 },
        { tier: LOCAL_WORKER, tokens: 9_000 },
        { tier: "head-model", tokens: 30_000 },
        { tier: LOCAL_WORKER, tokens: -5 },
      ],
      critiques: [{ step: "1", major: 0, minor: 1 }],
    },
    L
  )
  assert.deepEqual({ head: split.head, worker: split.worker, local: split.local, reviews: split.reviews, advice: split.advice, workerShare: split.workerShare }, { head: { builds: 1, tokens: 30_000 }, worker: { builds: 3, tokens: 21_400 }, local: 3, reviews: 1, advice: 1, workerShare: 75 })
  assert.equal(split.text, "Builds: 3 on the worker (21.4k tokens; 3 on the local model, $0), 1 on the head (30k tokens) · 1 review · 1 advice call")
})

test("WT-ORC-22: the root-cause protocol is the harness's, once per builder: after the cartridge body, never doubled, never without a cartridge", () => {
  const plan = validatePlan({ goal: "G", steps: [{ title: "S", done_when: "npm test exits 0" }] })
  const withRole = builderPrompt(plan, 1, undefined, [], { cartridge: { name: "Backend engineer", body: "# Backend\n\nIdempotent writes." } })
  assert.equal(withRole.split("## Root cause first (every step)").length, 2)
  assert.ok(withRole.indexOf("Idempotent writes.") < withRole.indexOf("## Root cause first"))
  const legacy = builderPrompt(plan, 1, undefined, [], { cartridge: { name: "Backend engineer", body: "# Backend\n\n## Root cause first (every step)\n\n1. Reproduce." } })
  assert.equal(legacy.split("## Root cause first (every step)").length, 2)
  assert.ok(!builderPrompt(plan, 1, undefined, []).includes("Root cause first"))
})
