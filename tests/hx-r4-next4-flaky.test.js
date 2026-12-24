import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { verifyTool } from "../plugins/loop/index.js"
import { handler } from "../plugins/progress/index.js"
import { failingTests, flakyText, rerunAlone } from "../src/flaky.js"
import { makeReceipt, receiptMarkdown, verifyReceipt } from "../src/receipts.js"
import { projectRoot } from "../src/skill-switches.js"
import { confirmCheck, readProgress, sessionReport, verdict, verifyStep, writeProgress } from "../src/verify.js"
import { git, put, repo, run as shell } from "./fixtures/hx/exits.js"
import { freshHome } from "./helpers.js"

// Harness 4.x Wave N4, H4-32: the same files and the same command with two answers. Read from the runs that were made
// anyway, said in words, never turned into a pass

const PKG = JSON.stringify({ name: "p", type: "module", scripts: { test: "node --test" } })
const HEAD = 'import { test } from "node:test"\nimport assert from "node:assert/strict"\n'
const V2 = { readOnly: false }
const run = (dir) => (command, limits) => shell(command, limits?.workdir ?? dir)

/** A test that fails on its 1st, 3rd, 5th … run; its counter is outside the project, so the files never change */
function everySecond() {
  const file = join(mkdtempSync(join(tmpdir(), "kriya-count-")), "n")
  writeFileSync(file, "0")
  return `${HEAD}import { readFileSync, writeFileSync } from "node:fs"\ntest("sometimes", () => {\n  const file = ${JSON.stringify(file)}\n  const n = Number(readFileSync(file, "utf8")) + 1\n  writeFileSync(file, String(n))\n  assert.equal(n % 2, 0)\n})\n`
}
const always = `${HEAD}test("never", () => assert.equal(1, 2))\n`

function project(files, check = "node --test") {
  freshHome()
  const dir = repo({ "package.json": PKG, "README.md": "one\n", ...files })
  confirmCheck(dir, check)
  let minute = 0
  const now = () => new Date(Date.UTC(2026, 11, 24, 5, minute++))
  const verify = (more = {}) => verifyStep({ cwd: dir, sessionId: "s", step: "one", v2: V2, now, run: run(dir), ...more })
  return { dir, now, verify, runs: () => readProgress(projectRoot(dir), "s").runs, progress: () => readProgress(projectRoot(dir), "s"), alone: (more = {}) => rerunAlone({ cwd: dir, sessionId: "s", now, run: run(dir), ...more }) }
}
const BOTH = /^This check gave both answers on the same files \(\d\d:\d\d fail, \d\d:\d\d pass\)$/

test("H4-32a: a check that fails every second time says so on the pass, by record and with no run of its own", async () => {
  const p = project({ "test/some.test.js": everySecond() })
  let made = 0
  const counted = (...args) => (made++, run(p.dir)(...args))
  const first = await p.verify({ run: counted })
  assert.deepEqual([first.status, first.flaky], ["fail", undefined])
  assert.doesNotMatch(first.output, /both answers/)
  const second = await p.verify({ run: counted })
  assert.equal(second.status, "pass")
  assert.match(second.flaky, BOTH)
  assert.equal(made, 2)
  // The other way round, the agent reads it with the failure, in time order
  const third = await p.verify()
  assert.equal(third.status, "fail")
  assert.match(third.output, /This check gave both answers on the same files \(\d\d:\d\d pass, \d\d:\d\d fail\)$/)
})

test("H4-32b: it never makes a pass: a flaky failure uses an attempt and leaves the verdict failed", async () => {
  const p = project({ "test/some.test.js": everySecond() })
  await p.verify()
  await p.verify()
  const third = await p.verify()
  assert.deepEqual([third.status, third.attempts, third.attemptsLeft], ["fail", 3, 2])
  const runs = p.runs()
  assert.equal(verdict({ runs }).status, "failed")
  // The mark changes no verdict anywhere
  assert.deepEqual(verdict({ runs: runs.map(({ flaky, ...r }) => r) }), verdict({ runs }))
})

test("H4-32c: a check that always fails is never called flaky, and one that fails after an edit isn't either", async () => {
  const broken = project({ "test/never.test.js": always })
  for (let i = 0; i < 3; i++) assert.equal((await broken.verify()).flaky, undefined)
  assert.ok(broken.runs().every((r) => !r.flaky && !/both answers/.test(r.excerpt ?? "")))

  const p = project({ "src/n.js": "export const n = 1\n", "test/n.test.js": `${HEAD}import { n } from "../src/n.js"\ntest("n", () => assert.equal(n, 1))\n` })
  assert.equal((await p.verify()).status, "pass")
  put(p.dir, { "src/n.js": "export const n = 2\n" })
  const after = await p.verify()
  assert.deepEqual([after.status, after.flaky], ["fail", undefined])
  assert.doesNotMatch(after.output, /both answers/)
})

test("H4-32d: what isn't the check's own answer on these files is no evidence: a missing tool, the originals' run, a refusal, a red step, another command", async () => {
  const p = project({ "test/ok.test.js": `${HEAD}test("ok", () => assert.ok(true))\n` })
  await p.verify()
  const [passed] = p.runs()
  const before = (over) => {
    writeProgress(projectRoot(p.dir), "s", { ...p.progress(), runs: [{ ...passed, status: "fail", exitCode: 1, kind: "assertion", ...over }] })
    return p.verify().then((r) => r.flaky)
  }
  assert.match(await before({}), BOTH)
  for (const over of [{ kind: "environment", exitCode: 127 }, { kind: "tests changed", weakened: ["test/ok.test.js"] }, { kind: "no reproduction" }, { kind: "gate" }, { command: "node --test other" }, { tree: "0".repeat(64) }, { tree: undefined }]) assert.equal(await before(over), undefined, JSON.stringify(over))
  // A spec step passes because its tests fail: that pass is no answer of the check
  writeProgress(projectRoot(p.dir), "s", { ...p.progress(), runs: [{ ...passed, red: true }] })
  const failing = await p.verify({ run: async () => ({ exitCode: 1, timedOut: false, output: "AssertionError: x" }) })
  assert.deepEqual([failing.status, failing.flaky], ["fail", undefined])
})

test("H4-32e: under the strict loop the test that fails first is a command of its own, and its later pass counts", async () => {
  const p = project({ "src/n.js": "export const n = 1\n", "test/n.test.js": "" })
  put(p.dir, { "src/n.js": "export const n = 1 \n", "test/n.test.js": everySecond().replace(HEAD, `${HEAD}import "../src/n.js"\n`) })
  git(p.dir, "add", "-A")
  git(p.dir, "commit", "-qm", "test")
  put(p.dir, { "src/n.js": "export const n = 1\n" })
  const strict = { full: false }
  const first = await p.verify({ strict })
  assert.equal(first.status, "fail")
  assert.match(first.command, /n\.test\.js/)
  // The rung passes on its 2nd run; then the whole check runs the test a 3rd time and fails, a command that has no other answer yet
  const second = await p.verify({ strict })
  assert.equal(second.status, "fail")
  assert.match(second.output, /The tests nearest this change gave both answers on the same files \(\d\d:\d\d fail, \d\d:\d\d pass\)$/)
})

test("H4-32f: off, the records, the result and the tool are as they were", async () => {
  const p = project({ "test/some.test.js": everySecond() })
  const results = [await p.verify({ v2: undefined }), await p.verify({ v2: undefined })]
  assert.deepEqual(results.map((r) => [r.status, "flaky" in r]), [["fail", false], ["pass", false]])
  for (const r of p.runs()) assert.deepEqual(Object.keys(r).filter((k) => ["flaky", "failing", "targeted"].includes(k)), [])
  const host = { cwd: async () => p.dir, run: async () => ({ exitCode: 0, timedOut: false, output: "" }) }
  // What the model is told of the tool is the same with loop v2 (HXT-REG-02): the rerun is offered by a failure's answer
  assert.deepEqual(verifyTool({ ...host, v2: () => V2 }).parameters, verifyTool(host).parameters)
  // Without loop v2 that label is a step like any other: the check is run, and nothing is offered
  const out = await verifyTool(host).execute({ step: "rerun alone" }, { agent: { id: "s2" } })
  assert.deepEqual([out.status, out.step], ["pass", "rerun alone"])
  const failed = await verifyTool({ ...host, run: async () => ({ exitCode: 1, timedOut: false, output: "test at test/some.test.js:5:1\nAssertionError" }) }).execute({ step: "one" }, { agent: { id: "s3" } })
  assert.ok(!("offer" in failed))
})

test("H4-32g: 'flaky' stays on the receipt, which still verifies; a receipt from before has no such line", async () => {
  const p = project({ "test/some.test.js": everySecond() })
  await p.verify()
  const old = makeReceipt(projectRoot(p.dir), "s")
  assert.ok(!("flaky" in old.receipt) && !/laky/.test(old.markdown))
  assert.deepEqual(verifyReceipt(readFileSync(old.files.json, "utf8")), { ok: true, problems: [] })
  await p.verify()
  const made = makeReceipt(projectRoot(p.dir), "s")
  assert.equal(made.receipt.verdict, "verified")
  assert.equal(made.receipt.flaky.length, 1)
  assert.match(made.markdown, /- Flaky: the check gave both answers on the same files \(2026-12-24T\S+ fail, 2026-12-24T\S+ pass\)/)
  assert.deepEqual(verifyReceipt(JSON.stringify(made.receipt)), { ok: true, problems: [] })
  // A fix afterwards doesn't wash it off, and taking it off by hand shows
  put(p.dir, { "README.md": "two\n" })
  await p.verify()
  await p.verify()
  assert.ok(makeReceipt(projectRoot(p.dir), "s").receipt.flaky.length >= 1)
  const { flaky, ...without } = makeReceipt(projectRoot(p.dir), "s").receipt
  assert.equal(verifyReceipt(JSON.stringify(without)).ok, false)
  assert.doesNotMatch(receiptMarkdown(made.receipt), /some\.test|node --test/)
})

test("H4-32h: the Progress tab, kriya verify status and the progress file say it", async () => {
  const p = project({ "test/some.test.js": everySecond() })
  await p.verify()
  await p.verify()
  const page = await handler({ folderOf: async () => p.dir })({ url: "http://127.0.0.1/api/kriya.progress?session=s" })
  assert.match(page.runs[0].flaky, BOTH)
  assert.ok(!("flaky" in page.runs[1]))
  assert.equal(page.verdict.status, "verified")
  assert.match((await sessionReport(p.dir, "s")).runs[1].flaky, BOTH)
  assert.equal(flakyText(p.runs()[1]), page.runs[0].flaky)
})

/* ─── the one rerun of the failing test alone ─── */

const two = () => ({ "src/other.js": "export const other = 1\n", "test/ok.test.js": `${HEAD}test("ok", () => assert.ok(true))\n` })

test("H4-32i: after an edit the failing test can't see, it is run alone once: a pass there is no pass of the check", async () => {
  const p = project({ ...two(), "test/some.test.js": everySecond() })
  put(p.dir, { "src/other.js": "export const other = 2\n" })
  assert.equal((await p.verify()).status, "fail")
  assert.deepEqual(p.runs()[0].failing, ["test/some.test.js"])
  const commands = []
  const alone = await p.alone({ run: (command, limits) => (commands.push(command), run(p.dir)(command, limits)) })
  assert.equal(alone.status, "rerun alone")
  assert.equal(commands.length, 1)
  assert.match(commands[0], /node --test .*some\.test\.js/)
  assert.doesNotMatch(commands[0], /ok\.test/)
  assert.match(alone.text, /passed alone/)
  assert.match(alone.text, /no pass of the check/)
  // No attempt used, no run added, the verdict still failed
  assert.equal(p.runs().length, 1)
  assert.equal(verdict(p.progress()).status, "failed")
  const again = await p.alone({ run: () => assert.fail("a second rerun ran") })
  assert.match(again.text, /already/)
  // It stays on the receipt, though the next run may pass
  const { receipt, markdown } = makeReceipt(projectRoot(p.dir), "s")
  assert.equal(receipt.alone, 1)
  assert.match(markdown, /- A test that failed in the check passed when it was run alone on the same files: 1 time/)
  assert.deepEqual(verifyReceipt(JSON.stringify(receipt)), { ok: true, problems: [] })
})

test("H4-32j: a test that always fails, fails alone too: broken, not flaky", async () => {
  const p = project({ ...two(), "test/never.test.js": always })
  put(p.dir, { "src/other.js": "export const other = 2\n" })
  await p.verify()
  const alone = await p.alone()
  assert.match(alone.text, /fails alone too/)
  assert.doesNotMatch(alone.text, /flaky, or/)
  assert.ok(!("alone" in makeReceipt(projectRoot(p.dir), "s").receipt))
})

test("H4-32k: not when the edit can reach the test, when Kriya can't tell, or when no failure stands on these files", async () => {
  const never = () => assert.fail("nothing may run")
  const said = async (files, edit) => {
    const p = project(files)
    put(p.dir, edit)
    assert.equal((await p.verify()).status, "fail")
    return (await p.alone({ run: never })).text
  }
  const sees = (path) => `${HEAD}import { c } from "${path}"\ntest("c", () => assert.equal(c, 9))\n`
  const chain = { "src/a.js": "export const a = 1\n", "src/b.js": 'export { a as b } from "./a.js"\n', "src/bb.js": 'export { b as bb } from "./b.js"\n', "src/c.js": 'export { bb as c } from "./bb.js"\n', "test/c.test.js": sees("../src/c.js") }
  // Four imports away, further than the targeted tests look
  assert.match(await said(chain, { "src/a.js": "export const a = 2\n" }), /can reach .*c\.test\.js/)
  assert.match(await said({ "test/never.test.js": always }, { "test/never.test.js": `${always}\n` }), /can reach/)
  // Named in the test's text, though it isn't imported
  assert.match(await said({ "bin/tool.js": "1\n", "test/t.test.js": `${HEAD}test("t", () => assert.equal("bin/tool.js", ""))\n` }, { "bin/tool.js": "2\n" }), /can reach/)
  assert.match(await said({ "test/never.test.js": always }, { "config.json": "{}\n" }), /can't tell/)

  const p = project({ "test/some.test.js": everySecond() })
  assert.match((await p.alone({ run: never })).text, /no failed run/i)
  await p.verify()
  put(p.dir, { "README.md": "three\n" })
  assert.match((await p.alone({ run: never })).text, /files changed since/)
  const q = project({ "check.mjs": "process.exit(1)\n" }, "node check.mjs")
  await q.verify()
  assert.match((await q.alone({ run: never })).text, /doesn't say which test file/)
})

test("H4-32l: a commit of the agent's own doesn't hide the edit that broke the test", async () => {
  const p = project({ "src/n.js": "export const n = 1\n", "test/n.test.js": `${HEAD}import { n } from "../src/n.js"\ntest("n", () => assert.equal(n, 1))\n` })
  const since = git(p.dir, "rev-parse", "HEAD").out
  put(p.dir, { "src/n.js": "export const n = 2\n" })
  git(p.dir, "commit", "-qam", "agent")
  assert.equal((await p.verify({ since })).status, "fail")
  assert.match((await p.alone({ since, run: () => assert.fail("ran") })).text, /can reach/)
})

test("H4-32m: a rerun that can't look says so: no runner, a stop, outside Git", async () => {
  const p = project({ ...two(), "test/some.test.js": everySecond() })
  put(p.dir, { "src/other.js": "export const other = 2\n" })
  await p.verify()
  await assert.rejects(p.alone({ run: async () => ({ aborted: true, exitCode: null, output: "" }) }), /stopped/)
  const none = await p.alone({ run: async () => ({ exitCode: 127, timedOut: false, output: "node: command not found" }) })
  assert.match(none.text, /couldn't run/)
  assert.doesNotMatch(none.text, /alone too|passed alone/)
  rmSync(join(p.dir, ".git"), { recursive: true, force: true })
  assert.match((await p.alone({ run: () => assert.fail("ran") })).text, /Git/)
})

test("H4-32n: through kriya_verify itself: a failure offers the rerun, its step label runs it, and a pass has the line", async () => {
  const p = project({ ...two(), "test/some.test.js": everySecond() })
  put(p.dir, { "src/other.js": "export const other = 2\n" })
  const tool = verifyTool({ cwd: async () => p.dir, v2: () => V2, run: (command, _exec, workdir, limits) => run(p.dir)(command, { ...limits, workdir }) })
  const exec = { agent: { id: "s" } }
  const say = (v) => tool.output.render({}, v)[0].text
  const first = say(await tool.execute({ step: "one" }, exec))
  assert.match(first, /fails/)
  assert.match(first, /Nothing you changed seems to reach test\/some\.test\.js\. .*step "rerun alone"/)
  assert.match(say(await tool.execute({ step: "rerun alone" }, exec)), /passed alone.*no pass of the check.*step "one" still fails/s)
  // Offered once for these files
  const third = await tool.execute({ step: "one" }, exec)
  assert.deepEqual([third.status, "offer" in third], ["fail", false])
  const last = await tool.execute({ step: "one" }, exec)
  assert.equal(last.status, "pass")
  assert.match(say(last), /passes: .*This check gave both answers on the same files \(\d\d:\d\d fail, \d\d:\d\d pass\)/s)
})

test("H4-32o: the failing file is read from what each runner prints, CRLF and Windows paths too; anything else names none", () => {
  const dir = repo({ "test/a.test.js": "", "tests/test_b.py": "", "src/c.js": "" })
  const at = join(dir, "test", "a.test.js")
  const named = (text) => failingTests(text, dir, [dir])
  assert.deepEqual(named("✖ failing tests:\r\n\r\ntest at test/a.test.js:4:1\r\n✖ x (1ms)\r\n"), ["test/a.test.js"])
  assert.deepEqual(named(`TAP version 13\nnot ok 1 - x\n  ---\n  location: '${at.replaceAll("\\", "\\\\")}:4:1'\n`), ["test/a.test.js"])
  assert.deepEqual(named("\x1b[31m FAIL \x1b[39m test/a.test.js > x\n × x 3ms\n"), ["test/a.test.js"])
  assert.deepEqual(named("FAIL test/a.test.js\n  ● x\n"), ["test/a.test.js"])
  assert.deepEqual(named("FAILED tests/test_b.py::test_x - assert 1 == 2\n"), ["tests/test_b.py"])
  for (const none of ["", "exit 1", "FAIL src/c.js", "FAIL test/gone.test.js", "FAIL ../other/a.test.js"]) assert.deepEqual(named(none), [], none)
})

test("H4-32p: a failure the change can reach offers no rerun", async () => {
  const p = project({ "src/n.js": "export const n = 1\n", "test/n.test.js": `${HEAD}import { n } from "../src/n.js"\ntest("n", () => assert.equal(n, 1))\n` })
  put(p.dir, { "src/n.js": "export const n = 2\n" })
  const tool = verifyTool({ cwd: async () => p.dir, v2: () => V2, run: (command, _exec, workdir, limits) => run(p.dir)(command, { ...limits, workdir }) })
  const failed = await tool.execute({ step: "one" }, { agent: { id: "s" } })
  assert.deepEqual([failed.status, "offer" in failed], ["fail", false])
})
