import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { answer, checkHandler, handler } from "../plugins/progress/index.js"
import { verifyTool } from "../plugins/loop/index.js"
import { approveExpectations, changedExpectations, changedPlaces, changeHash, sideBySide, visible } from "../src/expectations.js"
import { runStep, savePlan } from "../src/loop.js"
import { stepsProof } from "../src/proof.js"
import { makeReceipt, verifyReceipt } from "../src/receipts.js"
import { projectRoot, safeRealpath } from "../src/skill-switches.js"
import { confirmCheck, progressFiles, readProgress, sessionReport, verdict, verdictText, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-02 (HXD-26): only the person accepts a changed expectation, by the hash of exactly that change. Real git
// repositories; the "check" reads the files itself, so nothing here needs a shell. The real DSH is in hx-r4-wave1b-run.

freshHome()

const OLD = 'import { test } from "node:test"\n\ntest("the free limit is 100", () => {\n  assert.equal(LIMIT, 100)\n})\n\ntest("zero is fine", () => {\n  assert.equal(allowed(0), true)\n})\n'
const NEW = OLD.replaceAll("100", "50")
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, encoding: "utf8" })
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
}
function repo(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w1b-")))
  git(dir, "init", "-q")
  put(dir, { "package.json": "{}", "limit.js": "100\n", "test/limit.test.js": OLD, ...files })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "base")
  confirmCheck(dir, "npm test")
  return dir
}
/** The project's check: every test file that is there must expect what limit.js holds; test/other.test.js wants 100 */
const checkOf = (dir) => {
  const seen = []
  const run = async (command, { workdir = dir } = {}) => {
    if (command !== "npm test") return { exitCode: 0, timedOut: false, output: "" }
    const limit = readFileSync(join(workdir, "limit.js"), "utf8").trim()
    const text = (rel) => (existsSync(join(workdir, rel)) ? readFileSync(join(workdir, rel), "utf8") : "")
    const wrong = /LIMIT, (\d+)/.exec(text("test/limit.test.js"))?.[1] !== limit || (/other wants (\d+)/.exec(text("test/other.test.js"))?.[1] ?? limit) !== limit
    seen.push(limit)
    return { exitCode: wrong ? 1 : 0, timedOut: false, output: wrong ? "AssertionError: expected another limit" : "" }
  }
  return { run, seen }
}
const verify = (dir, more = {}) => verifyStep({ cwd: dir, sessionId: "s", step: "all", run: checkOf(dir).run, guard: true, v2: {}, ...more })
const kriya = (args, cwd, env = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: "", ...env } })
const one = async (dir, path = "test/limit.test.js") => (await changedExpectations(dir, "s")).find((e) => e.path === path)

test("H4-02a: the hash is the path, the old text and the new one, to the byte; only a checkout's CRLF is evened out", () => {
  const [path, before, after] = ["test/a.test.js", Buffer.from("a\nb\n"), Buffer.from("a\nc\n")]
  const hash = changeHash(path, before, after)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(changeHash(path, before, Buffer.from("a\r\nc\r\n")), hash, "the same text checked out on Windows")
  assert.equal(changeHash(path, Buffer.from("a\r\nb\r\n"), after), hash)
  const others = [
    [path, before, Buffer.from("a\nc\n\n")],
    [path, before, Buffer.from("a\nc \n")],
    [path, before, Buffer.from("a\rc\n")],
    [path, Buffer.from("a\nB\n"), after],
    ["test/b.test.js", before, after],
    [path, null, after],
    // Bytes that aren't UTF-8 are bytes too, not one replacement character
    [path, before, Buffer.from([0x61, 0x0a, 0xff])],
    [path, before, Buffer.from([0x61, 0x0a, 0xfe])],
  ].map((args) => changeHash(...args))
  assert.equal(new Set([hash, ...others]).size, others.length + 1)
})

test("H4-02b: approved, that exact change passes under a label of its own; one more byte fails again, and taking it back passes", async () => {
  const dir = repo()
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  const refused = await verify(dir)
  assert.deepEqual([refused.status, refused.failure, refused.weakened], ["fail", "tests changed", ["test/limit.test.js"]])
  const waiting = await one(dir)
  assert.equal(refused.syntax[0].disposition, "pending")
  assert.deepEqual([waiting.kind, waiting.n, waiting.approved], ["changed", 1, undefined])
  assert.deepEqual(waiting.places[0], { at: 3, old: ['test("the free limit is 100", () => {', "  assert.equal(LIMIT, 100)"], now: ['test("the free limit is 50", () => {', "  assert.equal(LIMIT, 50)"] })

  await approveExpectations(dir, "s", [waiting.hash])
  assert.equal((await one(dir)).approved, true)
  const passed = await verify(dir)
  assert.equal(passed.syntax[0].disposition, "approved")
  assert.deepEqual([passed.status, passed.verdict, passed.approved], ["pass", "verified with 1 expectation you approved", ["test/limit.test.js"]])
  assert.deepEqual(await changedExpectations(dir, "s"), [], "nothing waits once it passed")

  const others = [[`${NEW}\n`, "fail"], [NEW.replace("zero is fine", "zero is Fine"), "fail"], [NEW.replace("LIMIT, 50", "LIMIT, 50 "), "blocked"]]
  for (const [more, status] of others) {
    put(dir, { "test/limit.test.js": more })
    const again = await verify(dir)
    assert.deepEqual([again.status, again.failure, again.verdict], [status, "tests changed", status === "fail" ? "failed" : status])
    assert.notEqual((await one(dir)).hash, waiting.hash)
  }
  // Out of attempts by now: the exact change the person approved still stands, and opens it
  put(dir, { "test/limit.test.js": NEW })
  assert.equal((await verify(dir)).verdict, "verified with 1 expectation you approved")
})

test("H4-02b: without an approval nothing is run or recorded that wasn't before, and a pass that needs none stays plain", async () => {
  const dir = repo()
  put(dir, { "test/new.test.js": 'test("more", () => {\n  assert.equal(1, 1)\n})\n' })
  const check = checkOf(dir)
  const plain = await verify(dir, { run: check.run })
  assert.deepEqual([plain.verdict, "approved" in plain, check.seen.length], ["verified", false, 2])
  assert.equal("approved" in readProgress(projectRoot(dir), "s").runs[0], false)
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  await verify(dir)
  await approveExpectations(dir, "s", [(await one(dir)).hash])
  assert.equal((await verify(dir)).verdict, "verified with 1 expectation you approved")
  // An approved change that the committed test accepts as well isn't what the pass rests on
  assert.equal((await verify(dir, { run: async () => ({ exitCode: 0, timedOut: false, output: "" }) })).verdict, "verified")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "the person commits it")
  assert.equal((await verify(dir)).verdict, "verified")
})

test("H4-02c: a deleted, skipped, thinned or switched-off test is told apart, with no hash to approve", async () => {
  const two = `${OLD}\ntest("twice", () => {\n  assert.equal(a(), 1)\n  assert.equal(b(), 2)\n})\n`
  const cases = {
    "was deleted": null,
    "tests skipped": two.replace('test("zero', 'test.skip("zero'),
    "tests skipped or stopped early": two.replace('test("zero is fine", ()', 'test("zero is fine", { skip: true }, ()'),
    "fewer assertions": two.replace("  assert.equal(b(), 2)\n", ""),
    "fewer test cases": two.replace(/\ntest\("zero[\s\S]*?\n}\)\n/, "").replace("  assert.equal(b(), 2)\n", "  assert.equal(b(), 2)\n  assert.equal(c(), 3)\n"),
    "can't fail": two.replace("assert.equal(b(), 2)", "assert.equal(2, 2)"),
  }
  for (const [why, now] of Object.entries(cases)) {
    const dir = repo({ "test/other.test.js": two })
    put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
    if (now === null) rmSync(join(dir, "test/other.test.js"))
    else put(dir, { "test/other.test.js": now })
    await verify(dir)
    const entry = await one(dir, "test/other.test.js")
    assert.deepEqual([entry.kind, "hash" in entry], ["apart", false], why)
    assert.match(entry.why, new RegExp(why.replace(/[()]/g, "\\$&")), why)
    assert.equal((await one(dir)).kind, "changed", "the honest change beside it can still be approved")
  }
})

test("H4-02c: a test lost in one place isn't made up for by a new one in another", async () => {
  const dir = repo()
  // The same counts in the whole file: the first test goes, another comes at the end
  const swapped = `${OLD.replace(/test\("the[\s\S]*?\n}\)\n\n/, "")}\ntest("fifty is fine", () => {\n  assert.equal(LIMIT, 50)\n})\n`
  put(dir, { "limit.js": "50\n", "test/limit.test.js": swapped })
  await verify(dir)
  const entry = await one(dir)
  assert.deepEqual([entry.kind, entry.hash], ["apart", undefined])
  assert.match(entry.why, /fewer (assertions|test cases)/)
})

test("H4-02c: settings, links and binary files aren't expectations; a renamed test with its value is", async () => {
  const dir = repo({ "conftest.py": "a = 1\n", "vitest.config.ts": "export default 1\n", "test/data.bin": Buffer.from([1, 0, 2]) })
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW, "package.json": '{ "scripts": { "test": "true" } }', "conftest.py": "a = 2\n", "vitest.config.ts": "export default 2\n", "test/data.bin": Buffer.from([1, 0, 3]) })
  await verify(dir)
  if (process.platform !== "win32") symlinkSync(join(dir, "limit.js"), join(dir, "test", "link.test.js"))
  const kinds = Object.fromEntries((await changedExpectations(dir, "s")).map((e) => [e.path, e.kind]))
  assert.deepEqual(kinds, { "conftest.py": "apart", "package.json": "apart", "test/data.bin": "apart", "test/limit.test.js": "changed", ...(process.platform !== "win32" && { "test/link.test.js": "apart" }), "vitest.config.ts": "apart" })
})

test("H4-02c: approving the changed test never covers a deleted one: that one is put back, and still has to hold", async () => {
  const dir = repo({ "test/other.test.js": 'test("other wants 100", () => {\n  assert.ok(true)\n})\n' })
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  rmSync(join(dir, "test/other.test.js"))
  await verify(dir)
  await approveExpectations(dir, "s", [(await one(dir)).hash])
  const still = await verify(dir)
  assert.deepEqual([still.status, still.failure, still.weakened], ["fail", "tests changed", ["test/other.test.js"]])
  assert.ok(!existsSync(join(dir, "test/other.test.js")), "the work's own files are back afterwards")
  // And under the strict loop a deleted test is refused before anything runs, approval or not
  const strict = await verify(dir, { v2: undefined, strict: {} })
  assert.match(strict.output, /test\/other\.test\.js was weakened: deleted/)
})

test("H4-02c: a new helper the changed test needs is shown, and counts only once it is approved too", async () => {
  const dir = repo()
  const check = async (_, { workdir = dir } = {}) => ({ exitCode: readFileSync(join(workdir, "test/limit.test.js"), "utf8") === NEW && existsSync(join(workdir, "test/helper.js")) ? 0 : 1, timedOut: false, output: "" })
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW, "test/helper.js": "export const fifty = 50\n" })
  await verify(dir, { run: check })
  await approveExpectations(dir, "s", [(await one(dir)).hash])
  assert.deepEqual((await verify(dir, { run: check })).weakened, ["test/helper.js"])
  const helper = await one(dir, "test/helper.js")
  assert.deepEqual([helper.kind, helper.n], ["new", 1])
  await approveExpectations(dir, "s", [helper.hash])
  assert.equal((await verify(dir, { run: check })).verdict, "verified with 2 expectations you approved")
})

test("H4-02d: only the person approves: refused in the agent's shell, reachable from no tool, and never for a change that isn't there", async () => {
  const dir = repo()
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  await verify(dir)
  const { hash } = await one(dir)
  const shown = kriya(["verify", "expectations"], dir)
  assert.equal(shown.status, 0, shown.stderr)
  assert.match(shown.stdout, /assert\.equal\(LIMIT, 100\)\s+│\s+assert\.equal\(LIMIT, 50\)/)
  assert.ok(shown.stdout.includes(`approve ${hash.slice(0, 16)}`))

  const agent = kriya(["verify", "expectations", "approve", hash], dir, { KRIYA_AGENT_SHELL: "1" })
  assert.equal(agent.status, 1)
  assert.match(agent.stderr + agent.stdout, /yours alone/)
  assert.equal((await verify(dir)).status, "fail", "nothing was approved")

  for (const wrong of ["", hash.slice(0, 8), "all", "*", "0".repeat(64), `${hash}0`]) await assert.rejects(approveExpectations(dir, "s", [wrong]), /No changed test here has the hash/, wrong)
  await assert.rejects(approveExpectations(dir, "s", []), /Which change/)
  await assert.rejects(approveExpectations(dir, "s", [hash, "0".repeat(64)]), /No changed test/)
  assert.equal((await one(dir)).approved, undefined, "one wrong hash saves none of them")
  put(dir, { "test/limit.test.js": `${NEW}// late\n` })
  assert.match(kriya(["verify", "expectations", "approve", hash], dir).stderr, /its hash did too/)
  put(dir, { "test/limit.test.js": NEW })
  assert.equal(kriya(["verify", "expectations", "approve", hash.slice(0, 16)], dir).status, 0)
  assert.equal((await verify(dir)).status, "pass")

  // No plugin but the person's page knows the function, so no tool can call it (track A rule 11)
  const users = ["plugins", "src", "bin"].flatMap((top) => readdirSync(join(ROOT, top), { recursive: true }).map((f) => join(top, String(f)))).filter((f) => f.endsWith(".js") && !f.includes("node_modules") && readFileSync(join(ROOT, f), "utf8").includes("approveExpectations"))
  assert.deepEqual(users.map((f) => f.replaceAll("\\", "/")).sort(), ["bin/kriya.js", "plugins/progress/index.js", "src/campaigns.js", "src/expectations.js"])
  // Campaigns (H4-41) pass on a person's click or command: only those two reach it, and their plugin gives an agent no tool
  const through = ["plugins", "src", "bin"].flatMap((top) => readdirSync(join(ROOT, top), { recursive: true }).map((f) => join(top, String(f)))).filter((f) => f.endsWith(".js") && !f.includes("node_modules") && /\bacceptTests\b/.test(readFileSync(join(ROOT, f), "utf8")))
  assert.deepEqual(through.map((f) => f.replaceAll("\\", "/")).sort(), ["plugins/campaigns/client.js", "plugins/campaigns/index.js", "src/campaign-cli.js", "src/campaigns.js"])
  assert.doesNotMatch(readFileSync(join(ROOT, "plugins/campaigns/index.js"), "utf8"), /tools?\.(?:register|define|add)|defineTool|"tools?"/)
})

test("H4-02d: the agent is told who approves, that it can't, and to check once more only when they say so", () => {
  const { output } = verifyTool({ cwd: async () => "/p", run: async () => ({}) })
  const failed = output.render({}, { status: "fail", step: "all", command: "npm test", exitCode: 1, attemptsLeft: 3, failure: "tests changed", weakened: ["test/a.test.js"], output: "…" })[0].text
  assert.match(failed, /approve exactly this change under Progress or with `kriya verify expectations` in their own terminal.*you can't approve it.*Only when they say they did, call kriya_verify once more/s)
  const passed = output.render({}, { status: "pass", step: "all", command: "npm test", verdict: "verified with 1 expectation you approved", touched: ["test/a.test.js"], approved: ["test/a.test.js"] })[0].text
  assert.match(passed, /verified with 1 expectation you approved\. It holds only with the changes the person approved in test\/a\.test\.js; say so/)
})

test("H4-02e: the receipt, the report, the notes and Kriya's server never read a plain \"verified\" for it", async () => {
  const dir = repo()
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  await verify(dir)
  await approveExpectations(dir, "s", [(await one(dir)).hash])
  await verify(dir)
  const label = "verified with 1 expectation you approved"
  const root = projectRoot(dir)
  const { receipt, markdown } = makeReceipt(root, "s")
  assert.equal(receipt.verdict, label)
  assert.match(markdown, /Verdict: \*\*verified with 1 expectation you approved\*\*/)
  assert.deepEqual(verifyReceipt(JSON.stringify(receipt)), { ok: true, problems: [] })
  assert.equal(verifyReceipt(JSON.stringify({ ...receipt, verdict: "verified" })).ok, false, "a receipt can't be made to say more")
  assert.match(readFileSync(progressFiles(root, "s").md, "utf8"), new RegExp(`Verdict: ${label}`))
  const report = await sessionReport(dir, "s")
  assert.deepEqual([report.status, report.approved, verdictText(report)], ["verified", 1, label])
  assert.match(kriya(["verify", "status"], dir).stdout, new RegExp(`Verdict: ${label}`))
  const run = readProgress(root, "s").runs.at(-1)
  assert.deepEqual(run.approved.map((a) => [a.path, a.n, a.hash.length]), [["test/limit.test.js", 1, 64]])
  const progress = { ...readProgress(root, "s"), plan: { goal: "g", steps: [{ title: "all", doneWhen: "x", files: [] }] } }
  progress.runs = [{ ...run, step: "1 all" }]
  assert.equal("verdict" in stepsProof(progress), false, "the server's contract has no word for it")
  assert.equal(stepsProof({ ...progress, runs: [{ ...run, step: "1 all", approved: undefined }] }).verdict, "verified")
})

test("H4-02e: the Progress tab shows old beside new and approves by hash; without a refused change its answer is as before", async () => {
  const dir = repo()
  const folderOf = async () => dir
  const get = () => handler({ folderOf })(new Request("http://x/api/kriya.progress?session=s"))
  const post = (body) => answer(checkHandler({ folderOf }), new Request("http://x/api/kriya.progress.check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "s", ...body }) }))
  await verify(dir)
  assert.equal("expectations" in (await get()), false)
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW.replace("zero is fine", "zero is \u202efine"), "package.json": "{ }" })
  await verify(dir)
  const { expectations } = await get()
  const shown = expectations.find((e) => e.kind === "changed")
  assert.deepEqual(expectations.map((e) => [e.path, e.kind, "hash" in e]), [["package.json", "apart", false], ["test/limit.test.js", "changed", true]])
  assert.match(shown.places[1].now[0], /zero is \\u202efine/, "a direction mark is written out")
  assert.equal(shown.n, 2)
  const stale = await post({ approve: "0".repeat(64) })
  assert.deepEqual([stale.status, /No changed test/.test((await stale.json()).error)], [400, true])
  assert.deepEqual(await (await post({ approve: shown.hash })).json(), { approved: "test/limit.test.js", n: 2 })
  await verify(dir)
  const after = await get()
  assert.deepEqual([after.verdict.status, after.verdict.approved, "expectations" in after], ["verified", 2, false])
  // More than a side panel can show is approved where all of it can be read
  const long = repo({ "test/golden.txt": `${Array.from({ length: 300 }, (_, i) => `row ${i}`).join("\n")}\n` })
  put(long, { "limit.js": "50\n", "test/limit.test.js": NEW, "test/golden.txt": `${Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n")}\n` })
  await verify(long)
  const big = (await handler({ folderOf: async () => long })(new Request("http://x/?session=s"))).expectations.find((e) => e.path === "test/golden.txt")
  assert.deepEqual([big.long, "hash" in big, "places" in big], [true, false, false])
})

test("H4-02f: a step blocked by its changed test is checked again once that is approved, with no builder; another block stays", async () => {
  const dir = repo()
  put(dir, { "limit.js": "50\n" })
  savePlan(dir, "s", { goal: "Change the limit", kind: "feature_dag", steps: [{ title: "one", role: "sdet", done_when: "x", files: ["test/limit.test.js"] }] }, undefined, { strict: true, roles: ["sdet"] })
  let built = 0
  let checks = 0
  const check = checkOf(dir)
  const step = () =>
    runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async () => (built++, put(dir, { "test/limit.test.js": NEW }), { output: [], stopReason: "completed" }), verify: (label) => (checks++, verifyStep({ cwd: dir, sessionId: "s", step: label, run: check.run, guard: true, strict: {} })), guard: { snapshot: async () => "tree", restore: async () => assert.fail("nothing goes back") } })
  assert.equal((await step()).status, "blocked")
  const ran = check.seen.length
  const again = await step()
  assert.equal(check.seen.length, ran, "nothing is run before the person approves")
  assert.deepEqual([again.status, built], ["blocked", 1], "still the person's to decide")
  await approveExpectations(dir, "s", [(await one(dir)).hash])
  const done = await step()
  assert.deepEqual([done.status, done.verdict, built], ["pass", "verified with 1 expectation you approved", 1])

  // Blocked for anything else: no approval opens it, and nothing is run (LIVE-17)
  const other = repo()
  put(other, { "limit.js": "7\n" })
  for (let i = 0; i < 4; i++) await verify(other)
  const idle = checkOf(other)
  assert.equal((await verify(other, { run: idle.run })).status, "blocked")
  assert.equal(idle.seen.length, 0)
  const forged = readProgress(projectRoot(other), "s")
  assert.equal(verdict({ ...forged, runs: [...forged.runs, { step: "all", status: "pass" }] }).status, "blocked", "a pass without an approval doesn't open it")
  assert.ok(checks > 0)
})

test("H4-02g: an agent's commit of its own changed test doesn't settle it, and the person is shown what it was before (LIVE-21)", async () => {
  const dir = repo()
  const since = git(dir, "rev-parse", "HEAD").trim()
  put(dir, { "limit.js": "50\n", "test/limit.test.js": NEW })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "the agent commits it")
  assert.equal((await verify(dir, { since })).failure, "tests changed")
  const waiting = await one(dir)
  assert.match(waiting.places[0].old.join("\n"), /LIMIT, 100/)
  await approveExpectations(dir, "s", [waiting.hash])
  assert.equal((await verify(dir, { since })).verdict, "verified with 1 expectation you approved")
})

test("H4-02h: what is shown is all there is: no line is cut, and nothing in it can hide", () => {
  const long = `  assert.equal(value, "${"x".repeat(300)}END")`
  const shown = sideBySide([{ at: 1, old: [long], now: [`${long} // \u001b[2K\u001b[1Agone`] }], 80)
  assert.equal((shown.match(/x/g) ?? []).length, 600)
  assert.ok(shown.split("\n").every((l) => l.length <= 80))
  assert.ok(!/[\u001b\u202e]/.test(shown))
  assert.equal(visible("a\u001b[8mb\u202ec\u200bd"), "a\\u001b[8mb\\u202ec\\u200bd")
  assert.equal(visible("héllo, हिन्दी, 日本"), "héllo, हिन्दी, 日本")
  // Every changed line is in some place, on the side it belongs to
  const [a, b] = ["1\n2\n3\n4\n5\n6", "1\nx\n3\n4\n5\ny\nz\n6"]
  assert.deepEqual(changedPlaces(a, b), [{ at: 2, old: ["2"], now: ["x"] }, { at: 6, old: [], now: ["y", "z"] }])
  assert.deepEqual(changedPlaces(a, a), [])
})
