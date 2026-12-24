import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { modeEndHook, recheckHook } from "../plugins/loop/index.js"
import { answer, handler } from "../plugins/progress/index.js"
import { exitSession } from "../src/exit-checks.js"
import { makeReceipt, verifyReceipt } from "../src/receipts.js"
import { projectRoot } from "../src/skill-switches.js"
import { confirmCheck, currentVerdict, readProgress, sessionReport, verifyStep, workTree } from "../src/verify.js"
import { git, put, repo, run } from "./fixtures/hx/exits.js"

// Harness 4.x Wave N4, H4-38 at the turn's end: one more turn for a failed exit check, one more look, the person told,
// and the verdict never touched. The hook is the real one, on a real repository; only DSH is left out.

const PKG = JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } })
const BAD = "export const sum = (a, b) => a - b\n"
const GOOD = "export const sum = (a, b) => a + b\n"
const testOf = (a, b, want) => `import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { sum } from "../src/sum.js"\ntest("sum ${a} ${b}", () => assert.equal(sum(${a}, ${b}), ${want}))\n`

/** One session in a mode, turn by turn: `work` is what the agent does before each stop */
function session(dir, policy, { id = "turn" } = {}) {
  const steers = []
  const notes = []
  const agent = { id, session: { id }, steer: (m) => steers.push(m) }
  const exits = exitSession({ root: projectRoot })
  const shell = (command, limits) => run(command, limits?.workdir ?? dir)
  let start
  let text = ""
  const host = {
    policy: () => policy,
    cwd: async () => dir,
    start: () => start,
    check: () => verifyStep({ cwd: dir, sessionId: id, step: "turn end", run: shell }),
    text: () => text,
    used: () => new Set(),
    has: () => true,
    baseline: () => undefined,
    exits: (_exec, cwd, p, more) => exits.look(agent, cwd, p, { ...more, request: "", run: shell }),
    record: (_a, _c, kind, fields) => notes.push({ kind, ...fields }),
    message: (said) => said,
  }
  const stopping = [modeEndHook(host), recheckHook({ cwd: host.cwd, message: host.message })]
  let turn = 0
  return {
    ...{ agent, steers, notes, exits },
    /** @param {(() => void)[]} work what is done before each stop of this turn */
    async turn(...work) {
      turn++
      start = await workTree(dir)
      await exits.begin(agent, dir, policy.mode)
      for (const step of work) {
        text = (await step()) ?? ""
        for (const hook of stopping) await hook({ agent, turn })
      }
    },
    kept: () => readProgress(projectRoot(dir), id).exits,
  }
}
const DEBUG = { mode: "debug", verify: "required", contract: "none", paths: [], exit: ["repro"] }
function project() {
  const dir = repo({ "package.json": PKG, "src/sum.js": BAD, "test/zero.test.js": testOf(2, 0, 2) })
  confirmCheck(dir, "node --test")
  return dir
}

test("H4-38d: a failed exit check asks once, is looked at once more, and the record has what the last look said", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await s.turn(
    () => put(dir, { "src/sum.js": GOOD }),
    () => put(dir, { "test/sum.test.js": testOf(2, 3, 5) }),
    () => {}
  )
  assert.equal(s.steers.filter((m) => /repro: no reproduction/.test(m)).length, 1)
  assert.deepEqual(s.notes.find((n) => n.kind === "turn-end").issues, ["exit:repro"])
  assert.equal(s.kept().results[0].state, "pass", s.kept().results[0].why)
  // The test written after the pass made it stale: Kriya's older question comes first, the second look after it
  assert.equal(s.steers.length, 2)
  assert.match(s.steers[1], /Files changed after the last passing/)
})

test("H4-38e: still not shown after the one more turn: no second demand, the person sees it, and no verdict moves", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await s.turn(
    () => put(dir, { "src/sum.js": GOOD }),
    () => "No reproduction: I couldn't show it.",
    () => {}
  )
  assert.equal(s.steers.length, 1)
  assert.equal(s.kept().results[0].state, "failed")
  // The project's check passed, and that is all "verified" ever said; the exit check sits beside it
  assert.equal((await currentVerdict(dir, "turn")).status, "verified")
  const report = await sessionReport(dir, "turn")
  assert.equal(report.status, "verified")
  assert.equal(report.exits.results[0].state, "failed")
  assert.equal(report.exits.stale, undefined)
  const page = await (await answer(handler({ folderOf: async () => dir }), new Request("http://x/?session=turn"))).json()
  assert.deepEqual([page.exits.mode, page.exits.results[0].title, page.exits.results[0].state], ["debug", "A test shows the bug", "failed"])
  assert.equal(page.verdict.status, "verified")
  put(dir, { "src/sum.js": `${GOOD}// later\n` })
  assert.equal((await sessionReport(dir, "turn")).exits.stale, true)
  assert.match(readFileSync(join(process.env.KRIYA_HOME, "progress", (await import("../src/runrecord.js")).projectKey(dir), "turn.md"), "utf8"), /At the end of the turn \(debug\)[\s\S]*repro: failed/)
})

test("H4-38f: the test that comes a turn later is judged against the code before the fix", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await s.turn(() => put(dir, { "src/sum.js": GOOD }), () => {})
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "the fix, by the person")
  await s.turn(() => put(dir, { "test/sum.test.js": testOf(2, 3, 5) }))
  assert.equal(s.kept().results[0].state, "pass", s.kept().results[0].why)
  // Shown: the next turn starts from the files as they are again
  await s.turn(() => put(dir, { "src/sum.js": `${GOOD}export const two = 2\n` }))
  assert.equal(s.kept().results[0].state, "failed")
})

test("H4-38g: a question after the work neither asks for anything nor takes the result away", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await s.turn(() => put(dir, { "src/sum.js": GOOD, "test/sum.test.js": testOf(2, 3, 5) }))
  assert.equal(s.kept().results[0].state, "pass")
  await s.turn(() => "It adds two numbers.")
  assert.equal(s.kept().results[0].state, "pass")
  const open = project()
  const t = session(open, DEBUG)
  await t.turn(() => put(open, { "src/sum.js": GOOD }), () => {})
  const asked = t.steers.length
  await t.turn(() => "It adds two numbers.")
  assert.equal(t.steers.length, asked)
  assert.equal(t.kept().results[0].state, "failed")
})

test("H4-38h: nothing to look at is \"not checked\" and asks nothing; a bug nobody could reproduce says so", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await s.turn(() => "I tried the steps and it adds up every time.")
  assert.deepEqual(s.steers, [])
  assert.equal(s.kept().results[0].state, "not checked")
  assert.match(s.kept().results[0].why, /^no reproduction/)
  // Read only: nothing was saved at the start, so nothing is looked at
  s.exits.forget(s.agent)
  assert.equal((await s.exits.look(s.agent, dir, DEBUG, { text: "", offered: true })).at(0).state, "not checked")
})

test("H4-38i: exit checks sit beside the runs: a receipt made before them still verifies", async () => {
  const dir = project()
  const s = session(dir, DEBUG)
  await verifyStep({ cwd: dir, sessionId: "turn", run: (c) => run(c, dir) })
  const { files } = makeReceipt(dir, "turn")
  const text = readFileSync(files.json, "utf8")
  await s.turn(() => "Nothing found.")
  assert.ok(s.kept())
  assert.deepEqual(verifyReceipt(text), { ok: true, problems: [] })
})

test("H4-38j: a mode whose check is about the project's tests runs them, whatever it says of verifying; without a check it's not checked", async () => {
  const dir = project()
  const s = session(dir, { ...DEBUG, verify: "none" })
  await s.turn(() => put(dir, { "src/sum.js": GOOD, "test/sum.test.js": testOf(2, 3, 5) }))
  assert.equal(s.kept().results[0].state, "pass", s.kept().results[0].why)
  const bare = repo({ "a.js": "1\n" })
  const t = session(bare, DEBUG)
  await t.turn(() => put(bare, { "a.js": "2\n" }))
  assert.equal(t.kept().results[0].state, "not checked")
  assert.deepEqual(t.steers, [])
})

test("H4-38k: lines to confirm are asked about once, and what the answer names is off the list", async () => {
  const dir = repo({ "tax.js": "export const rate = 1\n" })
  git(dir, "checkout", "-qb", "theirs")
  put(dir, { "tax.js": "export const rate = 2\n" })
  git(dir, "commit", "-qam", "theirs")
  git(dir, "checkout", "-q", "main")
  put(dir, { "tax.js": "export const rate = 3\n" })
  git(dir, "commit", "-qam", "ours")
  git(dir, "merge", "theirs")
  const s = session(dir, { mode: "resolve", verify: "none", contract: "none", paths: [], exit: ["resolved"] })
  await s.turn(
    () => put(dir, { "tax.js": "export const rate = 3\n" }),
    () => "Kept 3; theirs' tax.js:1 is the old rate."
  )
  assert.equal(s.steers.length, 1)
  assert.match(s.steers[0], /from theirs, tax\.js:1 isn't in the result/)
  assert.doesNotMatch(s.steers[0], /must show/)
  assert.deepEqual([s.kept().results[0].state, s.kept().results[0].confirm], ["pass", undefined])
})
