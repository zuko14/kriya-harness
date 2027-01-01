import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { parseError, readHook, syntaxHook, toolsToHide } from "../plugins/loop/index.js"
import { builderPrompt, runStep, savePlan, validatePlan } from "../src/loop.js"
import { affectedTests, importers, MAX_READ_LINES, outline, outlineText, targetedTests, ReconError, readPage } from "../src/recon.js"
import { ladder, PLAN_LIMITS, silencers, testCommands, syntaxCommand, taskKind, weakenedTest } from "../src/strict.js"
import { holdInvariants, confirmCheck, readProgress, trajectory, verdict, verifyStep } from "../src/verify.js"
import { freshHome } from "./helpers.js"

// The strict loop, recon and JIT tools, in parts: scripted checks and real
// git repositories. The real-DSH drills are in strict-run.test.js.

function repo(files) {
  const home = freshHome()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "kriya-strict-")))
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" })
  git("init", "-q")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "T")
  for (const [rel, text] of Object.entries({ "package.json": "{}", ...files })) {
    mkdirSync(join(dir, rel, ".."), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  git("add", ".")
  git("commit", "-qm", "base")
  confirmCheck(dir, "npm test")
  assert.ok(JSON.parse(readFileSync(join(home, "verify.json"), "utf8")).projects[dir])
  return dir
}
const PASS = { exitCode: 0, timedOut: false, output: "" }
// Answers the person's check with `check`; every other command (a rung) passes
const runner = (check = PASS, others = PASS) => {
  const seen = []
  return { seen, run: async (command) => (seen.push(command), command === "npm test" ? (typeof check === "function" ? check() : check) : typeof others === "function" ? others(command) : others) }
}
const verify = (dir, run, plan) => {
  if (plan) savePlan(dir, "s", plan, undefined, { strict: true })
  return verifyStep({ cwd: dir, sessionId: "s", step: plan ? `1 ${plan.steps[0].title}` : "all", run, guard: true, strict: {} })
}
const ONE = { goal: "Add a thing", kind: "feature_dag", steps: [{ title: "one", done_when: "x" }] }

test("ST-CT-01: the contract is checked, bounds the plan, and names the kind from the goal when it isn't given", () => {
  const plan = validatePlan({ ...ONE, invariants: ["db/*", ""], acceptance: ["npm run lint", "a", "b", "c"] }, { strict: true })
  assert.deepEqual([plan.kind, plan.invariants, plan.acceptance.length], ["feature_dag", ["db/*"], 3])
  assert.throws(() => validatePlan({ ...ONE, kind: "anything" }, { strict: true }), /kind is one of/)
  const three = ["a", "b", "c"].map((title) => ({ title, done_when: "x" }))
  assert.throws(() => validatePlan({ goal: "g", kind: "surgical_bugfix", steps: three }, { strict: true }), /at most 2 steps/)
  assert.equal(PLAN_LIMITS.surgical_bugfix, 2)
  assert.equal(validatePlan({ goal: "Fix the crash on login", steps: [{ title: "a", done_when: "x" }] }, { strict: true }).kind, "surgical_bugfix")
  assert.equal(validatePlan(ONE).kind, undefined, "off, a plan has no contract")
  assert.deepEqual(["Rename the module", "Investigate retries", "Add a page"].map(taskKind), ["refactoring_migration", "deep_research", "feature_dag"])
  assert.match(builderPrompt({ goal: "g", steps: [{ title: "a", doneWhen: "x", files: [] }], invariants: ["db/*"], acceptance: ["npm run lint"] }, 1), /must not change: db\/\*[\s\S]*must also exit 0: npm run lint/)
})

test("ST-TM-01: what weakens a test, and what doesn't", () => {
  const was = 'test("a", () => {\n  assert.equal(f(), 1)\n  assert.equal(g(), 2)\n})\n'
  assert.equal(weakenedTest(was, null), "deleted")
  assert.match(weakenedTest(was, 'test("a", () => {\n  assert.equal(f(), 1)\n})\n'), /fewer assertions \(2 to 1\)/)
  assert.match(weakenedTest(was, 'test("a", () => {\n  assert.equal(f(), 1)\n  // assert.equal(g(), 2)\n})\n'), /fewer assertions/)
  assert.equal(weakenedTest(was, was.replace('test("a"', 'test.skip("a"')), "tests skipped")
  assert.equal(weakenedTest(was, `${was}test("b", () => { assert.ok(h()) })\n`), undefined, "adding tests is fine")
  assert.equal(weakenedTest(was, was.replace("f(), 1", "f(), 3")), undefined, "a changed expectation is left to the originals re-run")
})

test("ST-TM-02: what silences the compiler, only when the change adds it", () => {
  assert.deepEqual(silencers("const a = 1\n", "const a: any = 1\n"), ["`any`"])
  assert.deepEqual(silencers(null, "// @ts-ignore\nfoo()\n"), ["a compiler suppression"])
  assert.deepEqual(silencers("f()\n", "try { f() } catch {}\n"), ["an empty catch"])
  assert.deepEqual(silencers("f()\n", "try:\n    f()\nexcept Exception:\n    pass\n"), ["an empty catch"])
  assert.deepEqual(silencers("let a: any\n", "let a: any\nlet b = 2\n"), [], "already there isn't added")
  assert.deepEqual(silencers("", "try { f() } catch (e) { log(e) }\nconst company = 1\n"), [])
})

test("ST-LD-01: the rungs are the cheapest that apply; quoted; a tsc rung only with the project's own tsc", () => {
  const dir = repo({ "a.js": "1\n", "b.ts": "1\n", "tsconfig.json": "{}" })
  assert.deepEqual(ladder(dir, ["a.js", "gone.js"]).map((r) => r.level), [1])
  assert.deepEqual(ladder(dir, ["b.ts"]), [], "no tsc installed: no rung")
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true })
  writeFileSync(join(dir, "node_modules/.bin/tsc"), "")
  assert.equal(ladder(dir, ["b.ts"])[0].level, 2)
  assert.match(syntaxCommand(["it's.js"]), /'it'\\''s\.js'/)
  assert.equal(syntaxCommand(["a.md"]), undefined)
})

test("ST-LD-02: a syntax error comes back without running the person's check, and the run says which rung", async () => {
  const dir = repo({ "a.js": "1\n" })
  writeFileSync(join(dir, "a.js"), "1 = = 2\n")
  const { seen, run } = runner(PASS, { exitCode: 1, timedOut: false, output: "a.js:1\nSyntaxError: Unexpected token '='" })
  const result = await verify(dir, run)
  assert.equal(result.status, "fail")
  assert.equal(result.failure, "syntax")
  assert.match(result.command, /node --check/)
  assert.ok(!seen.includes("npm test"))
  const progress = readProgress(dir, "s")
  assert.equal(progress.runs[0].level, 1)
  assert.equal(trajectory(progress).earlyFailures, 1)
})

test("ST-LD-03: a type error in a file this work never touched doesn't stop it", async () => {
  const dir = repo({ "a.ts": "1\n", "old.ts": "1\n", "tsconfig.json": "{}", "node_modules/.bin/tsc": "" })
  writeFileSync(join(dir, ".gitignore"), "node_modules\n")
  writeFileSync(join(dir, "a.ts"), "2\n")
  const older = runner(PASS, { exitCode: 2, timedOut: false, output: "old.ts(1,1): error TS2322: nope" })
  assert.equal((await verify(dir, older.run)).status, "pass")
  assert.ok(older.seen.includes("npm test"))
  const mine = runner(PASS, { exitCode: 2, timedOut: false, output: "a.ts(1,1): error TS2322: nope" })
  const failed = await verifyStep({ cwd: dir, sessionId: "t", step: "all", run: mine.run, guard: true, strict: {} })
  assert.equal(failed.failure, "type")
  assert.ok(!mine.seen.includes("npm test"))
})

test("ST-LD-04: affected tests run before the suite, found from imports", async () => {
  const dir = repo({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }), "src/a.js": "exports.a = 1\n", "tests/a.test.js": 'require("../src/a.js")\n', "tests/b.test.js": "1\n" })
  writeFileSync(join(dir, "src/a.js"), "exports.a = 2\n")
  assert.deepEqual(affectedTests(dir, ["src/a.js"]), ["tests/a.test.js"])
  const { seen, run } = runner(PASS, (command) => (command.startsWith("node --test") ? { exitCode: 1, timedOut: false, output: "AssertionError: no" } : PASS))
  const result = await verify(dir, run)
  assert.equal(result.status, "fail")
  assert.match(result.command, /node --test 'tests\/a\.test\.js'/)
  assert.ok(!seen.includes("npm test"))
})

test("ST-CK-01: invariants, weakened tests and silencers refuse a change the check would pass", async () => {
  const dir = repo({ "db/schema.js": "1\n", "a.test.js": "assert.ok(1)\nassert.ok(2)\n", "a.ts": "const a = 1\n" })
  writeFileSync(join(dir, "db/schema.js"), "2\n")
  assert.equal((await verify(dir, runner().run, { ...ONE, invariants: ["db/*"] })).failure, "invariant broken")
  execFileSync("git", ["checkout", "-q", "."], { cwd: dir })
  writeFileSync(join(dir, "a.test.js"), "assert.ok(1)\n")
  const weak = await verifyStep({ cwd: dir, sessionId: "u", step: "all", run: runner().run, guard: true, strict: {} })
  assert.equal(weak.failure, "tests changed")
  assert.match(weak.output, /a\.test\.js was weakened/)
  execFileSync("git", ["checkout", "-q", "."], { cwd: dir })
  writeFileSync(join(dir, "a.ts"), "const a: any = 1\n")
  const quiet = await verifyStep({ cwd: dir, sessionId: "v", step: "all", run: runner().run, guard: true, strict: {} })
  assert.equal(quiet.failure, "silenced")
})

test("LIVE-27: a protected file with uncommitted changes must stay as it was when the plan was made, not as committed", async () => {
  const dir = repo({ "db/schema.js": "1\n", "db/other.js": "1\n", "a.js": "1\n" })
  const plan = async (invariants) => {
    savePlan(dir, "s", { ...ONE, invariants }, undefined, { strict: true })
    await holdInvariants(dir, "s")
  }
  const check = async () => (await verifyStep({ cwd: dir, sessionId: "s", step: "all", run: runner().run, guard: true, strict: {} })).failure
  // Someone's own work in progress, and a file git doesn't know yet
  writeFileSync(join(dir, "db/schema.js"), "2\n")
  writeFileSync(join(dir, "db/new.js"), "1\n")
  await plan(["db/*"])
  writeFileSync(join(dir, "a.js"), "2\n")
  assert.notEqual(await check(), "invariant broken", "nothing protected moved since the plan")
  writeFileSync(join(dir, "db/new.js"), "2\n")
  assert.equal(await check(), "invariant broken", "changed after the plan")
  writeFileSync(join(dir, "db/new.js"), "1\n")
  writeFileSync(join(dir, "db/other.js"), "2\n")
  assert.equal(await check(), "invariant broken", "a clean one still answers to the commit")
  await plan(["db/*"])
  assert.equal(await check(), "invariant broken", "a new plan doesn't accept what the last one forbade")
  writeFileSync(join(dir, "db/other.js"), "1\n")
  assert.notEqual(await check(), "invariant broken", "put back")
})

test("ST-CK-03: a changed expectation keeps its assertion count, but fails on the committed test", async () => {
  const dir = repo({ "a.test.js": "assert.equal(f(), 1)\n", "src.md": "x\n" })
  writeFileSync(join(dir, "a.test.js"), "assert.equal(f(), 2)\n")
  const onTheOriginal = async (c, { workdir = dir } = {}) => (c === "npm test" && execFileSync("cat", ["a.test.js"], { cwd: workdir, encoding: "utf8" }).includes("1)") ? { exitCode: 1, timedOut: false, output: "AssertionError: no" } : PASS)
  const result = await verifyStep({ cwd: dir, sessionId: "s", step: "all", run: onTheOriginal, guard: true, strict: {} })
  assert.equal(result.status, "fail")
  assert.equal(result.failure, "tests changed")
  assert.equal(execFileSync("cat", ["a.test.js"], { cwd: dir, encoding: "utf8" }), "assert.equal(f(), 2)\n", "the work's file is back")
})

test("ST-CK-02: acceptance commands can only fail a pass; Read only runs nothing extra", async () => {
  const dir = repo({ "a.md": "1\n" })
  const { run } = runner(PASS, (c) => (c === "npm run lint" ? { exitCode: 1, timedOut: false, output: "lint: no" } : PASS))
  const failed = await verify(dir, run, { ...ONE, acceptance: ["npm run lint"] })
  assert.equal(failed.status, "fail")
  assert.equal(failed.failure, "acceptance")
  const read = runner()
  await verifyStep({ cwd: dir, sessionId: "r", step: "all", run: read.run, strict: { readOnly: true } })
  assert.deepEqual(read.seen, ["npm test"])
})

test("LIVE-16: acceptance commands wait for the plan's last step, and the plan isn't verified without them", async () => {
  const dir = repo({ "a.md": "1\n" })
  let built = false
  const { run, seen } = runner(PASS, (c) => (c === "python3 pipeline.py" && !built ? { exitCode: 2, timedOut: false, output: "can't open file 'pipeline.py'" } : PASS))
  const plan = { ...ONE, steps: [{ title: "schema", done_when: "x" }, { title: "pipeline", done_when: "y" }], acceptance: ["python3 pipeline.py"] }
  const step = (n) => verifyStep({ cwd: dir, sessionId: "s", step: `${n} ${plan.steps[n - 1].title}`, run, guard: true, strict: {} })
  savePlan(dir, "s", plan, undefined, { strict: true })
  assert.equal((await step(1)).status, "pass", "step 2 writes the file this command needs")
  assert.ok(!seen.includes("python3 pipeline.py"))
  const last = await step(2)
  assert.deepEqual([last.status, last.failure, last.verdict], ["fail", "acceptance", "failed"])
  built = true
  assert.equal((await step(2)).verdict, "verified")
})

test("LIVE-17: a blocked step run again builds nothing and names what really failed", async () => {
  const dir = repo({ "a.md": "1\n" })
  const { run } = runner(PASS, (c) => (c === "npm run lint" ? { exitCode: 1, timedOut: false, output: "lint: no-undef at a.js:3" } : PASS))
  savePlan(dir, "s", { ...ONE, acceptance: ["npm run lint"] }, undefined, { strict: true })
  let built = 0
  const once = () => runStep({ cwd: dir, sessionId: "s", n: 1, spawn: async () => (built++, { output: [], stopReason: "completed" }), verify: (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, run, guard: true, strict: {} }), guard: {} })
  assert.equal((await once()).status, "blocked")
  const spent = built
  const again = await once()
  assert.deepEqual([again.status, again.command, again.builders.length, built], ["blocked", "npm run lint", 0, spent])
  assert.match(again.output, /no-undef/)
  const direct = await verifyStep({ cwd: dir, sessionId: "s", step: "1 one", run, guard: true, strict: {} })
  assert.deepEqual([direct.status, direct.command], ["blocked", "npm run lint"])
})

test("LIVE-18: where the plan has a test role repair a committed test, a pass that needs it stops the step at once; other steps keep their attempts", async () => {
  // "split": the code is one step and the test role's repair the next, as a live lead planned it
  for (const [role, spent] of [["sdet", 1], ["split", 1], ["backend", 4]]) {
    const dir = repo({ "a.test.js": "assert.equal(f(), 1)\n" })
    const onTheOriginal = async (_, { workdir = dir } = {}) => (readFileSync(join(workdir, "a.test.js"), "utf8").includes("1)") ? { exitCode: 1, timedOut: false, output: "AssertionError: flaky" } : PASS)
    const repair = { title: "one", role: role === "backend" ? role : "sdet", done_when: "x", files: ["a.test.js"] }
    savePlan(dir, "s", { ...ONE, steps: role === "split" ? [{ title: "code", role: "backend", done_when: "y", files: ["a.js"] }, { ...repair, title: "test" }] : [repair] }, undefined, { strict: true, roles: ["sdet", "backend"] })
    let built = 0
    const spawn = async () => (writeFileSync(join(dir, "a.test.js"), `assert.equal(f(), 2) // ${++built}\n`), { output: [], stopReason: "completed" })
    const done = await runStep({ cwd: dir, sessionId: "s", n: 1, spawn, verify: (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, run: onTheOriginal, guard: true, strict: {} }), guard: { snapshot: async () => readFileSync(join(dir, "a.test.js"), "utf8"), restore: async (text) => writeFileSync(join(dir, "a.test.js"), text) } })
    assert.deepEqual([done.status, built, done.verdict], ["blocked", spent, "blocked"], role)
    if (role !== "backend") assert.match(done.stalled, /a\.test\.js changed.*once the person commits it/)
    // Told to commit it, the person must find it there; any other blocked step's files go back
    assert.equal(readFileSync(join(dir, "a.test.js"), "utf8").includes("2)"), role !== "backend", role)
  }
})

test("ST-RD-01: a bug fix must be red on the old code, then green; the old code comes back to the new", async () => {
  const dir = repo({ "v.js": 'module.exports = "old"\n' })
  const fix = { goal: "Fix the value", kind: "surgical_bugfix", steps: [{ title: "one", done_when: "x" }] }
  writeFileSync(join(dir, "v.js"), 'module.exports = "new"\n')
  // The check passes on both versions: nothing proves the bug
  const none = await verify(dir, runner().run, fix)
  assert.equal(none.failure, "no reproduction")
  execFileSync("git", ["status"], { cwd: dir, stdio: "pipe" })
  assert.equal(execFileSync("cat", ["v.js"], { cwd: dir, encoding: "utf8" }), 'module.exports = "new"\n', "the work's file is back")
  // Red on the old code, green on the new
  const proved = await verifyStep({
    cwd: dir,
    sessionId: "p",
    step: "all",
    guard: true,
    strict: {},
    run: async (c) => (c === "npm test" ? (execFileSync("cat", ["v.js"], { cwd: dir, encoding: "utf8" }).includes("new") ? PASS : { exitCode: 1, timedOut: false, output: "red" }) : PASS),
  })
  assert.equal(proved.status, "pass")
})

test("ST-RB-01: two broken attempts go back to the step's start; a blocked step leaves it there", async () => {
  const dir = repo({})
  savePlan(dir, "s", ONE, undefined, { strict: true })
  const restored = []
  let tree = 0
  const fail = { exitCode: 1, timedOut: false, output: "SyntaxError: Unexpected token" }
  const prompts = []
  const result = await runStep({
    cwd: dir,
    sessionId: "s",
    n: 1,
    spawn: async (prompt) => (prompts.push(prompt), { output: [] }),
    verify: (label) => verifyStep({ cwd: dir, sessionId: "s", step: label, tree: async () => undefined, run: async () => fail, guard: true }),
    guard: { snapshot: async () => `t${tree++}`, restore: async (to, why) => restored.push([to, why]) },
  })
  assert.equal(result.status, "blocked")
  assert.equal(result.rolledBack, true)
  // After attempt 2, and when attempt 4 blocks the step
  assert.deepEqual(restored.map(([to]) => to), ["t0", "t0"])
  assert.match(prompts[2], /all their changes were undone/)
  assert.equal(trajectory(readProgress(dir, "s")).rollbacks, 2)
  assert.equal(verdict(readProgress(dir, "s")).status, "blocked")
})

test("ST-RC-01: outlines list symbols with lines; paths stay in the folder", () => {
  const ts = "export function a() {}\nexport class B {\n  run() {\n  }\n}\nexport interface C {}\nexport type D = 1\nexport const e = 1\n  if (x) {\n"
  assert.deepEqual(outlineText(ts, ".ts").map((s) => `${s.line} ${s.kind} ${s.name}`), ["1 function a", "2 class B", "3 method run", "6 interface C", "7 type D", "8 const e"])
  assert.deepEqual(outlineText("class A:\n    def b(self):\n        pass\n", ".py").map((s) => s.name), ["A", "b"])
  assert.deepEqual(outlineText("func (s *S) Run() {}\ntype T struct{}\n", ".go").map((s) => s.name), ["Run", "T"])
  assert.deepEqual(outlineText("x", ".md"), [])
  const dir = repo({ "a.js": "function a() {}\n" })
  assert.equal(outline(dir, "a.js").symbols[0].name, "a")
  assert.throws(() => outline(dir, "../secret.js"), ReconError)
  assert.throws(() => outline(dir, "none.js"), ReconError)
})

test("ST-RC-02: impact finds importers by resolved path, in JS and Python", () => {
  const dir = repo({
    "src/a.js": "1\n",
    "src/b.js": 'import x from "./a.js"\n',
    "src/c.ts": 'const y = require("./a")\n',
    "lib/d.js": 'export { z } from "../src/a"\n',
    "src/other.js": 'import a from "./other-a.js"\n',
    "pkg/m.py": "1\n",
    "pkg/n.py": "from pkg.m import thing\n",
  })
  assert.deepEqual(importers(dir, "src/a.js").sort(), ["lib/d.js", "src/b.js", "src/c.ts"])
  assert.deepEqual(importers(dir, "pkg/m.py"), ["pkg/n.py"])
})

test("ST-RC-03: a long read comes back as one page saying what's left; a short one is left alone", async () => {
  const lines = Array.from({ length: MAX_READ_LINES + 50 }, (_, i) => ({ number: i + 11, text: `line ${i + 11}` }))
  const long = { path: "/p/big.js", offset: 11, lines, totalLines: 900 }
  const page = readPage(long)
  assert.match(page, /^<path>\/p\/big\.js<\/path>\n<type>file<\/type>\n<content>\n11: line 11\n/)
  assert.match(page, /\n410: line 410\n\n\(Showing lines 11-410 of 900\. Use offset=411 to continue/)
  assert.doesNotMatch(page, /411: line/)
  assert.equal(readPage({ ...long, lines: lines.slice(0, MAX_READ_LINES) }), undefined)
  assert.equal(readPage({}), undefined)
  const hook = readHook()
  const accept = async () => ({ kind: "accept" })
  const read = { name: "read", agent: {}, arguments: {} }
  assert.match((await hook(read, { value: long }, accept)).content[0].text, /Showing lines 11-410/)
  assert.equal((await hook(read, { isError: true }, accept)).content, undefined)
  assert.equal((await hook({ ...read, name: "bash" }, { value: long }, accept)).content, undefined)
})

test("ST-SX-01: a write that breaks parsing says so at once; other tools and clean files don't", async () => {
  const dir = repo({})
  writeFileSync(join(dir, "bad.js"), "1 = = 2\n")
  writeFileSync(join(dir, "good.js"), "1\n")
  assert.match(await parseError(join(dir, "bad.js")), /SyntaxError/)
  assert.equal(await parseError(join(dir, "good.js")), undefined)
  const hook = syntaxHook({ cwd: async () => dir })
  const accept = async () => ({ kind: "accept" })
  const said = await hook({ name: "edit", agent: {}, arguments: { file_path: "bad.js" } }, { content: [{ type: "text", text: "ok" }] }, accept)
  assert.match(said.content[1].text, /no longer parses/)
  assert.deepEqual(await hook({ name: "edit", agent: {}, arguments: { file_path: "good.js" } }, { content: [] }, accept), { kind: "accept" })
  assert.deepEqual(await hook({ name: "bash", agent: {}, arguments: {} }, { content: [] }, accept), { kind: "accept" })
})

test("ST-JT-01: a step keeps the heavy tools its words need, and loses the rest", () => {
  const names = ["read", "bash", "browser_open", "browser_read", "rea_tools", "rea_call"]
  const step = (title, files = []) => ({ title, doneWhen: "done", files })
  assert.deepEqual(toolsToHide(names, step("Fix the date parser")), ["browser_open", "browser_read", "rea_tools", "rea_call"])
  assert.deepEqual(toolsToHide(names, step("Fix the login page layout")), ["rea_tools", "rea_call"])
  assert.deepEqual(toolsToHide(names, step("Decompile the binary")), ["browser_open", "browser_read"])
})

test("workspace runners use owner-relative paths and leave raw TS to the confirmed check", () => {
  const dir = repo({
    "package.json": JSON.stringify({ scripts: { test: 'node --test "tools/**/*.test.mjs" && turbo run test' } }),
    "packages/a/package.json": '{"scripts":{"test":"vitest run"}}',
    "packages/b/package.json": '{"devDependencies":{"jest":"*"}}',
    "packages/c/package.json": '{"scripts":{"test":"node --test"}}',
  })
  const paths = ["tools/a.test.mjs", "other/a.test.mjs", "tools/a.test.ts", "packages/a/src/a.test.ts", "packages/b/b.test.ts", "packages/c/c.test.ts"]
  assert.deepEqual(testCommands(dir, paths, "linux"), [
    { runner: "node", files: [paths[0]], command: "node --test 'tools/a.test.mjs'" },
    { runner: "vitest", files: [paths[3]], command: "cd './packages/a' && npx --no-install vitest run 'src/a.test.ts'" },
    { runner: "jest", files: [paths[4]], command: "cd './packages/b' && npx --no-install jest 'b.test.ts'" },
  ])
})

test("same-name tests stay local while two-hop imports cross packages", () => {
  const dir = repo({ "packages/a/package.json": "{}", "packages/b/package.json": "{}" })
  const source = "packages/a/src/evaluate.ts"
  const files = ["packages/a/test/evaluate.test.ts", "packages/b/evaluate.test.ts", "packages/b/consumer.test.ts"]
  const importedBy = new Map([[source, ["packages/b/use.ts"]], ["packages/b/use.ts", [files[2]]]])
  assert.deepEqual(targetedTests(dir, [source], { files, importedBy }), [files[0], files[2]])
})

test("prose and quoted directives are inert, live code and comment suppressions still count", () => {
  const prose = '/** Fail-closed: any 4-4-4 digit grouping */\n// as any\n// <any>\n"// @ts-ignore"\n\'catch {}\'\n`: any`'
  assert.deepEqual(silencers("", prose), [])
  assert.deepEqual(silencers(prose, prose + "\nlet x: /* type */ any"), ["`any`"])
  for (const directive of ["// @ts-ignore", "/* @ts-nocheck */", "// @ts-expect-error", "/* eslint-disable */", "# type: ignore", "# noqa", "# pyright: ignore", "// nolint", "#[allow(dead_code)]"])
    assert.deepEqual(silencers("", directive, directive.startsWith("# ") ? "a.py" : directive.startsWith("#[") ? "a.rs" : "a.ts"), ["a compiler suppression"], directive)
})

test("scoped runners include explicit JS neighbours, normal dependencies and an isolated PowerShell location", () => {
  const dir = repo({ "package.json": '{"scripts":{"test":"node --test a.test.js"}}', "packages/o'ne/package.json": '{"dependencies":{"vitest":"*"}}' })
  const paths = ["b.test.js", "packages/o'ne/b.test.ts"]
  const runs = testCommands(dir, paths, "win32")
  assert.deepEqual(runs.map((r) => r.files), [[paths[0]], [paths[1]]])
  assert.match(runs[1].command, /o''ne.*vitest run 'b.test.ts'/)
  assert.doesNotMatch(runs[1].command, /&&/)
  assert.match(runs[1].command, /finally.*Pop-Location/)
})

test("silencer scanning respects private fields, regex literals and Python comments", () => {
  assert.deepEqual(silencers("", "/**\n Fail-closed: any group\n */", "a.ts"), [])
  assert.deepEqual(silencers("", "class A { #field = 1; x: any = 2 }", "a.ts"), ["`any`"])
  assert.deepEqual(silencers("", "/** Fail-closed: any */ const re = /foo'bar: any/; const s = 'as any'", "a.ts"), [])
  assert.deepEqual(silencers("", "const re = /foo'bar/; const x: any = 'x'", "a.ts"), ["`any`"])
  assert.deepEqual(silencers("", '"""# type: ignore\n: any"""\nx = 1 # any', "a.py"), [])
  assert.deepEqual(silencers("", 'x = "#" # type: ignore', "a.py"), ["a compiler suppression"])
})

test("workspace aliases follow local barrel reexports instead of the root package", () => {
  const paths = '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}'
  const dir = repo({
    "tsconfig.json": paths, "src/lib/index.ts": "export const x = 0",
    "packages/a/package.json": "{}", "packages/a/tsconfig.json": paths,
    "packages/a/src/lib/x.ts": "export const x = 1",
    "packages/a/src/lib/index.ts": 'export { x } from "./x.js"',
    "packages/a/test/value.test.ts": 'import { x } from "@/lib"',
  })
  assert.deepEqual(targetedTests(dir, ["packages/a/src/lib/x.ts"]), ["packages/a/test/value.test.ts"])
  assert.deepEqual(targetedTests(dir, ["src/lib/index.ts"]), [])
})

test("a stale error on the same basename in another workspace does not block the changed file", async () => {
  const dir = repo({ "src/a.ts": "1", "other/src/a.ts": "2", "tsconfig.json": "{}", "node_modules/.bin/tsc": "" })
  writeFileSync(join(dir, "src/a.ts"), "3")
  const old = runner(PASS, { exitCode: 2, timedOut: false, output: "other/src/a.ts(1,2): error TS2322: old" })
  assert.equal((await verify(dir, old.run)).status, "pass")
  assert.ok(old.seen.includes("npm test"))
})

test("a workspace-selected npm script cannot certify the root lint command", async () => {
  const { ciCovers } = await import("../src/ci.js")
  const dir = repo({ "package.json": '{"workspaces":["packages/*"],"scripts":{"check":"npm run lint && npm test","lint":"eslint ."}}', "packages/a/package.json": '{"name":"a","scripts":{"check":"vitest run"}}' })
  const ci = { commands: [{ kind: "check", run: "npm run lint", dir: "" }] }
  assert.deepEqual(ciCovers(dir, "npm run check --workspace=a", "", ci), [])
  assert.deepEqual(ciCovers(dir, "npm run check", "", ci), ["eslint ."])
})

test("test prose cannot count as a removed assertion", () => {
  const live = "test('adds', () => { assert.equal(add(1,2), 3) })"
  assert.equal(weakenedTest("// use assert.equal(a, b) here\n" + live, live, "a.test.ts"), undefined)
  assert.ok(weakenedTest(live, 'const example = "assert.equal(add(1,2), 3)"', "a.test.ts"))
})

test("removing examples in test comments, strings and docstrings keeps live assertion counts", () => {
  for (const example of ['/*\nassert.equal(a,b)\n*/', 'const help = "assert.equal(a,b)"'])
    assert.equal(weakenedTest(example + "\nassert.ok(x)", "assert.ok(x)", "a.test.ts"), undefined)
  assert.equal(weakenedTest('"""\nassert value\n"""\nassert x', "assert x", "test_a.py"), undefined)
  assert.match(weakenedTest("assert.ok(x)", 'const help = "assert.ok(x)"', "a.test.ts"), /fewer assertions/)
})

test("a template interpolation contains live TypeScript", () => {
  assert.deepEqual(silencers("", 'const s = `label: any ${x as any}`', "a.ts"), ["`any`"])
  assert.deepEqual(silencers("", 'const s = `label: any ${"as any"}`', "a.ts"), [])
})
