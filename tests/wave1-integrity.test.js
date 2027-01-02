import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { unlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { freshHome } from "./helpers.js"
import { dataGuard, dataAtRisk } from "../src/data-undo.js"
import { autoSafetyGuard } from "../src/auto-safety.js"
import { apply, storeGuard } from "../plugins/keyguard/index.js"
import { mayRun } from "../src/my-mcp.js"
import { runGates } from "../src/gates/index.js"
import { stackGate } from "../src/gates/stack.js"
import { sastGate } from "../src/gates/sast.js"
import { useStack } from "../src/stack.js"
import { blindReviewer } from "../src/blind-review.js"
import * as critic from "../src/critic.js"
import { checkFiles, clearCheck, confirmCheck, currentVerdict, onOriginals, originalsRoot, progressFiles, readProgress, verdict, verdictText, verifyStep, writeProgress } from "../src/verify.js"

function fixture(t, git = false) {
  const home = realpathSync.native(freshHome())
  process.env.KRIYA_HOME = home
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "wave-proof-")))
  t.after(() => [cwd, home].forEach(p => rmSync(p, { recursive: true, force: true })))
  const put = (path, body = "") => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), body)
  }
  if (git) {
    put("tsconfig.json", "{}")
    for (const args of ["init -q", "add .", "-c user.name=test -c user.email=test@example.invalid commit -qm base"])
      execFileSync("git", args.split(" "), { cwd })
    confirmCheck(cwd, "check")
  }
  const verify = (opts = {}) => verifyStep({ cwd, sessionId: "s", step: "all", run: async () => ({ exitCode: 0, output: "" }), ...opts })
  return { cwd, home, put, verify }
}

test("HXR-376 warnings never grant authority", async t => {
  const { cwd } = fixture(t)
  const guard = dataGuard({ cwd: () => cwd, taken() {}, agents() {}, approval() {}, save: async () => ({ missing: [{ name: "db", why: "missing" }] }) })
  for (const command of ["dropdb a", "dropdb a", "dropdb b"])
    assert.equal((await guard({ agent: {}, name: "bash", arguments: { command } }, assert.fail)).kind, "deny")
})
test("HXR-377 ambiguous scope and wrapped SQL", async t => {
  const { cwd } = fixture(t)
  for (const cmd of ["(dropdb app)", "echo 'drop table t' | cat | psql", "env -i sh -c 'dropdb app'", "echo $(dropdb app)"])
    assert.ok(dataAtRisk(cmd, { cwd })?.postgres, cmd)
  const guard = dataGuard({ cwd: () => join(cwd, "missing"), taken() {}, warn() {}, save: async () => undefined })
  assert.equal((await guard({ agent: {}, name: "bash", arguments: { command: "dropdb app" } }, assert.fail)).kind, "deny")
})
test("HXR-378 config shim and workspace manifest", async t => {
  const { cwd, put, verify } = fixture(t, true)
  const paths = ["apps/a/tsconfig.build.json", "jsconfig.json", "pnpm-workspace.yaml", "package-lock.json"]
  assert.deepEqual(checkFiles(paths), paths)
  put("tsconfig.json", '{"compilerOptions":{"paths":{"dep":["shim"]}}}')
  put("apps/a/package.json", '{"name":"dep"}')
  const result = await verify({ v2: {}, run: async (_, { workdir = cwd } = {}) => {
    assert.ok(existsSync(join(workdir, "apps/a/package.json")))
    return { exitCode: readFileSync(join(workdir, "tsconfig.json"), "utf8").includes("paths") ? 0 : 1, output: "error TS2307" }
  } })
  assert.equal(result.status, "fail")
})
test("HXR-379 required checkpoint failure", async t => {
  const { put, verify } = fixture(t, true)
  put("a.test.js")
  put(".git/refs/kriya", "blocked")
  assert.equal((await verify({ v2: {} })).status, "fail")
})
test("HXR-380 linked targets and interrupted replay", async t => {
  const { cwd, put } = fixture(t, true)
  put("target", "private")
  rmSync(join(cwd, "tsconfig.json"))
  if (process.platform === "win32") {
    put("target-dir/private", "private")
    symlinkSync(join(cwd, "target-dir"), join(cwd, "tsconfig.json"), "junction")
  } else symlinkSync("target", join(cwd, "tsconfig.json"))
  assert.equal(await onOriginals(cwd, ["tsconfig.json"], assert.fail), undefined)
  assert.equal(readFileSync(join(cwd, "target"), "utf8"), "private")
  if (process.platform === "win32") assert.equal(readFileSync(join(cwd, "target-dir/private"), "utf8"), "private")
  unlinkSync(join(cwd, "tsconfig.json"))
  put("tsconfig.json", "mine")
  await assert.rejects(onOriginals(cwd, ["tsconfig.json"], async copy => {
    assert.notEqual(copy, cwd)
    put("tsconfig.json", "concurrent")
    throw Error("interrupt")
  }), /interrupt/)
  assert.equal(readFileSync(join(cwd, "tsconfig.json"), "utf8"), "concurrent")
})
test("HXR-381 internals and HXR-382 owner rules", t => {
  const { cwd, home } = fixture(t)
  const denied = path => storeGuard({ name: "read", agent: { session: { header: { cwd } } }, arguments: { path } }, home)
  for (const path of ["../kriya-harness/src/verify.js", join(process.cwd(), "src/critic.js"), ".kriya/rules/project.json", "~/.kriya/rules/personal.json", join(home, "custom/state")]) assert.ok(denied(path), path)
  symlinkSync(join(process.cwd(), "src"), join(cwd, "source"), process.platform === "win32" ? "junction" : "dir")
  assert.ok(denied("source/verify.js"))
  assert.ok(denied("/project/.kriya/rules/foo.json"))
  symlinkSync(home, join(cwd, "alias"), process.platform === "win32" ? "junction" : "dir")
  assert.ok(denied("alias/rules/personal.json"))
  assert.ok(storeGuard({ name: "bash", arguments: { command: "cat ../kriya-harness/src/verify.js" } }, home))
  for (const path of ["src/verify.js", "node_modules/pkg/src/index.js", "/usr/lib/python3/os.py"]) assert.equal(denied(path), undefined)
})
test("HXR-383 lost fingerprint", async t => {
  const { cwd, verify } = fixture(t, true)
  await verify()
  for (const tree of [async () => undefined, async () => { throw Error("gone") }])
    assert.ok((await currentVerdict(cwd, "s", tree)).stale)
})
const pass = { step: "1 spec", status: "pass" }
test("HXR-384 red and targeted evidence require whole green", () => {
  for (const extra of [{ red: true }, { scope: "targeted" }]) {
    const runs = [{ ...pass, ...extra }]
    assert.equal(verdict({ runs }).status, "partial")
    assert.equal(verdict({ runs: [...runs, { ...pass, step: "final" }] }).status, "verified")
  }
})
test("HXR-385 confirmation revision, cwd and clear", async t => {
  const { cwd, verify, put } = fixture(t, true)
  put("sub/a")
  const same = () => new Date(0)
  confirmCheck(cwd, "check", same)
  await verify()
  assert.equal((await currentVerdict(cwd, "s")).status, "verified")
  assert.ok((await currentVerdict(join(cwd, "sub"), "s")).stale)
  confirmCheck(cwd, "check", same)
  assert.ok((await currentVerdict(cwd, "s")).stale)
  await verify()
  clearCheck(cwd)
  assert.ok((await currentVerdict(cwd, "s")).stale)
})
test("HXR-386 damaged proof cannot be overwritten", t => {
  const { cwd } = fixture(t)
  const file = progressFiles(cwd, "s").json
  mkdirSync(dirname(file), { recursive: true })
  for (const body of ["{", '{"runs":false}']) {
    writeFileSync(file, body)
    assert.throws(() => readProgress(cwd, "s"))
    assert.throws(() => writeProgress(cwd, "s", { runs: [] }))
    assert.equal(readFileSync(file, "utf8"), body)
  }
})
test("HXR-387 contracts survive markdown failure with run", async t => {
  const { cwd, verify } = fixture(t, true)
  mkdirSync(progressFiles(cwd, "s").md, { recursive: true })
  await assert.rejects(verify({ gates: async () => ({ results: [], contracts: { schema: "hash" } }) }),
    e => e.code === "EISDIR" || (process.platform === "win32" && ["EPERM", "EACCES"].includes(e.code)))
  const p = readProgress(cwd, "s")
  assert.equal(p.runs.length, 1)
  assert.equal(p.contracts.schema, "hash")
})
test("HXR-388 assurance distinguishes missing gates and review", () => {
  const v = verdict({ runs: [{ ...pass, gates: [{ id: "G-STACK", status: "not_checked" }] }], critiques: [critic.reviewEntry("1 spec", undefined)] })
  assert.notEqual(verdictText(v), "verified")
  assert.deepEqual([v.check, v.gate, v.review], ["pass", "not_checked", "unavailable"])
})
test("HXR-389 direct final preserves role gates", async t => {
  const { verify } = fixture(t, true)
  await verify({ gates: input => runGates({ ...input, cartridge: { role: "database" } }) })
  const final = await verify({ step: "direct", gates: runGates })
  assert.ok(final.gates.some(g => g.id === "G-STACK"))
})
test("HXR-390 unavailable blind review retries same tree once", async () => {
  const kept = [], agent = {}
  const r = blindReviewer({ wanted: () => true, cwd() {}, verdict: () => ({}), snapshot: () => "new", changes: () => ["a","b"].map(path => ({ path, diff: "+" })), words: () => [], ask: async () => kept.length ? [] : undefined, keep: (_, __, e) => kept.push(e) })
  r.begin(agent)
  r.saved(agent, "old")
  for (let i = 0; i < 3; i++) await r.stopping({ agent })
  assert.deepEqual(kept.map(e => !!e.unavailable), [true, false])
})
test("HXR-391 stuck critic is bounded and partial work disclosed", async () => {
  let disposed = false
  const result = await critic.boundedReview(async () => ({ result: new Promise(() => {}), dispose: () => { disposed = true } }), 10)
  assert.equal(result, undefined)
  assert.ok(disposed)
  assert.equal(verdict({ runs: [pass], critiques: [critic.reviewEntry("1 spec", [], { incomplete: true })] }).review, "incomplete")
})
test("HXR-392 unresolved connector policy denies trusted mutation", async () => {
  assert.match(await mayRun({ server: { trust: "allow" }, tool: {}, policyError: true, ask: assert.fail }), /policy/i)
})
test("HXR-393 secrets coverage and unreadable paths", async t => {
  const { cwd: root, put } = fixture(t, true)
  put("huge", "a".repeat(307201))
  put("binary", "a\0b")
  put("text", "ok")
  symlinkSync(join(root, "gone"), join(root, "broken"), process.platform === "win32" ? "junction" : "file")
  const { results } = await runGates({ root, changed: ["huge", "binary", "text", "broken"] })
  const scan = results.find(g => g.id === "G-SECRETS")
  assert.equal(scan.status, "not_checked")
  assert.deepEqual(scan.scanned, ["text"])
  assert.deepEqual(scan.excluded, ["huge", "binary"])
  assert.deepEqual(scan.unreadable, ["broken"])
  for (const file of ["huge", "binary", "broken"]) {
    const one = await runGates({ root, changed: [file] })
    assert.equal(one.results.find(g => g.id === "G-SECRETS").status, "not_checked")
  }
})
test("HXR-394 SAST batches and incomplete output", async t => {
  const { cwd: root, put } = fixture(t)
  const changed = Array.from({ length: 201 }, (_, i) => i + ".js")
  changed.forEach(path => put(path))
  for (const [code, errors, status] of [[0, [], "pass"], [2, [], "not_checked"], [0, [{}], "not_checked"]]) {
    let count = 0
    const run = async (cmd, args) => {
      if (args[0] !== "scan") return { code: 0, stdout: "rules" }
      count += args.slice(args.indexOf("--") + 1).length
      return { code, stdout: JSON.stringify({ results: [], errors }) }
    }
    assert.equal((await sastGate({ root, changed, run })).status, status)
    if (!code && !errors.length) assert.equal(count, 201)
  }
})
test("HXR-395 stack framing, coverage and HXR-396 missing migration", async t => {
  const { cwd: root, put } = fixture(t)
  useStack(root, { db: "postgresql://postgres@127.0.0.1:5432/app" })
  const file = "migrations/a.sql"
  put(file, "create table a(id int);")
  const gate = stdout => stackGate({ root, changed: [file], tenantTables: () => true, run: async () => ({ code: 0, stdout }) })
  for (const body of ["", "KRIYA-RLS-BEGIN\nKRIYA-RLS-END"]) assert.equal((await gate(body)).status, "not_checked")
  assert.equal((await gate("KRIYA-RLS-BEGIN\npublic.a|true|NaN\nKRIYA-RLS-END")).status, "not_checked")
  assert.equal((await gate("KRIYA-RLS-BEGIN\r\npublic.a|false|0\r\nKRIYA-RLS-END\r\n")).status, "fail")
  rmSync(join(root, file))
  assert.equal((await gate("")).status, "not_checked")
})
test("HXR-397 red reruns match first assertion and exit", async t => {
  const { cwd: root } = fixture(t)
  const initial = { exitCode: 1, output: "AssertionError: expected 3" }
  for (const delta of [{ aborted: true }, { kind: "runtime" }, { exitCode: null }, { exitCode: 2 }, { output: "AssertionError: expected 4" }]) {
    const r = await runGates({ root, changed: [], cartridge: { role: "sdet" }, red: true, initial, output: initial.output, rerun: async () => ({ ...initial, ...delta }) })
    assert.equal(r.failure?.id, "G-FLAKE")
  }
})
test("HXR-398 actual shell confinement or refusal", async t => {
  const { cwd, home, put } = fixture(t)
  put("hidden")
  mkdirSync(join(home, "egress"))
  writeFileSync(join(home, "egress/never.json"), JSON.stringify({ paths: [join(cwd, "hidden")] }))
  const guards = []
  const sandbox = { confine: async argv => ({ argv }) }
  apply({ on() {}, tools: { guard: fn => guards.push(fn) }, inject: (_, fn) => fn({ sandbox }) })
  const exec = { name: "bash", arguments: { command: "pwd" }, agent: { session: { header: { cwd } } } }
  await assert.rejects(sandbox.confine(["sh"]), /wall/)
  await assert.rejects(sandbox.confine(undefined), /wall/)
  if (process.platform === "darwin") {
    assert.equal(guards.at(-1)(exec), undefined)
    const profile = (await sandbox.confine(["/usr/bin/sandbox-exec", "-p", "(version 1)", "sh"])).argv[2]
    assert.match(profile, /hidden/)
    assert.match(profile, /kriya-harness\/src/)
    sandbox.confine = async argv => ({ argv })
    assert.match(guards.at(-1)(exec), /wall/)
  }
})
test("HXR-399 auto safety binds scope and policy", async t => {
  const { cwd, home } = fixture(t)
  let dir = cwd, revision = 1, calls = 0
  const guard = autoSafetyGuard({ cwdOf: () => dir, isAuto: () => true, words: () => ["go"], policyOf: () => revision, judge: async () => { calls++; return { verdict: "no_objection" } } })
  const exec = { name: "bash", agent: {}, arguments: { command: "npm publish" } }
  const run = () => guard(exec, async () => ({ kind: "allow" }))
  await run()
  dir = home
  await run()
  revision++
  await run()
  assert.equal(calls, 3)
  exec.agent.session = { id: "another" }
  await run()
  assert.equal(calls, 4)
})

test("HXR-400 mixed targets and volume resets cannot borrow a database snapshot", async t => {
  const { cwd } = fixture(t, true)
  const { saveData } = await import("../src/data-undo.js")
  assert.ok((await saveData({ cwd, command: "docker compose down -v" }))?.missing.length)
  useStack(cwd, { db: "postgresql://postgres@127.0.0.1:5432/app" })
  for (const command of ["dropdb app && dropdb other", "dropdb app && sh -c 'dropdb other'", "psql postgres://localhost/app -c 'drop table a'; psql postgres://localhost/other -c 'drop table b'"]) {
    let invoked = false
    const result = await saveData({ cwd, command, tools: () => { invoked = true; throw Error("unexpected snapshot") } })
    assert.equal(invoked, false, command)
    assert.ok(result.missing.length)
  }
})

test("HXR-401 changed command cannot spend pending approval", async t => {
  const { cwd } = fixture(t)
  const exec = { name: "bash", agent: {}, arguments: { command: "dropdb app" } }
  const guard = dataGuard({ cwd: () => cwd, taken() {}, agents() {}, approval: () => ({ effectivePolicy: () => "ask", request: async ({ reason }) => {
    assert.ok(reason.includes(cwd))
    exec.arguments.command = "dropdb other"
    return "allowed-once"
  } }) })
  assert.equal((await guard(exec, assert.fail)).kind, "deny")
})

test("HXR-402 added text beginning with pluses and failed diffs", async t => {
  const { cwd: root, put } = fixture(t, true)
  put("tsconfig.json", "++AKIA" + "Q".repeat(16))
  const scan = async base => (await runGates({ root, changed: ["tsconfig.json"], base })).results.find(g => g.id === "G-SECRETS")
  assert.equal((await scan("HEAD")).status, "fail")
  assert.equal((await scan("bad-ref")).status, "not_checked")
})

test("HXR-403 final check without gate runner cannot erase omitted evidence", () => {
  const runs = [{ ...pass, gates: [{ id: "G-STACK", required: true, status: "not_checked" }] }, { ...pass, step: "final" }]
  assert.equal(verdict({ runs }).gate, "not_checked")
  assert.equal(verdict({ runs }).status, "partial")
})

test("HXR-404 loss of Git on a subsequent run cannot mint a fresh pass", async t => {
  const { verify } = fixture(t, true)
  await verify()
  assert.notEqual((await verify({ tree: async () => undefined })).verdict, "verified")
})

test("HXR-405 unresolved red exit is not spec evidence", async t => {
  const { verify, put } = fixture(t, true)
  put("a.test.js")
  for (const exitCode of [null, 137]) {
    const run = async (_, opts) => opts ? { exitCode: 0 } : { exitCode, output: "AssertionError: crashed" }
    assert.equal((await verify({ expect: "red", run })).status, "fail")
  }
})

test("HXR-406 a replaced check during dispatch cannot issue a pass", async t => {
  const { cwd, verify } = fixture(t, true)
  const result = await verify({ run: async () => {
    confirmCheck(cwd, "different")
    return { exitCode: 0, output: "" }
  } })
  assert.notEqual(result.status, "pass")
})

test("HXR-407 blind diff failure is recorded as unavailable", async () => {
  const kept = [], agent = {}
  const r = blindReviewer({ wanted: () => true, cwd() {}, verdict: () => ({}), snapshot: () => "new", changes: async () => { throw Error("gone") }, ask: assert.fail, keep: (_, __, entry) => kept.push(entry) })
  r.begin(agent)
  r.saved(agent, "old")
  await r.stopping({ agent })
  assert.ok(kept[0].unavailable)
})

test("HXR-408 wrapped file removals cannot escape the resolved scope", async t => {
  const { cwd, home, put } = fixture(t, true)
  put("sub/file")
  put("dev.db")
  assert.deepEqual(dataAtRisk("(cd sub && echo hi); rm dev.db", { cwd })?.files, ["dev.db"])
  const guard = dataGuard({ cwd: () => cwd, taken() {}, agents() {}, approval() {}, warn() {} })
  writeFileSync(join(home, "away.db"), "")
  for (const command of ["cd " + home.replaceAll("\\", "/") + " && rm away.db", "rm " + join(home, "away.db").replaceAll("\\", "/"), "env -C sub sh -c 'rm ../dev.db'"]) {
    assert.equal((await guard({ name: "bash", arguments: { command }, agent: {} }, assert.fail)).kind, "deny", command)
  }
})

test("HXR-409 same-millisecond data snapshots preserve creation order", async t => {
  const { cwd, put } = fixture(t, true)
  const { saveData, listData } = await import("../src/data-undo.js")
  put(".gitignore", "dev.db\n")
  put("dev.db", "local")
  const now = () => new Date("2026-12-23T10:01:01Z")
  const save = async () => (await saveData({ cwd, command: "rm dev.db", now })).entry
  const first = await save()
  const second = await save()
  assert.ok(second.at > first.at)
  assert.equal(listData(cwd)[0].id, second.id)
})

test("originalsRoot scopes workspace-write sandboxPolicy only for active originals copies", async t => {
  const { commandRunner } = await import("../plugins/loop/index.js")
  const { cwd, put } = fixture(t, true)
  put("sub/file.js", "export const x = 1\n")
  const seen = []
  let mode = "workspace-write"
  const run = commandRunner(
    {
      shellEnv: { collect: () => ({}) },
      shell: {
        resolve: (spec) => (seen.push(spec), spec),
        execute: async () => ({ result: async () => ({ exitCode: 0, timedOut: false, aborted: false, stdout: { text: "" }, stderr: { text: "" } }) }),
      },
    },
    { resolve: () => ({ mode, workspaceRoot: cwd }) },
  )
  const exec = { agent: { session: {} }, signal: new AbortController().signal }
  let savedCopy
  await onOriginals(cwd, ["tsconfig.json"], async (copy) => {
    savedCopy = copy
    assert.equal(originalsRoot(copy), copy)
    assert.equal(originalsRoot(join(copy, "sub")), copy)
    assert.equal(originalsRoot(`${copy}-other`), undefined)
    assert.equal(originalsRoot(cwd), undefined)
    await run("echo hi", exec, join(copy, "sub"))
    assert.equal(seen.at(-1).sandboxPolicy.workspaceRoot, copy)
    mode = "read-only"
    await run("echo ro", exec, copy)
    assert.equal(seen.at(-1).sandboxPolicy.workspaceRoot, cwd)
    mode = "workspace-write"
    await run("echo root", exec, cwd)
    assert.equal(seen.at(-1).sandboxPolicy.workspaceRoot, cwd)
  })
  assert.equal(originalsRoot(savedCopy), undefined)
})

test("privateDir and sidecar round-trip through locked writes, reads, and removal", async t => {
  const { chmodSync, existsSync } = await import("node:fs")
  const { privateDir, sidecar } = await import("../src/private-sidecar.js")
  const { home } = fixture(t, false)
  const dir = privateDir(home, "decision-replay", "a".repeat(32))
  const s = sidecar(dir, "sample")
  assert.equal(s.read(), null)
  s.locked(() => s.write({ step: 1 }))
  assert.deepEqual(s.read(), { step: 1 })
  s.locked(() => s.write({ step: 2 }))
  assert.deepEqual(s.read(), { step: 2 })
  s.remove()
  assert.equal(existsSync(join(dir, "sample.json")), false)
  assert.equal(s.read(), null)
  if (process.platform === "win32") return
  s.write({ step: 3 })
  chmodSync(join(dir, "sample.json"), 0o644)
  assert.throws(() => s.read(), /Unsafe private storage/)
  chmodSync(dir, 0o755)
  assert.throws(() => privateDir(home, "decision-replay", "a".repeat(32)), /Unsafe private/)
})

test("writeAtomic keeps the target intact and removes its temp file when rename fails", async t => {
  const { readdirSync } = await import("node:fs")
  const { writeAtomic } = await import("../src/paths.js")
  const { home } = fixture(t, false)
  const target = join(home, "state.json")
  writeAtomic(target, '{"ok":1}')
  assert.equal(readFileSync(target, "utf8"), '{"ok":1}')
  assert.throws(() => writeAtomic(target, '{"ok":2}', 0o600, { rename: () => { throw Object.assign(new Error("boom"), { code: "EIO" }) } }), /boom/)
  assert.equal(readFileSync(target, "utf8"), '{"ok":1}')
  assert.deepEqual(readdirSync(home), ["state.json"])
})
