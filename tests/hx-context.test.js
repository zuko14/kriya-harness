import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { test } from "node:test"

import { cacheTracker, engineView, handler, skillSavings } from "../plugins/context/index.js"
import { compactionDigest, constraintsOf, MAX_CONSTRAINTS } from "../src/digest.js"
import { readDedup } from "../src/read-cache.js"
import { detectRunner, shapeTestOutput } from "../src/test-shape.js"
import { freshHome } from "./helpers.js"

// HXT-CTX-01…06 (Harness 3.0 HX11, PERFORMANCE_ENGINE §3, UX_SPEC §10)

const LONG = "x".repeat(60)
const sections = (over = {}) => new Map(Object.entries({ "harness:identity": `You are the harness. ${LONG}`, "tool:bash": `Bash guidance ${LONG}`, "kriya:loop-state": `Plan state ${LONG}`, ...over }))
const req = (secs, tools = [{ name: "read", description: "Read", parameters: {} }]) => ({ messages: [{ role: "system", content: [...secs.values()].join("\n") }], tools })

test("HXT-CTX-01: the cache meter per request and per session; no cache field is 'not reported', never 0 %", () => {
  const t = cacheTracker({ sections: sections() })
  t.request("s", req(sections()))
  t.usage("s", { inputTokens: 200, cacheReadTokens: 800, cacheWriteTokens: 0, outputTokens: 10 })
  t.request("s", req(sections()))
  t.usage("s", { inputTokens: 100, cacheReadTokens: 900, outputTokens: 10 })
  const v = t.view("s")
  assert.deepEqual(v.request, { cached: 900, input: 1000, percent: 90 })
  assert.deepEqual(v.session, { cached: 1700, input: 2000, percent: 85 })
  const u = cacheTracker({ sections: sections() })
  u.request("p", req(sections()))
  u.usage("p", { inputTokens: 500, outputTokens: 5 })
  assert.deepEqual(u.view("p").request, { cached: null, input: 500, percent: null })
  assert.equal(u.view("p").session, null)
})

test("HXT-CTX-02: a stable section changing mid-session is a cache:break; a tool list that only gained tools is cache:expose", () => {
  const events = []
  const live = sections()
  const t = cacheTracker({ sections: live, onEvent: (id, e) => events.push(e) })
  t.request("s", req(live))
  assert.deepEqual(events, [], "the first request records nothing")
  live.set("kriya:loop-state", `Plan state changed ${LONG}`)
  t.request("s", req(live))
  assert.deepEqual(events, [], "late sections change by design")
  live.set("tool:bash", `Bash guidance, edited by a plugin ${LONG}`)
  t.request("s", req(live))
  assert.deepEqual(events, [{ event: "break", section: "tool:bash" }])
  const tools = [{ name: "read", description: "Read", parameters: {} }]
  t.request("s", req(live, [...tools, { name: "mcp__a__b", description: "B", parameters: {} }].sort((a, b) => a.name.localeCompare(b.name))))
  assert.deepEqual(events.at(-1), { event: "expose", tool: "mcp__a__b" })
  t.request("s", req(live, [{ name: "read", description: "Read changed", parameters: {} }]))
  assert.deepEqual(events.at(-1), { event: "break", section: "tools" })
  assert.equal(t.view("s").breaks.length, 3)
})

test("HXT-CTX-03: read de-dup: same path, range and content → a pointer; changed, fresh, compacted or edited → full", () => {
  const d = readDedup()
  const read = (over = {}) => d.check({ session: "s", path: "/p/a.js", offset: 1, end: 3, text: "a\nb\nc", ...over })
  d.tick("s")
  assert.equal(read(), undefined)
  d.tick("s")
  assert.match(read(), /^Unchanged since step 1 \(sha256 [0-9a-f]{12}\): \/p\/a\.js, lines 1–3/)
  assert.equal(read({ text: "a\nB\nc" }), undefined, "changed content")
  assert.equal(read({ text: "a\nB\nc", fresh: true }), undefined, "fresh")
  assert.match(read({ text: "a\nB\nc" }), /Unchanged/)
  assert.equal(read({ end: 2 }), undefined, "another range")
  d.compacted("s")
  assert.equal(read({ text: "a\nB\nc" }), undefined, "after a compaction")
  d.changed("s", "/p/a.js")
  assert.equal(read({ text: "a\nB\nc" }), undefined, "after an edit")
  assert.equal(d.check({ session: "other", path: "/p/a.js", offset: 1, end: 3, text: "a\nB\nc" }), undefined, "per session")
})

test("HXT-CTX-04: the digest quotes the person's constraints verbatim (≤ 20) and adds the ledger after a compaction", () => {
  const msgs = ["Fix the login bug. You must not change the public API. Keep it short.", "Never touch migrations.\nAlways run the tests first. Use tabs."]
  const c = constraintsOf(msgs)
  assert.deepEqual(c, ["You must not change the public API.", "Never touch migrations.", "Always run the tests first."])
  assert.equal(constraintsOf(Array.from({ length: 40 }, (_, i) => `Item ${i} must stay.`)).length, MAX_CONSTRAINTS)
  assert.equal(compactionDigest({}), "")
  const before = compactionDigest({ constraints: c })
  for (const line of c) assert.ok(before.includes(line))
  assert.doesNotMatch(before, /Plan:/)
  const after = compactionDigest({ constraints: c, compacted: true, steps: [{ n: 1, title: "Fix", status: "fail" }], files: ["src/a.js"], failing: { command: "npm test", step: "1 Fix" } })
  assert.match(after, /Plan: 1\. Fix \(fail\)/)
  assert.match(after, /Files touched: src\/a\.js/)
  assert.match(after, /Last failing check: step 1 Fix, `npm test`/)
})

const RUNS = {
  node: ["node --test", `✔ adds (0.5ms)\n✖ subtracts (1.2ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n✖ failing tests:\n\ntest at tests/math.test.js:9:1\n✖ subtracts (1.2ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  1 !== 2\n      at TestContext.<anonymous> (file:///p/tests/math.test.js:10:10)\n`, "subtracts", "tests/math.test.js:10"],
  vitest: ["npx vitest run", ` FAIL  src/sum.test.ts > sum > adds\nAssertionError: expected 3 to be 4 // Object.is equality\n ❯ src/sum.test.ts:5:17\n\n Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)\n`, "src/sum.test.ts > sum > adds", "src/sum.test.ts:5"],
  jest: ["npx jest", `  ● sum › adds\n\n    expect(received).toBe(expected) // Object.is equality\n\n      at Object.<anonymous> (src/sum.test.js:4:17)\n\nTests:       1 failed, 2 passed, 3 total\n`, "sum > adds", "src/sum.test.js:4"],
  pytest: ["pytest -q", `F..\n=================================== FAILURES ===================================\n___ test_add ___\n    def test_add():\n>       assert add(1, 2) == 4\nE       assert 3 == 4\n\ntests/test_math.py:5: AssertionError\n=========================== short test summary info ============================\nFAILED tests/test_math.py::test_add - assert 3 == 4\n========================= 1 failed, 2 passed in 0.03s =========================\n`, "tests/test_math.py::test_add", "tests/test_math.py:5"],
  go: ["go test ./...", `--- FAIL: TestAdd (0.00s)\n    math_test.go:9: add(1, 2) = 3, want 4\nFAIL\nFAIL\texample.com/m\t0.002s\n`, "TestAdd", "math_test.go:9"],
  cargo: ["cargo test", `running 2 tests\ntest tests::adds ... FAILED\ntest tests::subs ... ok\n\nfailures:\n\n---- tests::adds stdout ----\nthread 'tests::adds' panicked at src/lib.rs:10:9:\nassertion \`left == right\` failed\n  left: 3\n right: 4\n\nfailures:\n    tests::adds\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored\n`, "tests::adds", "src/lib.rs:10"],
}

test("HXT-CTX-05: failing runs of the six runners are shaped; the full output is saved; unknown runners and passes are left alone", () => {
  const home = freshHome()
  for (const [runner, [command, output, name, at]] of Object.entries(RUNS)) {
    assert.equal(detectRunner(command, output), runner, runner)
    const s = shapeTestOutput({ command, output, exitCode: 1, session: "sess-1", home })
    assert.ok(s, runner)
    assert.equal(s.runner, runner)
    assert.match(s.text, /1 failed/, runner)
    assert.ok(s.text.includes(`✖ ${name}`), `${runner}: ${s.text}`)
    assert.ok(s.text.includes(at), `${runner}: ${s.text}`)
    assert.ok(s.text.length < output.length + 200)
    assert.ok(existsSync(s.path) && s.path.startsWith(join(home, "out", "sess-1") + sep) && s.path.endsWith(".log"))
    assert.equal(readFileSync(s.path, "utf8"), output)
    assert.ok(s.text.includes(s.path))
  }
  assert.equal(shapeTestOutput({ command: "make check", output: "boom", exitCode: 2, session: "s", home }), undefined)
  assert.equal(shapeTestOutput({ command: "npx jest", output: RUNS.jest[1], exitCode: 0, session: "s", home }), undefined)
})

test("HXT-CTX-06: the Context tab: on → an engine block; off → exactly the 2.6.0 keys", async () => {
  const base = { live: () => ({ header: { cwd: "/nowhere" } }), window: () => 1000, skills: async () => [{ name: "pdf", description: "Read PDFs" }, { name: "docx", description: "Word files" }], mcp: () => [] }
  const off = await handler(base)(new Request("http://x/api/kriya.context?session=s1"))
  assert.deepEqual(Object.keys(off).sort(), ["context", "live", "mcp", "skills", "used"])
  const tracker = cacheTracker({ sections: new Map() })
  tracker.request("s1", { messages: [], tools: [] })
  tracker.usage("s1", { inputTokens: 10, cacheReadTokens: 90 })
  const home = freshHome()
  const on = await handler({ ...base, engine: (id, session, installed, last) => engineView({ id, session, installed, last, tracker, home, env: {} }) })(new Request("http://x/api/kriya.context?session=s1"))
  assert.deepEqual(Object.keys(on.engine).sort(), ["cache", "forecast", "skillsOff", "spend", "toolSearch"])
  assert.equal(on.engine.cache.session.percent, 90)
  assert.equal(on.engine.forecast.basis, "rough")
  assert.equal(on.engine.forecast.costMicroUsd, null)
  assert.deepEqual(on.engine.spend, { side: 0, children: 0 })
  // PT-SKL-02: skills off for this project save their catalogue line on every request
  assert.deepEqual(skillSavings([{ name: "pdf", description: "Read PDFs" }, { name: "docx", description: "Word files" }], new Map([["pdf", "here"]])), { off: 1, tokens: Math.ceil(("Read PDFs".length + 3 + 4) / 4) })
})
