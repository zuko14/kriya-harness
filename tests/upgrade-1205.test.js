import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { _hub, ready, READY_MS } from "../plugins/my-mcp/index.js"
import { continueCap, continueDecision, continuePrompt, DEFAULT_MAX_CONTINUES } from "../src/continue.js"
import { savePlan } from "../src/loop.js"
import { targetedTests } from "../src/recon.js"
import { silencers, weakenedTest } from "../src/strict.js"
import { _reset, classifyCall, linkChild, noteCall, noteInlined, usageOf } from "../src/usage.js"
import { autoCheck, clearCheck, confirmCheck, confirmedCheck, verifyStep } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// 2026-12-05 (owner's spec in chat; Kriya-Tavi status.md "Cascade"): the anti-cheat
// guard (AC-*), tiered tests (TT-*), auto-continue (AU-*) and the MCP readiness barrier (TE-RDY-*).

function repo(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-1205-")))
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" })
  git("init", "-q")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "T")
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  git("add", ".")
  git("commit", "-qm", "base")
  confirmCheck(dir, "npm test")
  return dir
}
const PASS = { exitCode: 0, timedOut: false, output: "" }

/* ───────────────────────────── anti-cheat ───────────────────────────── */

const JS =
  'test("adds", () => {\n  expect(add(1, 2)).toBe(3)\n})\ntest("subtracts", () => {\n  expect(sub(3, 1)).toBe(2)\n})\n'

test("AC-01: a tautology in place of a real check is refused, though the count holds", () => {
  assert.match(weakenedTest(JS, JS.replace("expect(add(1, 2)).toBe(3)", "expect(true).toBe(true)")), /can't fail/)
  assert.match(weakenedTest("def test_a():\n    assert f() == 2\n", "def test_a():\n    assert True\n"), /can't fail/)
  assert.match(
    weakenedTest("#[test]\nfn a() { assert_eq!(f(), 2); }\n", "#[test]\nfn a() { assert!(true); }\n"),
    /can't fail/
  )
})

test("AC-02: an exact check traded for one that only sees something came back is refused", () => {
  assert.match(
    weakenedTest(JS, JS.replace("expect(add(1, 2)).toBe(3)", "expect(add(1, 2)).toBeDefined()")),
    /assertions made weaker/
  )
})

test("AC-03: a deleted or commented-out test case is refused, in JS, Python and Go", () => {
  const twoCases = `${JS}test("multiplies", () => {})\n`
  assert.match(weakenedTest(twoCases, JS), /fewer test cases \(3 to 2\)/)
  assert.match(
    weakenedTest(
      "def test_a():\n    pass\n\ndef test_b():\n    pass\n",
      "def test_a():\n    pass\n\n# def test_b():\n#     pass\n"
    ),
    /fewer test cases|commented out/
  )
  assert.match(
    weakenedTest(
      'func TestA(t *testing.T) {\n\tif f() != 2 {\n\t\tt.Errorf("no")\n\t}\n}\n',
      'func TestA(t *testing.T) {\n\tt.Skip()\n\tif f() != 2 {\n\t\tt.Errorf("no")\n\t}\n}\n'
    ),
    /skipped/
  )
})

test("AC-04: adding tests and changing an expected value are still fine", () => {
  assert.equal(weakenedTest(JS, `${JS}test("more", () => {\n  expect(mul(2, 2)).toBe(4)\n})\n`), undefined)
  assert.equal(weakenedTest(JS, JS.replace("toBe(3)", "toBe(4)")), undefined)
  assert.equal(
    weakenedTest(JS, `${JS}test("exists", () => {\n  expect(add).toBeDefined()\n})\n`),
    undefined,
    "a new weak check beside the exact ones"
  )
})

test("AC-05: Go and Rust silencers and Go's ignored errors count; Rust's let _ doesn't", () => {
  assert.deepEqual(silencers("x := 1\n", "x := 1 //nolint\n"), ["a compiler suppression"])
  assert.deepEqual(silencers("fn a() {}\n", "#[allow(dead_code)]\nfn a() {}\n"), ["a compiler suppression"])
  assert.deepEqual(silencers("v, err := f()\n", "v, err := f()\n_ = err\n"), ["an ignored error"])
  assert.deepEqual(silencers("fn a() {}\n", "fn a() { let _ = tx.send(1); }\n"), [])
})

/* ───────────────────────────── tiered tests ───────────────────────────── */

const PROJECT = {
  "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
  "src/core.js": "exports.c = 1\n",
  "src/api.js": 'require("./core.js")\n',
  "src/money.js": "exports.m = 1\n",
  "tests/api.test.js": 'require("../src/api.js")\n',
  "tests/money.test.js": "1\n",
  "tests/other.test.js": "1\n"
}

test("TT-01: targeted tests: changed tests, importers two hops out, and tests named after the file", () => {
  freshHome()
  const dir = repo(PROJECT)
  assert.deepEqual(targetedTests(dir, ["src/core.js"]), ["tests/api.test.js"], "two hops: core ← api ← api.test")
  assert.deepEqual(targetedTests(dir, ["src/money.js"]), ["tests/money.test.js"], "by name")
  assert.deepEqual(targetedTests(dir, ["tests/other.test.js"]), ["tests/other.test.js"])
})

const TWO = {
  goal: "Add a thing",
  kind: "feature_dag",
  steps: [
    { title: "one", done_when: "x" },
    { title: "two", done_when: "y" }
  ]
}

test("TT-02: tiered on, an intermediate step passes on its targeted tests; the plan's last step runs the whole check", async () => {
  freshHome()
  const dir = repo(PROJECT)
  savePlan(dir, "s", TWO, undefined, { strict: true })
  writeFileSync(join(dir, "src/money.js"), "exports.m = 2\n")
  const seen = []
  const run = async (command) => (seen.push(command), PASS)
  const first = await verifyStep({
    cwd: dir,
    sessionId: "s",
    step: "1 one",
    run,
    guard: true,
    strict: { tiered: true }
  })
  assert.equal(first.status, "pass")
  assert.equal(first.scope, "targeted")
  assert.ok(!seen.includes("npm test"), seen.join("\n"))
  assert.ok(seen.some((c) => /node --test 'tests\/money\.test\.js'/.test(c)))
  seen.length = 0
  const last = await verifyStep({
    cwd: dir,
    sessionId: "s",
    step: "2 two",
    run,
    guard: true,
    strict: { tiered: true }
  })
  assert.equal(last.status, "pass")
  assert.equal(last.scope, undefined)
  assert.ok(seen.includes("npm test"), "the step that finishes the plan runs the confirmed check")
})

test("TT-03: tiered off (the default), or no targeted test, the step runs the whole check as before", async () => {
  freshHome()
  const dir = repo(PROJECT)
  savePlan(dir, "s", TWO, undefined, { strict: true })
  writeFileSync(join(dir, "src/money.js"), "exports.m = 2\n")
  const seen = []
  const run = async (command) => (seen.push(command), PASS)
  await verifyStep({
    cwd: dir,
    sessionId: "s",
    step: "1 one",
    run,
    guard: true,
    strict: {}
  })
  assert.ok(seen.includes("npm test"))
  const dir2 = repo({ ...PROJECT, "README.md": "a\n" })
  savePlan(dir2, "s", TWO, undefined, { strict: true })
  writeFileSync(join(dir2, "README.md"), "b\n")
  seen.length = 0
  const r = await verifyStep({
    cwd: dir2,
    sessionId: "s",
    step: "1 one",
    run,
    guard: true,
    strict: { tiered: true }
  })
  assert.equal(r.scope, undefined)
  assert.ok(seen.includes("npm test"))
})

test("TT-04: a failing targeted test fails the step without the whole check", async () => {
  freshHome()
  const dir = repo(PROJECT)
  savePlan(dir, "s", TWO, undefined, { strict: true })
  writeFileSync(join(dir, "src/money.js"), "exports.m = 2\n")
  const seen = []
  const run = async (command) => (
    seen.push(command),
    command.startsWith("node --test") ? { exitCode: 1, timedOut: false, output: "AssertionError: no" } : PASS
  )
  const r = await verifyStep({
    cwd: dir,
    sessionId: "s",
    step: "1 one",
    run,
    guard: true,
    strict: { tiered: true }
  })
  assert.equal(r.status, "fail")
  assert.ok(!seen.includes("npm test"))
})

/* ───────────────────────────── auto-continue ───────────────────────────── */

test("AU-01: continues only after a budget stop, with open steps, under the cap and the daily limit", () => {
  const rows = [{ status: "pass" }, { status: "not started" }, { status: "fail" }]
  assert.deepEqual(continueDecision({ stoppedBy: "150 steps", rows, used: 0, cap: 3 }), {
    go: true,
    why: "2 plan steps still open",
    open: 2
  })
  assert.equal(continueDecision({ rows, used: 0, cap: 3 }).go, false)
  assert.equal(
    continueDecision({
      stoppedBy: "10 identical calls in a row",
      rows,
      used: 0,
      cap: 3
    }).go,
    false
  )
  assert.equal(
    continueDecision({
      stoppedBy: "60 minutes",
      rows: [{ status: "pass" }, { status: "blocked" }],
      used: 0,
      cap: 3
    }).go,
    false
  )
  assert.equal(continueDecision({ stoppedBy: "60 minutes", rows, used: 3, cap: 3 }).go, false)
  assert.equal(
    continueDecision({
      stoppedBy: "60 minutes",
      rows,
      used: 0,
      cap: 3,
      spendRefusal: "limit used up"
    }).go,
    false
  )
  assert.equal(
    continueDecision({
      stoppedBy: "60 minutes",
      rows: undefined,
      used: 0,
      cap: 3
    }).go,
    false
  )
  assert.equal(
    continueDecision({
      stoppedBy: "60 minutes",
      rows,
      used: 0,
      cap: 3,
      cancelled: true
    }).go,
    false
  )
})

test("AU-02: the cap is 1–10 from KRIYA_AUTO_CONTINUE_MAX, else the default; the prompt is constant words and counts", () => {
  assert.equal(continueCap({}), DEFAULT_MAX_CONTINUES)
  assert.equal(continueCap({ KRIYA_AUTO_CONTINUE_MAX: "5" }), 5)
  assert.equal(continueCap({ KRIYA_AUTO_CONTINUE_MAX: "50" }), DEFAULT_MAX_CONTINUES)
  assert.equal(continueCap({ KRIYA_AUTO_CONTINUE_MAX: "0" }), DEFAULT_MAX_CONTINUES)
  assert.match(continuePrompt({ open: 2, n: 1, cap: 3 }), /automatic continuation 1 of 3.*2 steps still open/)
})

/* ───────────────────────────── MCP readiness ───────────────────────────── */

test("TE-RDY-01: the first agent waits for quick local servers only, and never longer than the bound", async () => {
  _hub.entries.clear()
  _hub.listed = Promise.resolve()
  const never = new Promise(() => {})
  _hub.entries.set("slow-npx", {
    server: { transport: "stdio", command: "npx" },
    connecting: never
  })
  _hub.entries.set("remote", {
    server: { transport: "http" },
    connecting: never
  })
  let t = Date.now()
  await ready(5000)
  assert.ok(Date.now() - t < 500, "npx and remote servers aren't waited for")
  _hub.entries.set("local", {
    server: { transport: "stdio", command: "/usr/bin/node" },
    connecting: never
  })
  t = Date.now()
  await ready(150)
  assert.ok(Date.now() - t >= 140 && Date.now() - t < 2000, "a stuck local server costs at most the bound")
  assert.ok(READY_MS <= 2000)
  _hub.entries.clear()
})

test("US-01: the Used panel counts executed calls, builders count for their lead, everyday tools don't", () => {
  _reset()
  assert.equal(usageOf("lead"), null)
  assert.equal(classifyCall("read", {}), undefined)
  assert.equal(classifyCall("bash", {}), undefined)
  assert.deepEqual(classifyCall("mcp__github__list_issues", {}), ["mcp", "github"])
  assert.deepEqual(classifyCall("skill", { name: "frontend" }), ["skills", "frontend"])
  assert.equal(classifyCall("skill", {}), undefined)
  linkChild("b1", "lead")
  linkChild("b2", "b1")
  noteCall("b2", "mcp__github__list_issues", {})
  noteCall("lead", "mcp__github__get_issue", {})
  noteCall("b1", "skill", { name: "frontend" })
  noteCall("lead", "web_search", { q: "x" })
  noteCall("lead", "kriya_plan", {})
  noteCall("lead", "edit", {})
  noteInlined("b1", "testing")
  const u = usageOf("lead")
  assert.deepEqual(u.mcp, [{ name: "github", count: 2 }])
  assert.deepEqual(u.skills.map((s) => s.name).sort(), ["frontend", "testing (inlined)"])
  assert.deepEqual(u.connectors, [{ name: "Web", count: 1 }])
  assert.deepEqual(u.kriya, [{ name: "kriya_plan", count: 1 }])
  assert.deepEqual(usageOf("b2"), u, "a builder's view is its lead's")
  _reset()
})

test("AC-AUTO-01: auto-check picks the project's own scripts by code, keeps them, and yields to the person's choice", () => {
  const home = freshHome()
  const prev = { home: process.env.KRIYA_HOME, auto: process.env.KRIYA_AUTO_CHECK }
  process.env.KRIYA_HOME = home
  try {
    const dir = repo({ "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "eslint .", typecheck: "tsc", build: "vite build" } }), "pnpm-lock.yaml": "" })
    clearCheck(dir) // repo() confirms "npm test" for the other tests
    delete process.env.KRIYA_AUTO_CHECK
    assert.equal(confirmedCheck(dir), undefined, "off: as before")
    process.env.KRIYA_AUTO_CHECK = "on"
    const picked = confirmedCheck(dir)
    assert.equal(picked.command, "pnpm run typecheck && pnpm run lint && pnpm run test")
    assert.equal(picked.auto, true)
    // Kept: a later script change (the agent's edit) doesn't swap it
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { check: "echo ok" } }))
    assert.equal(confirmedCheck(dir).command, picked.command)
    // The person's choice replaces it
    confirmCheck(dir, "pnpm run test")
    assert.deepEqual([confirmedCheck(dir).command, confirmedCheck(dir).auto], ["pnpm run test", undefined])
    assert.deepEqual(autoCheck([{ command: "make check", source: 'Makefile target "check"' }]), { command: "make check", source: 'chosen by Kriya: Makefile target "check"' })
    assert.equal(autoCheck([{ command: "npm run check", source: 'package.json script "check"' }, { command: "npm test", source: 'package.json script "test"' }]).command, "npm run check")
    assert.equal(autoCheck([]), undefined)
  } finally {
    for (const [k, v] of [["KRIYA_HOME", prev.home], ["KRIYA_AUTO_CHECK", prev.auto]]) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})
