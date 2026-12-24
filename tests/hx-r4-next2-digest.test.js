import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { waveDEngines } from "../plugins/loop/index.js"
import { compactionDigest, MAX_EXTRA } from "../src/digest.js"
import { excerpt } from "../src/failure.js"
import { noteNamed } from "../src/named.js"
import { safeRealpath } from "../src/skill-switches.js"
import { firstFailure } from "../src/test-shape.js"
import { writeProgress } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Wave N2, H4-24 (Kriya-Tavi docs/kriya-harness/upgrade_4.0/FEATURES_NEXT.md): what a compaction must
// not lose, from Kriya's records only. The real DSH is in hx-r4-next2-run.test.js.

// The digest is late text, which reads the switch where the launcher sets it
process.env.KRIYA_CONTEXT_ENGINE = "on"

const RUNS = {
  node: ["npm test", `✔ adds (0.5ms)\n✖ subtracts (1.2ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n✖ failing tests:\n\ntest at tests/math.test.js:9:1\n✖ subtracts (1.2ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  1 !== 2\n      at TestContext.<anonymous> (file:///p/tests/math.test.js:10:10)\n`, "subtracts", /AssertionError/, "/p/tests/math.test.js:10"],
  vitest: ["npm test", ` FAIL  src/sum.test.ts > sum > adds\nAssertionError: expected 3 to be 4 // Object.is equality\n ❯ src/sum.test.ts:5:17\n\n Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)\n`, "src/sum.test.ts > sum > adds", /expected 3 to be 4/, "src/sum.test.ts:5"],
  jest: ["npm test", `FAIL src/sum.test.js\n  ● sum › adds\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 4\n    Received: 3\n\n      at Object.<anonymous> (src/sum.test.js:4:17)\n\nTests:       1 failed, 2 passed, 3 total\n`, "sum > adds", /expect\(received\)/, "src/sum.test.js:4"],
  pytest: ["make test", `F..\n=================================== FAILURES ===================================\n___ test_add ___\n    def test_add():\n>       assert add(1, 2) == 4\nE       assert 3 == 4\n\ntests/test_math.py:5: AssertionError\n=========================== short test summary info ============================\nFAILED tests/test_math.py::test_add - assert 3 == 4\n========================= 1 failed, 2 passed in 0.03s =========================\n`, "tests/test_math.py::test_add", /assert 3 == 4/, "tests/test_math.py:5"],
  go: ["make test", `=== RUN   TestAdd\n--- FAIL: TestAdd (0.00s)\n    math_test.go:9: add(1, 2) = 3, want 4 // Error\nFAIL\nFAIL\texample.com/m\t0.002s\n`, "TestAdd", /want 4/, "math_test.go:9"],
  cargo: ["make test", `running 2 tests\ntest tests::adds ... FAILED\n\nfailures:\n\n---- tests::adds stdout ----\nthread 'tests::adds' panicked at src/lib.rs:10:9:\nassertion \`left == right\` failed\n  left: 3\n right: 4\n\nfailures:\n    tests::adds\n\ntest result: FAILED. 1 passed; 1 failed; 0 ignored\n`, "tests::adds", /panicked/, "src/lib.rs:10"],
}

test("H4-24a: the first failing test of the six runners, from the whole output and from the part a record keeps", () => {
  for (const [runner, [command, output, name, assertion, at]] of Object.entries(RUNS))
    for (const [kind, text] of [["whole", output], ["excerpt", excerpt(output)], ["in kriya_verify's words", `Step "1" fails: \`${command}\` exited 1. 3 attempts left.\n\nFailure class: assertion.\n\n${excerpt(output)}`]]) {
      const f = firstFailure(command, text)
      assert.equal(f?.name, name, `${runner}, ${kind}: ${JSON.stringify(f)}\n${text}`)
      // Jest's assertion stands alone, and the kept part leaves it out: then nothing is quoted in its place
      if (runner === "jest" && kind !== "whole") assert.equal(f.assertion, undefined)
      else assert.match(f.assertion ?? "", assertion, `${runner}, ${kind}`)
      assert.equal(f.at, at, `${runner}, ${kind}`)
    }
  assert.equal(firstFailure("make", "make: *** [all] Error 2"), undefined)
})

test("H4-24b: the digest's words: the test, its assertion, its place and time; names not found; sizes; at most 1,500 characters more, secrets out", () => {
  const base = { constraints: ["Never touch migrations."], compacted: true, steps: [{ n: 1, title: "Fix", status: "fail" }], files: ["src/a.js"] }
  const failing = { command: "npm test", step: "1 Fix", at: "2026-12-23T10:15:00.000Z", test: { name: "subtracts", assertion: "1 !== 2", at: "tests/math.test.js:10" } }
  const text = compactionDigest({ ...base, failing, named: [{ text: "parseDate()", state: "missing", why: "parseDate isn't in the changed files" }, { text: "--dry-run", state: "waiting" }], changes: [{ path: "src/a.js", added: 12, deleted: 3 }, { path: "logo.png", binary: true }] })
  assert.match(text, /Last failing check: step 1 Fix, `npm test` \(2026-12-23 10:15 UTC\)\./)
  assert.match(text, /subtracts/)
  assert.match(text, /1 !== 2/)
  assert.match(text, /tests\/math\.test\.js:10/)
  assert.match(text, /parseDate isn't in the changed files/)
  assert.match(text, /--dry-run/)
  assert.match(text, /src\/a\.js \+12 −3/)
  assert.match(text, /logo\.png \(binary\)/)
  const plain = compactionDigest({ ...base, failing: { command: "npm test", step: "1 Fix" } })
  assert.match(plain, /Last failing check: step 1 Fix, `npm test`\.$/, "as before")
  const huge = compactionDigest({ ...base, failing: { ...failing, test: { name: "n".repeat(900), assertion: "a".repeat(900), at: `${"d/".repeat(300)}x.js:1` } }, named: Array.from({ length: 60 }, (_, i) => ({ text: `name${i}`.repeat(30), state: "missing", why: "w".repeat(300) })), changes: Array.from({ length: 300 }, (_, i) => ({ path: `src/some/long/folder/file-${i}.ts`, added: i, deleted: i })) })
  assert.ok(huge.length - plain.length <= MAX_EXTRA, String(huge.length - plain.length))
  assert.match(huge, /… and \d+ more files?$/)
  assert.match(huge, /a{50}/, "a long name leaves room for the assertion")
  assert.match(huge, /\bname0/, "and for the names")
  assert.match(huge, /file-0\.ts/, "and for the files")
  const leaky = compactionDigest({ ...base, failing: { ...failing, test: { name: "logs in", assertion: "expected token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 to be ok" } } })
  assert.doesNotMatch(leaky, /ghp_abcdefghijklmnopqrstuvwxyz0123456789/)
  assert.doesNotMatch(compactionDigest({ ...base, compacted: false, failing, named: [{ text: "x", state: "missing" }], changes: [{ path: "a", added: 1, deleted: 0 }] }), /Plan|failing|changes/i, "nothing of it before a compaction")
})

/** The engine with a stand-in for DSH: sessions, events and the digest's own text */
function engine({ cwd, run }) {
  const on = {}
  let entry
  const ctx = { get: (k) => (k === "kriyaFilters" ? { clean: async (_e, r) => r.content } : k === "profileContext" ? { name: "kriya-run" } : undefined), on: (name, fn) => (on[name] ??= []).push(fn), systemPrompt: { section() {}, context: (e) => e.name === "kriya:digest" && (entry = e) }, tools: { schemas: () => [] } }
  const host = { cwd: async () => cwd, run }
  waveDEngines(ctx, { host, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on" } })
  return (id) => {
    const agent = { id, options: {}, session: { id, header: { cwd } } }
    const say = (text) => on["agent/inbox/inserted"].forEach((fn) => fn({ agent, message: { source: { kind: "user" }, content: [{ type: "text", text }] } }))
    return {
      say,
      check: (command) => host.run(command, { agent }, cwd),
      verify: (status, output = "") => on["tools/result"].forEach((fn) => fn({ name: "kriya_verify", agent, arguments: {} }, { value: { status, command: "npm test", step: "1 Fix", output }, content: [{ type: "text", text: output }] })),
      async shell(command, output, exitCode) {
        const result = { value: { kind: "foreground", exitCode, signal: null, timedOut: false, stdout: { text: output, truncated: false }, stderr: { text: "", truncated: false } }, content: [{ type: "text", text: output }] }
        const hooks = [...on["tools/post-execute"]]
        const next = async () => (hooks.length ? hooks.shift()({ name: "bash", agent, arguments: { command } }, result, next) : { kind: "accept" })
        await next()
      },
      compact: () => on["session/event"].forEach((fn) => fn(agent.session, { type: "compaction/end", data: {} })),
      digest: () => entry.text({ scope: agent }),
    }
  }
}
const repo = (files = { "a.js": "one\ntwo\nthree\n" }) => {
  freshHome()
  const cwd = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-n2d-")))
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" })
  git("init", "-q")
  for (const [name, body] of Object.entries(files)) writeFileSync(join(cwd, name), body)
  git("add", "-A")
  git("-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "start")
  return cwd
}

test("H4-24c: fail, compact: the very next text names the test and the assertion; a later pass takes it out at once", () => {
  const s = engine({ cwd: repo() })("s1")
  s.say("Fix it. You must not change the API.")
  s.verify("fail", RUNS.node[1])
  assert.doesNotMatch(s.digest(), /subtracts/, "before a compaction the conversation has it")
  s.compact()
  assert.match(s.digest(), /subtracts[\s\S]*AssertionError[\s\S]*tests\/math\.test\.js:10/)
  const same = s.digest()
  assert.equal(s.digest(), same, "the same bytes while nothing happens")
  s.verify("pass")
  assert.doesNotMatch(s.digest(), /subtracts/)
  assert.match(s.digest(), /Last failing check: none\./)
  // Pass, then compact
  s.compact()
  assert.doesNotMatch(s.digest(), /subtracts/)
  // Another failure after the compaction is in the conversation: the old one isn't shown in its place
  s.verify("fail", RUNS.node[1])
  s.compact()
  s.verify("fail", RUNS.node[1].replaceAll("subtracts", "divides"))
  assert.doesNotMatch(s.digest(), /subtracts|Last failing check: none/)
})

test("H4-24d: a test the agent ran in the shell counts too, and the same command passing takes it out", async () => {
  const s = engine({ cwd: repo() })("s1")
  await s.shell("node --test", RUNS.node[1], 1)
  s.compact()
  assert.match(s.digest(), /`node --test` \(\d{4}-\d\d-\d\d \d\d:\d\d UTC\)[\s\S]*subtracts/)
  await s.shell("ls", "a.js\n", 0)
  assert.match(s.digest(), /subtracts/, "another command says nothing about it")
  await s.shell("node --test", "✔ subtracts (1ms)\nℹ pass 1\nℹ fail 0\n", 0)
  assert.doesNotMatch(s.digest(), /subtracts/)
})

test("H4-24e: a failure of another session never shows, and a resumed session finds its own on disk", () => {
  const cwd = repo()
  const open = engine({ cwd })
  const [a, b] = [open("s1"), open("s2")]
  a.verify("fail", RUNS.node[1])
  b.compact()
  assert.doesNotMatch(b.digest(), /subtracts/)
  assert.match(b.digest(), /Last failing check: none\./)
  // What an earlier process recorded
  const run = (status, at) => ({ at, step: "1 Fix", command: "npm test", status, exitCode: status === "pass" ? 0 : 1, ...(status === "fail" && { sig: "x", excerpt: excerpt(RUNS.node[1]) }) })
  writeProgress(cwd, "s3", { version: 1, sessionId: "s3", runs: [run("fail", "2026-12-20T08:00:00.000Z")] })
  const c = open("s3")
  c.compact()
  assert.match(c.digest(), /2026-12-20 08:00 UTC[\s\S]*subtracts/)
  const d = open("s4")
  d.compact()
  assert.doesNotMatch(d.digest(), /subtracts/, "the project's latest session isn't this one")
  writeProgress(cwd, "s5", { version: 1, sessionId: "s5", runs: [run("fail", "2026-12-20T08:00:00.000Z"), run("pass", "2026-12-20T09:00:00.000Z")] })
  const e = open("s5")
  e.compact()
  assert.doesNotMatch(e.digest(), /subtracts/)
})

test("H4-24f: named items not found yet and the size of each change, from this session's records and Git", () => {
  const cwd = repo()
  const s = engine({ cwd })("s1")
  noteNamed(cwd, "s1", ["Add a function `parseInvoice()` and create `src/invoice.js`."])
  noteNamed(cwd, "s2", ["Add a function `otherSession()`."])
  writeFileSync(join(cwd, "a.js"), "one\n2\nthree\nfour\n")
  writeFileSync(join(cwd, "new.js"), "x\ny\n")
  s.compact()
  const text = s.digest()
  assert.match(text, /parseInvoice/)
  assert.match(text, /src\/invoice\.js/)
  assert.doesNotMatch(text, /otherSession/)
  assert.match(text, /a\.js \+2 −1/)
  assert.match(text, /new\.js \+2 −0/)
  // Frozen until the next compaction: what changed since is in the conversation
  writeFileSync(join(cwd, "a.js"), "one\n")
  assert.equal(s.digest(), text)
})

test("H4-24g: the assertion comes from the check's whole output, which the kept part can lack", async () => {
  const s = engine({ cwd: repo(), run: async () => ({ exitCode: 1, output: RUNS.jest[1] }) })("s1")
  assert.equal((await s.check("npm test")).exitCode, 1, "the check's answer is passed on")
  s.verify("fail", excerpt(RUNS.jest[1]))
  s.compact()
  assert.match(s.digest(), /"sum > adds": expect\(received\)\.toBe\(expected\).*, at src\/sum\.test\.js:4/)
})
