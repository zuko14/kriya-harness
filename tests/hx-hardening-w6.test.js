import assert from "node:assert/strict"
import { exec, execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import * as anchor from "../plugins/anchor/index.js"
import { login } from "../src/login.js"
import { composition } from "../src/context-meter.js"
import { runDaemon } from "../src/daemon.js"
import { detectCheckers } from "../src/diagnostics.js"
import { constraintsOf } from "../src/digest.js"
import { createGovernor } from "../src/governor.js"
import { lateText } from "../src/late-text.js"
import { describeOllama } from "../src/local-model.js"
import { repairArguments } from "../src/local-stream.js"
import { nextStep, planStatus } from "../src/loop.js"
import { writeAtomic } from "../src/paths.js"
import { importers, jsonc } from "../src/recon.js"
import { rankedMap, repoMaps } from "../src/repo-map.js"
import { chooseLevel, recordOutcome, statsKey } from "../src/route-policy.js"
import { safeRealpath } from "../src/skill-switches.js"
import { ladder, parseable, powershell5, saysNothing, windowsCommand } from "../src/strict.js"
import { parseFailures, detectRunner } from "../src/test-shape.js"
import { repairHook } from "../src/tool-repair.js"
import { checkUrl, isPrivateAddress } from "../src/web-browse.js"
import { confirmCheck, verifyStep, workTree, writeProgress } from "../src/verify.js"
import { spikeRun } from "./fixtures/hx/spike.js"
import { startFakeKriya } from "./fake-kriya.js"
import { freshHome } from "./helpers.js"

// Kriya Harness 3.1.x hardening, the Redemption Arc (Kriya-Tavi status.md): the verdict's fingerprint and early
// rungs, the import graph, argument repair, routing outcomes, the repo map and the prompt cache. Loopback only.

/** A git project: `base` committed, then `files` written on top */
const project = (base = {}, files = {}) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w6-")))
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd: dir, stdio: "pipe" })
  const write = (set) => {
    for (const [rel, text] of Object.entries(set)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true })
      writeFileSync(join(dir, rel), text)
    }
  }
  git("init", "-q")
  write({ "x.txt": "x\n", ...base })
  git("add", "-A")
  git("commit", "-qm", "init")
  write(files)
  return { dir, git, write }
}
// Without the runner's own marker, or a nested `node --test` runs nothing and passes
const { NODE_TEST_CONTEXT: _nested, ...env } = process.env
const shell = (cwd) => (command) =>
  new Promise((done) => exec(command, { cwd, env, ...(process.platform === "win32" && { shell: "pwsh" }) }, (error, stdout, stderr) => done({ exitCode: error ? (error.code ?? 1) : 0, timedOut: false, output: stdout + stderr })))
/** One strict verify of `files` with a check that passes, so only an early rung can fail it */
const strictly = async ({ base, files, sub = "" }) => {
  freshHome()
  const { dir } = project(base, files)
  const cwd = join(dir, sub)
  confirmCheck(cwd, "node -e 0")
  return verifyStep({ cwd, sessionId: "s", run: shell(cwd), guard: true, strict: { readOnly: false } })
}

test("W6-01: a symlinked folder or a nested repository never freezes the fingerprint, so a pass goes stale on the next edit", async () => {
  const { dir, write } = project({ "a.js": "1\n" }, { "a.js": "2\n" })
  const plain = (await workTree(dir)).fingerprint
  mkdirSync(join(dir, "inner"))
  execFileSync("git", ["init", "-q"], { cwd: join(dir, "inner") })
  write({ "inner/b.js": "1\n" })
  if (process.platform !== "win32") symlinkSync(tmpdir(), join(dir, "node_modules"))
  const seen = new Set([plain])
  const changed = async (why) => {
    const { fingerprint } = await workTree(dir)
    assert.ok(!seen.has(fingerprint), why)
    seen.add(fingerprint)
  }
  await changed("the new folders themselves")
  write({ "a.js": "3\n" })
  await changed("a file edited after the pass")
  write({ "inner/b.js": "2\n" })
  await changed("a file edited inside the nested repository")
  assert.equal((await workTree(dir)).fingerprint, (await workTree(dir)).fingerprint, "unchanged work keeps its pass")
})

test("W6-02: valid work is never failed by an early rung that can't judge it", async () => {
  const cases = {
    "JSX in .js": { base: { "package.json": '{"dependencies":{"react":"19"}}' }, files: { "src/App.js": "import React from 'react'\nexport default () => <div>hi</div>\n" } },
    "a tsconfig with comments": { files: { "tsconfig.json": '{\n  /* c */ "compilerOptions": { "strict": true, }, // yes\n}\n' } },
    "a session in a subfolder": { base: { "pkg/a/package.json": '{"type":"module"}' }, files: { "pkg/a/src/m.js": "export const a = 1\n" }, sub: "pkg/a" },
    "a pytest helper": { files: { "tests/conftest.py": "import os\n" } },
    "a broken fixture": { files: { "tests/fixtures/bad.json": "{" } },
    "Python and Node tests together": {
      base: { "package.json": '{"type":"module","scripts":{"test":"node --test"}}' },
      files: { "tests/test_a.py": "def test_a():\n    assert True\n", "tests/b.test.js": "import test from 'node:test'\ntest('b', () => {})\n" },
    },
  }
  for (const [name, input] of Object.entries(cases)) {
    const r = await strictly(input)
    assert.equal(r.status, "pass", `${name}: ${r.command}\n${r.output}`)
  }
})

test("W6-03: the early rungs still catch what is really broken", async () => {
  const cases = {
    "a syntax error": { files: { "a.mjs": "export const = 1\n" } },
    "a broken package.json": { files: { "package.json": "{,}" } },
    "a failing affected test": { base: { "package.json": '{"type":"module","scripts":{"test":"node --test"}}' }, files: { "b.test.js": "import test from 'node:test'\ntest('b', () => { throw new Error('no') })\n" } },
    "a syntax error in a subfolder session": { base: { "pkg/a/package.json": '{"type":"module"}' }, files: { "pkg/a/m.js": "export const = 1\n" }, sub: "pkg/a" },
  }
  for (const [name, input] of Object.entries(cases)) assert.equal((await strictly(input)).status, "fail", name)
})

test("W6-04: test rungs use the project's own runner, one per language, and only what it collects", () => {
  const { dir } = project({ "package.json": '{"scripts":{"test":"vitest run"}}' }, { "tests/test_a.py": "", "src/a.test.ts": "", "tests/helper.ts": "", "tests/conftest.py": "" })
  const tests = ["tests/test_a.py", "src/a.test.ts", "tests/helper.ts", "tests/conftest.py"]
  const rungs = ladder(dir, [], tests, [], "linux", { check: "uv run pytest -x" })
  assert.deepEqual(
    rungs.map((r) => r.command),
    ["uv run pytest -q 'tests/test_a.py'", "npx --no-install vitest run 'src/a.test.ts'"]
  )
  assert.ok(rungs.every((r) => !r.targeted), "two of the four never ran, so a step can't pass on these")
  assert.ok(ladder(dir, [], tests.slice(0, 2), [], "linux").every((r) => r.targeted))
  assert.ok(!ladder(dir, [], tests.slice(0, 1), [], "linux", { check: "cd api && pytest" })[0].command.includes("cd "), "a prefix that moves folder isn't reused")
  assert.equal(ladder(dir, [], ["../other/a.test.ts"], [], "linux").length, 0, "another package's test")
})

test("W6-05: only a runner that ran and failed fails a step", () => {
  const guess = { runner: "pytest", guess: true }
  assert.equal(saysNothing(guess, { exitCode: 1, output: "No module named pytest" }), true)
  assert.equal(saysNothing(guess, { exitCode: 2, output: "ModuleNotFoundError: some_dep" }), true)
  assert.equal(saysNothing(guess, { exitCode: 1, output: "1 failed" }), false)
  assert.equal(saysNothing({ runner: "pytest" }, { exitCode: 2, output: "error during collection" }), false, "the project's own environment is believed")
  assert.equal(saysNothing({ runner: "vitest" }, { exitCode: 1, output: "No test files found, exiting with code 1" }), true)
  assert.equal(saysNothing({ name: "syntax" }, { exitCode: 127, output: "node: not found" }), true)
  assert.equal(saysNothing(guess, { exitCode: 1, output: "No module named pytest", timedOut: true }), false)
  for (const rung of [guess, { runner: "vitest" }, { runner: "jest" }, { runner: "node" }, { name: "types" }]) assert.equal(saysNothing(rung, { exitCode: 1, output: "AssertionError: 1 !== 2" }), false)
})

test("W6-06: Windows PowerShell 5.1 gets the same fail-fast chain; everything else is untouched", () => {
  const ps5 = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
  const out = powershell5("npm run lint && npm test", ps5, "win32")
  assert.equal(out, "npm run lint; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; npm test")
  assert.equal(powershell5("node -e 'a && b' && npm test", ps5, "win32").split("; if (-not $?)").length, 2, "&& inside quotes stays")
  for (const [command, sh, platform] of [
    ["a && b", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", "win32"],
    ["a && b", undefined, "win32"],
    ["a && b", ps5, "linux"],
    ["a && b || c", ps5, "win32"],
    ["npm test", ps5, "win32"],
  ])
    assert.equal(powershell5(command, sh, platform), command)
})

test("W6-06b: in a confined Windows shell Node's test files share one process; no other command, mode or system is touched", () => {
  const policy = { mode: "workspace-write" }
  const at = (command, more) => windowsCommand(command, { shell: "pwsh.exe", policy, platform: "win32", ...more })
  for (const c of ["npm test", "node --test 'test/a.test.js'", "npm.cmd test", "cd web; pnpm test", "npx --no-install c8 node --test"]) {
    assert.ok(at(c).endsWith(`; ${c}`) && at(c).includes("--test-isolation=none"), c)
    for (const more of [{ policy: undefined }, { policy: { mode: "danger-full-access" } }, { platform: "linux" }, { platform: "darwin" }]) assert.equal(at(c, more), c)
  }
  assert.ok(at("npm test", { policy: { mode: "read-only" } }).includes("--test-isolation=none"))
  for (const c of ["pytest -q", "cargo test", "node_modules/.bin/tsc --noEmit", "fnm exec --using 22 npm test", "nvm use 20; npm test", "volta run --node 18 npm test"]) assert.equal(at(c), c)
  // Windows PowerShell 5.1 keeps its chain
  assert.match(at("npm run lint && npm test", { shell: "C:\\x\\powershell.exe" }), /none.*; npm run lint; if \(-not \$\?\).*; npm test$/)
})

test("W6-06c: a real PowerShell gives a Node new enough the option beside its own, and leaves it to this command", { skip: process.platform !== "win32" && "Windows PowerShell" }, () => {
  const run = (command, env) => spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", env: { ...process.env, ...env } })
  const asks = windowsCommand("node -p process.env.NODE_OPTIONS", { policy: { mode: "workspace-write" } })
  assert.equal(run(asks, { NODE_OPTIONS: "" }).stdout.trim(), "--test-isolation=none")
  assert.equal(run(asks, { NODE_OPTIONS: "--no-warnings" }).stdout.trim(), "--no-warnings --test-isolation=none")
  assert.equal(run(asks, { NODE_OPTIONS: "--test-isolation=process" }).stdout.trim(), "--test-isolation=process")
  // An older Node refuses to start with it, so there the command runs as it would have
  const old = mkdtempSync(join(tmpdir(), "kriya-oldnode-"))
  writeFileSync(join(old, "node.cmd"), "@if defined NODE_OPTIONS exit /b 9\r\n@echo old\r\n")
  const PATH = [old, join(process.env.SystemRoot, "System32"), join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0")].join(";")
  const { Path: _, ...rest } = process.env
  const older = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", asks], { encoding: "utf8", env: { ...rest, PATH, NODE_OPTIONS: "" } })
  assert.equal(older.stdout.trim(), "old", older.stderr)
  assert.equal(run(windowsCommand("node -e 'process.exit(3)'", { policy: { mode: "workspace-write" } })).status, 1, "a failure stays one")
})

test("W6-06d: in DSH's real Windows sandbox a test file runs, and only because of it", { skip: process.platform !== "win32" && "Windows sandbox", timeout: 120_000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kriya-confined-"))
  const temp = mkdtempSync(join(tmpdir(), "kriya-confined-temp-"))
  writeFileSync(join(dir, "one.test.cjs"), 'require("node:test").test("one", () => {})\n')
  const runner = createRequire(createRequire(import.meta.url).resolve("@deepseek-ai/dsh/package.json")).resolve("@deepseek-ai/dsh-sandbox-windows-acl/runner")
  const confined = (command) => {
    const r = spawnSync(process.execPath, [runner, "--workspace", dir, "--temp", temp, "--mode", "workspace-write", "--", "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } })
    return { status: r.status, said: `exit ${r.status}\n${r.stdout}\n${r.stderr}` }
  }
  const command = "node --test one.test.cjs"
  t.diagnostic(`what this shell can read: ${JSON.stringify(confined("$v = node -v; [Console]::Out.WriteLine('node said [' + $v + '], exit ' + $LASTEXITCODE + ', ' + $ExecutionContext.SessionState.LanguageMode)").said)}`)
  const plain = confined(command)
  assert.match(plain.said, /spawn EPERM/, plain.said)
  const ours = confined(windowsCommand(command, { policy: { mode: "workspace-write" } }))
  assert.equal(ours.status, 0, ours.said)
  assert.match(ours.said, /pass 1/)
})

test("W6-07: the import graph follows dotted names, Python's import forms, other alphabets and a commented tsconfig", () => {
  const { dir } = project({
    "tsconfig.json": '{\n  /* https://x.test/* */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"], }, }, // end\n}',
    "src/user.service.ts": "export class U {}",
    "src/user.ts": "export const other = 1",
    "src/user.controller.ts": "import { U } from './user.service'",
    "src/q.ts": "import { U } from '@/user.service'",
    "lib/w.ts": "import { U } from 'src/user.service'",
    "src/é.ts": "export const e = 1",
    "src/z.ts": "import { e } from './é'",
    "app/__init__.py": "",
    "app/util.py": "def f(): pass",
    "app/main.py": "from .util import f",
    "app/x.py": "from . import util",
    "app/y.py": "import os, app.util",
    "app/deep/z.py": "from ..util import (\n    f,\n)",
    "app/w.py": "from app import util",
  })
  const by = (rel) => importers(dir, rel).map((r) => r.path ?? r).sort()
  assert.deepEqual(by("src/user.service.ts"), ["lib/w.ts", "src/q.ts", "src/user.controller.ts"])
  assert.deepEqual(by("src/user.ts"), [], "./user.service is not ./user")
  assert.deepEqual(by("src/é.ts"), ["src/z.ts"])
  for (const rel of ["app/main.py", "app/x.py", "app/y.py", "app/deep/z.py", "app/w.py"]) assert.ok(by("app/util.py").includes(rel), rel)
  assert.deepEqual(jsonc('{"a": "// not, } a comment", /* c */ "b": [1, 2,],}'), { a: "// not, } a comment", b: [1, 2] })
})

test("W6-08: argument repair never changes text inside a string (2,000 seeded cases) and never completes a cut-off call", () => {
  let seed = 7
  const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const bits = ["{foo: 1, bar: 2,}", "[1,]", "None", "True,", "it's", '"q"', "\\n", "\\", "\n", "\t", "a: b", ",}", "é", "// x", "'k': 'v'", " "]
  for (let i = 0; i < 2000; i++) {
    const value = { file_path: "a.md", content: Array.from({ length: 1 + next(6) }, () => bits[next(bits.length)]).join(""), limit: next(9), on: next(2) === 0, none: null }
    const good = JSON.stringify(value)
    assert.equal(repairArguments(good), good)
    // What small models get wrong around the strings: bare keys, a trailing comma, Python literals, raw newlines
    const s = JSON.stringify(value.content)
    const raw = next(2) ? s : s.replace(/(\\\\)|\\n|\\t/g, (m, kept) => kept ?? (m === "\\n" ? "\n" : "\t"))
    const bad = `{file_path: "a.md", "content": ${raw}, limit: ${value.limit}, "on": ${value.on ? "True" : "False"}, "none": None,}`
    assert.deepEqual(JSON.parse(repairArguments(bad)), value, bad)
  }
  assert.deepEqual(JSON.parse(repairArguments("{'file_path': 'it\\'s \"a\".py', 'limit': 5}")), { file_path: 'it\'s "a".py', limit: 5 })
  for (const cut of ['{"file_path": "a.md", "content": "half', '{"a": [1, 2', "{'a': 'b"]) assert.equal(repairArguments(cut), cut)
})

test("W6-09: a takeover attempt is judged on takeover attempts, never on easy first ones", () => {
  let stats = {}
  const add = (attempt, level, pass) => (stats = recordOutcome(stats, { cls: statsKey("build", attempt), level, pass }).stats)
  for (let i = 0; i < 30; i++) add(1, "worker", true)
  for (let i = 0; i < 30; i++) add(3, "head", i % 5 < 3)
  const offered = ["head", "worker"]
  assert.equal(chooseLevel({ cls: "build", attempt: 3, offered, stats, adaptive: true }).level, "head")
  // The same rule as before within its own kind
  for (let i = 0; i < 30; i++) add(3, "worker", i % 5 < 3)
  assert.deepEqual(chooseLevel({ cls: "build", attempt: 3, offered, stats, adaptive: true }), { level: "worker", reason: "adapted" })
})

test("W6-10: a plan step that names a missing dependency is skipped, never a crash", () => {
  freshHome()
  const { dir } = project()
  const step = (title, after) => ({ title, doneWhen: "done", files: [], ...(after && { after }) })
  writeProgress(dir, "p", { version: 1, runs: [], plan: { goal: "g", steps: [step("a", [9]), step("b"), step("c", [1])] } })
  const rows = planStatus(dir, "p")
  assert.deepEqual(rows.map((r) => r.status === "skipped"), [true, false, true])
  assert.equal(nextStep(rows).n, 2)
})

test("W6-11: node --test failures are read from TAP too, the leaf once, with its place", () => {
  const tap = `TAP version 13
# Subtest: outer
    # Subtest: adds
    not ok 1 - adds
      ---
      duration_ms: 1.1
      location: '/w/a.test.js:4:3'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:

        3 !== 4
      code: 'ERR_ASSERTION'
      ...
    1..1
not ok 1 - outer
  ---
  duration_ms: 2
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
not ok 2 - later # TODO
  ---
  ...
1..2
# pass 0
# fail 1
`
  assert.equal(detectRunner("npm test", tap), "node")
  const r = parseFailures("node", tap)
  assert.deepEqual(r.failures, [{ name: "adds", assertion: "Expected values to be strictly equal:", at: "/w/a.test.js:4" }])
  assert.deepEqual([r.failed, r.passed], [1, 0])
})

test("W6-12: over the cap, the task's first constraints and the newest ones are kept", () => {
  const kept = constraintsOf(Array.from({ length: 40 }, (_, i) => `You must keep rule number ${i}.`))
  assert.equal(kept.length, 20)
  for (const n of [0, 4, 25, 39]) assert.ok(kept.some((k) => k.includes(`number ${n}.`)), `rule ${n}`)
})

test("W6-13: a missing file isn't blamed on its path being absolute", async () => {
  const hook = repairHook({ root: async () => "/work/app", names: () => ["read", "edit"], schema: () => undefined })
  const accept = { kind: "accept" }
  const run = (name, text) => hook({ agent: {}, name, arguments: { file_path: "/work/app/src/a.js" } }, { isError: true, content: [{ type: "text", text }] }, async () => accept)
  for (const text of ["File not found: /work/app/src/a.js", "old_string was not found", "The file has changed since it was last read"]) assert.deepEqual(await run("edit", text), accept, text)
  assert.match((await run("read", "Invalid arguments")).content[0].text, /"file_path":"src\/a\.js"/, "a call whose arguments were refused still gets the repair")
})

test("W6-14: tsc stays incremental on Linux outside the sandbox; a refused Windows rename is retried, others aren't", () => {
  const { dir } = project({ "tsconfig.json": "{}", "node_modules/.bin/tsc": "", "node_modules/typescript/package.json": "{}" })
  const tsc = (sandboxed) => detectCheckers(dir, { platform: "linux", sandboxed }).find((c) => c.id === "tsc").command("a.ts")
  assert.match(tsc(false), /--incremental/)
  assert.doesNotMatch(tsc(true), /--incremental/)
  const file = join(dir, "state.json")
  let calls = 0
  const rename = (temp, to) => {
    if (++calls < 3) throw Object.assign(new Error("busy"), { code: "EPERM" })
    writeFileSync(to, readFileSync(temp))
    rmSync(temp)
  }
  writeAtomic(file, "1", 0o600, { rename, platform: "win32" })
  assert.equal(readFileSync(file, "utf8"), "1")
  assert.equal(calls, 3)
  calls = 0
  assert.throws(() => writeAtomic(file, "2", 0o600, { rename, platform: "linux" }), /busy/)
  assert.equal(calls, 1)
  assert.equal(readFileSync(file, "utf8"), "1", "the old file is whole")
})

test("W6-15: a queued model request whose caller left uses no slot and no start", { timeout: 10_000 }, async () => {
  const g = createGovernor({ rpm: 10, remote: 1 })
  const first = await g.acquire()
  const left = new AbortController()
  const waiting = g.acquire({ signal: left.signal })
  const behind = g.acquire()
  left.abort()
  await assert.rejects(waiting, { name: "AbortError" })
  first()
  ;(await behind)()
  assert.equal(g.state().served, 2)
  assert.deepEqual(Object.values(g.state().queued).reduce((a, b) => a + b, 0), 0)
  await assert.rejects(g.acquire({ signal: left.signal }), { name: "AbortError" })
  g.close()
})

test("W6-16: the repo map ranks by the request's rare words, and never answers one request with another's map", () => {
  const files = { "src/billing/invoice.js": "export function total() {}\n", "src/mail/send.js": "export function deliver() {}\n" }
  for (let i = 0; i < 40; i++) files[`src/the-format-${i}.js`] = `export const f${i} = 1\n`
  const { dir } = project(files)
  const first = (text) => text.split("\n")[1]
  const maps = repoMaps()
  assert.match(first(maps.get(dir, "fix the format of the total on an invoice").text), /billing\/invoice/)
  assert.match(first(maps.get(dir, "deliver mail twice").text), /mail\/send/)
  assert.equal(maps.get(dir, "deliver mail twice").rebuilt, false)
  assert.equal(rankedMap({ files: [] }), "")
})

test("W6-17: Kriya's changing text is runtime context with context-engine on, the same section as before with it off", () => {
  const calls = []
  const ctx = { systemPrompt: { section: (e) => calls.push(["section", e]), context: (e) => calls.push(["context", e]) } }
  const entry = { name: "kriya:x", order: 1, text: () => "t" }
  lateText(ctx, entry, {})
  lateText(ctx, entry, { KRIYA_CONTEXT_ENGINE: "on" })
  assert.deepEqual(calls.map(([where, e]) => [where, e.name, e.interpolate]), [["section", "kriya:x", false], ["context", "kriya:x", false]])
  // The Context tab still counts it as Kriya's guidance and skills
  const message = { role: "user", content: "g".repeat(400), source: { kind: "runtime-context", sections: [{ name: "kriya:loop-state", text: "g".repeat(300) }, { name: "kriya:router", text: "g".repeat(100) }] } }
  const { chars } = composition({ messages: [message] })
  assert.deepEqual([chars.kriya, chars.skills, chars.messages], [300, 100, 0])
})

test("W6-18: the kept request changes only with a compaction (context-engine on), and is as before with it off", () => {
  const load = (engine) => {
    const prior = process.env.KRIYA_CONTEXT_ENGINE
    const on = new Map()
    let section
    try {
      if (engine) process.env.KRIYA_CONTEXT_ENGINE = "on"
      else delete process.env.KRIYA_CONTEXT_ENGINE
      anchor.apply({ on: (e, fn) => on.set(e, [...(on.get(e) ?? []), fn]), systemPrompt: { section: (e) => (section = e) }, get: () => undefined }, {})
    } finally {
      if (prior === undefined) delete process.env.KRIYA_CONTEXT_ENGINE
      else process.env.KRIYA_CONTEXT_ENGINE = prior
    }
    const agent = { id: "a", session: {}, options: {} }
    return {
      say: (text) => (on.get("agent/inbox/inserted") ?? []).forEach((fn) => fn({ agent, message: { source: { kind: "user" }, content: [{ type: "text", text }] } })),
      compact: () => (on.get("session/event") ?? []).forEach((fn) => fn(agent.session, { type: "compaction/end" })),
      text: () => section.text({ scope: agent }),
    }
  }
  const on = load(true)
  on.say("Build the parser.")
  assert.equal(on.text(), "", "still in the conversation word for word")
  on.compact()
  const kept = on.text()
  assert.match(kept, /Build the parser\./)
  on.say("Also the printer.")
  assert.equal(on.text(), kept, "a later message is in the conversation, so the cached prefix stays")
  on.compact()
  assert.match(on.text(), /Also the printer\./)
  const off = load(false)
  off.say("Build the parser.")
  assert.match(off.text(), /Build the parser\./)
})

test("W6-19: on the real DSH, a plan's progress leaves the system message as it was, and the model still gets the state", { timeout: 300_000 }, async () => {
  const done = (body) => body.messages.filter((m) => m.role === "tool").length
  const { run, chats } = await spikeRun({
    env: { KRIYA_CONTEXT_ENGINE: "on", KRIYA_LOOP: "on" },
    chat: (body) => {
      if (!body.tools?.length) return { content: "Title" }
      if (done(body) === 0) return { toolCall: { name: "kriya_plan", args: { goal: "Two notes", steps: [{ title: "First note", done_when: "a.txt exists" }, { title: "Second note", done_when: "b.txt exists" }] } } }
      return { content: "Stopped here." }
    },
  })
  const asked = chats.map((c) => c.body).filter((b) => b.tools?.length)
  const system = (b) => JSON.stringify(b.messages.filter((m) => m.role === "system"))
  assert.equal(run.code, 0, run.stderr.slice(-600))
  const planned = asked.filter((b) => done(b) > 0)
  assert.ok(planned.length > 0 && planned.every((b) => system(b) === system(asked[0])), "the cached prefix survives the plan")
  assert.match(JSON.stringify(planned.at(-1).messages.filter((m) => m.role === "user")), /Where this task stands[^]*1\. First note: not started/, "the plan's state is in the conversation")
})

test("W6-20: sign-in still waits the seconds the server says between polls", async () => {
  freshHome()
  const fake = await startFakeKriya({ interval: 5, approveAfter: 1 })
  const slept = []
  try {
    await login(fake.url, { say() {}, sleep: async (ms) => slept.push(ms), now: () => 0, browser: false })
  } finally {
    await fake.close()
  }
  assert.deepEqual(slept, [5000, 5000])
})

test("W6-21: a file the plain parser can't judge gets no syntax rung; one it can does", () => {
  const { dir } = project({ "package.json": '{"type":"module"}', "old/package.json": "{}" }, {})
  const at = (rel, text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
    return parseable(dir, rel)
  }
  assert.equal(at("m.js", "export const a = 1\n"), true)
  assert.equal(at("old/m.js", "export const a = 1\n"), false, "ESM where the package says nothing")
  assert.equal(at("old/c.js", "const a = require('a')\nif (a < 1 && 2 > a) a()\n"), true)
  assert.equal(at("v.js", "const v = <App/>\n"), false)
  assert.equal(at("package.json", "{"), true)
  assert.equal(at(".vscode/settings.json", "{}"), false)
  assert.ok(existsSync(join(dir, "m.js")))
})

test("W6-22: Wave 2's fixes that its own tests didn't reach: Ollama's vision flag is read, and the daemon's wait grows", async () => {
  assert.equal(describeOllama("llava", { capabilities: ["completion", "vision"] }).vision, true)
  assert.equal(describeOllama("coder", { capabilities: ["completion"] }).vision, false)
  const stop = new AbortController()
  const waits = []
  const log = (line) => {
    const wait = /trying again in (\d+) s/.exec(line)?.[1]
    if (wait) waits.push(Number(wait))
    if (waits.length === 2) stop.abort()
  }
  await runDaemon({ device: { url: "http://127.0.0.1:9", token: "t" }, folders: [safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w6-")))], signal: stop.signal, log })
  assert.deepEqual(waits, [1, 2])
})

test("W6-23: no spelling of a private IPv6 address passes as public, from DNS either", async () => {
  const inside = ["::", "::1", "0:0:0:0:0:0:0:1", "::7f00:1", "::127.0.0.1", "0:0:0:0:0:ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:a9fe:a9fe", "::ffff:0:7f00:1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "fec0::1", "fe80::1%en0", "fd00:ec2::254", "64:ff9b::7f00:1", "64:ff9b:1::1", "100::1", "2001:0:7f00:1::", "2001::1", "2001:db8::1", "3fff::1", "ff02::1", "4000::1"]
  for (const a of inside) {
    assert.equal(isPrivateAddress(a), true, a)
    await assert.rejects(checkUrl("https://example.com/", { resolve: async () => ["93.184.216.34", a] }), /private network/, a)
  }
  for (const a of ["2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2001:4860:4860::8888", "2400:cb00:2048:1::c629:d7a2", "3fff:1000::1", "::ffff:8.8.8.8", "::ffff:808:808"]) assert.equal(isPrivateAddress(a), false, a)
})
