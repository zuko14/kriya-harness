import assert from "node:assert/strict"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { git, gitSync } from "../src/git.js"
import { addNever } from "../src/never-send.js"

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wave one ")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
const put = (root, name, data) => writeFileSync(join(root, name), typeof data === "string" ? data : JSON.stringify(data), { mode: 0o755 })
const schema = (required = ["id"], extra = {}) => ({ type: "object", properties: { id: { type: "string" }, ...extra }, required })
async function pair(t) {
  const { contractClosure } = await import("../src/contract-closure.js")
  const side = () => {
    const root = fixture(t)
    put(root, "api.json", { op: { $ref: "#/a~1b~0" }, "a/b~": { $ref: "./defs.json#/nested" } })
    put(root, "defs.json", { nested: { $ref: "leaf.json#" } })
    put(root, "leaf.json", schema())
    return { root, path: "api.json", mapped: ["defs.json", "leaf.json"] }
  }
  const provider = side(),
    consumer = side()
  const check = (options = {}) => contractClosure({ provider, consumer, operation: "get", pointer: "/op", direction: "response", ...options })
  return { provider, consumer, check }
}
test("H41-02 transitive response guarantees, open additions and synthetic witness", async (t) => {
  const { provider, check } = await pair(t)
  const first = check()
  assert.equal(first.state, "pass")
  put(provider.root, "leaf.json", schema(["id"], { extra: { type: "integer" } }))
  assert.equal(check().state, "pass")
  assert.notEqual(check().subjectHash, first.subjectHash)
  put(provider.root, "leaf.json", schema([]))
  assert.equal(check().state, "fail")
  assert.ok(check().witness)
  assert.equal(check({ direction: "request" }).state, "pass")
})
test("H41-02 extra request requirement and narrower enum", async (t) => {
  const { provider, consumer, check } = await pair(t)
  put(provider.root, "leaf.json", schema(["id", "extra"], { extra: { type: "boolean" } }))
  assert.equal(check({ direction: "request" }).state, "fail")
  put(provider.root, "leaf.json", { type: "string", enum: ["a"] })
  put(consumer.root, "leaf.json", { type: "string", enum: ["a", "private"] })
  const result = check({ direction: "request" })
  assert.equal(result.state, "fail")
  assert.ok(!JSON.stringify(result).includes("private"))
  assert.equal(check().state, "pass")
})
test("H41-02 unresolved, unsupported, cycle, exhausted, case and link are unknown", async (t) => {
  const { provider, check } = await pair(t)
  assert.equal(check({ budget: 1 }).state, "unknown")
  for (const leaf of [
    { $ref: "#" },
    { $ref: "https://invalid/" },
    { $ref: "../escape.json" },
    { type: "object", allOf: [] },
    { $schema: "unknown", ...schema() },
  ]) {
    put(provider.root, "leaf.json", leaf)
    assert.equal(check().state, "unknown")
  }
  put(provider.root, "leaf.json", schema())
  put(provider.root, "defs.json", { nested: { $ref: "Leaf.json" } })
  provider.mapped.push("Leaf.json")
  assert.equal(check().state, "unknown")
  if (process.platform !== "win32") {
    rmSync(join(provider.root, "leaf.json"))
    symlinkSync(join(provider.root, "api.json"), join(provider.root, "leaf.json"))
    put(provider.root, "defs.json", { nested: { $ref: "leaf.json" } })
    assert.equal(check().state, "unknown")
  }
})
test("H41-01 package pins and bounds, CRLF, opaque command and missing Rust", async (t) => {
  const { runtimeProof } = await import("../src/check-runtime.js")
  const root = fixture(t)
  const a = join(root, "a"),
    b = join(root, "b")
  for (const path of [a, b]) mkdirSync(path)
  put(root, "package.json", { engines: { node: ">=18" } })
  put(a, ".nvmrc", process.version + "\r\n")
  put(b, ".nvmrc", "0.1.2")
  const runtime = { runner: "node", executable: process.execPath }
  const check = (cwd, command = "node --test") => runtimeProof({ root, cwd, command, runtime })
  const first = check(a)
  assert.equal(first.state, "pass")
  assert.equal(check(b).state, "fail")
  assert.equal(check(a, "npm test").state, "unknown")
  assert.equal(check(a, "node --test && npm test").state, "unknown")
  put(a, ".nvmrc", process.version)
  assert.notEqual(first.subjectHash, check(a).subjectHash)
  put(root, "package.json", { engines: { node: "^24" } })
  assert.equal(check(a).state, "unknown")
  put(root, "Cargo.toml", '[package]\r\nrust-version = "1.80"\r\n')
  put(b, "rust-toolchain.toml", '[toolchain]\nchannel = "1.80.1"\n')
  assert.equal(runtimeProof({ root, cwd: b, command: "rustc --test x.rs", runtime: { runner: "rustc", executable: join(root, "missing") } }).state, "unknown")
})
test("H41-01 direct runner ignores PATH, rejects replacement and shims", async (t) => {
  isolatedHome(t)
  const { runtimeProof, runBound } = await import("../src/check-runtime.js")
  const root = fixture(t),
    bin = fixture(t)
  const file = process.platform === "win32" ? "node.exe" : "node"
  const executable = join(bin, file)
  copyFileSync(process.execPath, executable)
  put(root, ".nvmrc", process.version)
  put(root, "node", `#!/bin/sh\n: > "${root}/decoy"`)
  const args = { root, cwd: root, runtime: { executable, runner: "node" }, command: "node --test" }
  const old = process.env.PATH
  process.env.PATH = root
  try {
    const result = await runBound(args, async (command) => {
      assert.ok(command.includes(executable))
      return { exitCode: 0, output: "" }
    })
    assert.equal(result.runtime.state, "pass")
    assert.ok(!existsSync(join(root, "decoy")))
    rmSync(executable)
    put(bin, file, "#!/bin/sh\necho " + process.version)
    assert.equal(runtimeProof(args).state, "unknown")
    assert.equal(runtimeProof({ ...args, runtime: { runner: "node", executable: "C:\\Program Files\\node.cmd" } }).state, "unknown")
  } finally {
    process.env.PATH = old
  }
})
test("H41-08 no wall even with full access, root and policy binding, narrow read", async (t) => {
  const { executionProof, readAllowed } = await import("../src/execution-proof.js")
  const root = fixture(t),
    home = fixture(t)
  put(root, "private file", "dummy protected")
  put(root, "public file", "allowed\r\n")
  addNever("private file", root, home)
  const opts = { root, home, operationClass: "shell", policy: "full" }
  const proof = executionProof(opts)
  assert.equal(proof.state, "fail")
  assert.ok(!JSON.stringify(proof).includes(root))
  for (const change of [{ root: home }, { policy: "restricted" }]) assert.notEqual(proof.subjectHash, executionProof({ ...opts, ...change }).subjectHash)
  assert.equal(readAllowed(opts, "public file"), "allowed\r\n")
  for (const file of ["private file", "../outside", "C:\\private file"]) assert.throws(() => readAllowed(opts, file))
})
test("H41-08 sync and async Git refuse before even config discovery under a writer", async (t) => {
  const root = fixture(t)
  put(root, "git", "#!/bin/sh\n: > dispatched")
  for (const call of [gitSync, git]) {
    const result = await call(["status"], { cwd: root, base: { PATH: root }, writerState: "active" })
    assert.equal(result.code, 128)
    assert.match(result.stderr, /immutable/)
    assert.ok(!existsSync(join(root, "dispatched")))
  }
})

function isolatedHome(t) {
  const old = process.env.KRIYA_HOME
  process.env.KRIYA_HOME = fixture(t)
  t.after(() => {
    if (old === undefined) delete process.env.KRIYA_HOME
    else process.env.KRIYA_HOME = old
  })
  return process.env.KRIYA_HOME
}

test("H41-01 owner confirmation binds an actual verify verdict and recipe", async (t) => {
  const { confirmCheck, currentVerdict, verifyStep } = await import("../src/verify.js")
  const { readRecipe, confirmRecipe } = await import("../src/ready.js")
  isolatedHome(t)
  const cwd = fixture(t)
  put(cwd, "package.json", { engines: { node: ">=18" } })
  const sessionId = "runtime-session"
  const tree = async () => ({ fingerprint: "same", changed: [] })
  confirmCheck(cwd, "node --test", undefined, { runtime: { runner: "node", executable: process.execPath } })
  let calls = 0
  const verify = () =>
    verifyStep({
      cwd,
      sessionId,
      step: "one",
      tree,
      run: async (command, options) => {
        assert.ok(command.includes(realpathSync(process.execPath)))
        assert.equal(options.workdir, cwd)
        calls++
        return { exitCode: 0, output: "", timedOut: false }
      },
    })
  assert.equal((await verify()).status, "pass")
  assert.equal((await currentVerdict(cwd, sessionId, tree)).status, "verified")
  put(cwd, "package-lock.json", {})
  assert.equal((await currentVerdict(cwd, sessionId, tree)).stale, true)
  mkdirSync(join(cwd, ".kriya"))
  put(cwd, ".kriya/worktree.json", { install: "npm ci" })
  assert.equal((await verify()).status, "fail")
  assert.equal(calls, 1)
  confirmRecipe(cwd, readRecipe(cwd).id)
  assert.equal((await verify()).status, "pass")
  put(cwd, ".kriya/worktree.json", { install: "npm ci --offline" })
  assert.equal((await verify()).status, "fail")
  assert.equal(calls, 2)
})

test("H41-02 linked tree blobs survive disk changes, corrupt and obsolete receipts expire", async (t) => {
  const { current } = await import("../src/evidence.js")
  const { provider, consumer, check } = await pair(t)
  const run = (cwd, ...args) => {
    const result = gitSync(args, { cwd })
    assert.equal(result.code, 0, result.stderr)
    return result.stdout.trim()
  }
  for (const side of [provider, consumer]) {
    run(side.root, "init", "-q")
    run(side.root, "add", ".")
    side.tree = run(side.root, "write-tree")
  }
  const receipt = check()
  assert.equal(receipt.state, "pass")
  for (const corruption of [{ v: 0 }, { state: "stale" }, { targetDigests: {} }, { toolVersion: "old" }])
    assert.equal(current({ ...receipt, ...corruption }, check()), false)
  put(provider.root, "leaf.json", schema([]))
  assert.equal(current(receipt, check()), true)
  run(provider.root, "add", ".")
  provider.tree = run(provider.root, "write-tree")
  assert.equal(check().state, "fail")
  assert.equal(current(receipt, check()), false)
})

test("H41-08 live writer lease, release refusal, protected tool guard and unsupported launch", async (t) => {
  const { beginWriter, endWriter, confinedExecution } = await import("../src/execution-proof.js")
  const { apply } = await import("../plugins/keyguard/index.js")
  const { gRelease } = await import("../src/release.js")
  const home = isolatedHome(t),
    root = fixture(t)
  const key = {}
  beginWriter(key, root)
  try {
    await assert.rejects(gRelease(root, { run: assert.fail }), /immutable/)
    assert.equal(gitSync(["status"], { cwd: root }).code, 128)
    assert.equal((await git(["status"], { cwd: root })).code, 128)
  } finally {
    endWriter(key)
  }
  put(root, "secret", "dummy")
  addNever("secret", root, home)
  const guards = []
  apply({ on() {}, tools: { guard: (g) => guards.push(g) } })
  put(root, "ok file", "permitted")
  const agent = { session: { header: { cwd: root } } }
  const read = (file_path) => guards.some((guard) => guard({ agent, name: "read", arguments: { file_path } }))
  assert.equal(read(join(root, "ok file")), false)
  assert.equal(read(join(root, "secret")), true)
  assert.equal(read(join(home, "egress", "never.json")), true)
  assert.equal(guards.some((guard) => guard({ agent, name: "subagent", arguments: { prompt: "review" } })), false)
  for (const name of ["bash", "pwsh", "mcp_external"]) {
    const exec = { name, agent: { session: { header: { cwd: root } } }, arguments: { command: "echo ok" } }
    assert.ok(guards.some((guard) => /file wall/.test(guard(exec))))
  }
  for (const argv of [["bash"], ["landlock", "--", "sh"], ["C:\\Program Files\\pwsh.exe"], ["/tmp/bwrap", "--", "sh"]])
    assert.throws(() => confinedExecution({ argv }, { root, home, operationClass: "shell" }), /file wall/)
})

test("H41-02 linked readiness and landing require an explicit rerun after an indirect break", async (t) => {
  const { linkRepos, startChange, checkChange, changeState, mayLand } = await import("../src/linked.js")
  const { confirmCheck } = await import("../src/verify.js")
  const home = isolatedHome(t)
  const { provider, consumer } = await pair(t)
  for (const { root } of [provider, consumer]) {
    for (const args of [
      ["init", "-q", "-b", "main"],
      ["add", "."],
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture", "--no-gpg-sign"],
    ]) {
      const r = gitSync(args, { cwd: root })
      assert.equal(r.code, 0, r.stderr)
    }
    confirmCheck(root, "node --test")
  }
  const closures = [{ operation: "get", pointer: "/op", direction: "response", providerFiles: provider.mapped, consumerFiles: consumer.mapped }]
  await linkRepos(provider.root, consumer.root, { shares: "api.json=api.json", closures }, home)
  const { id, parts } = await startChange(provider.root, "schema", {}, home)
  const { name, dir } = parts[0]
  const run = async () => ({ exitCode: 0, timedOut: false, output: "" })
  const land = () => mayLand(id, name, { fetch: false }, home)
  put(dir, "change.txt", "one")
  assert.equal((await checkChange(id, { run }, home)).ready, true)
  assert.equal((await land()).state.ready, true)
  put(dir, "leaf.json", schema([]))
  await assert.rejects(land(), /contract/i)
  put(dir, "leaf.json", schema())
  assert.equal((await changeState(id, {}, home)).ready, false)
  assert.equal((await checkChange(id, { run }, home)).ready, true)
  put(dir, "leaf.json", schema([]))
  const failed = await checkChange(id, { run }, home)
  assert.equal(failed.ready, false)
  assert.equal(failed.obligations[0].state, "fail")
})

test("Audit H41-02 unsupported sibling cannot mask a missing required response field", async (t) => {
  const { provider, check } = await pair(t)
  put(provider.root, "leaf.json", schema([], { opaque: { allOf: [] } }))
  assert.equal(check().state, "fail")
  put(provider.root, "leaf.json", schema(["id"], { opaque: { allOf: [] } }))
  assert.equal(check().state, "unknown")
})

test("Audit H41-01/08 designated runtime survives environment override and refuses an overlapping writer", async (t) => {
  isolatedHome(t)
  const { confirmCheck, checkRunner } = await import("../src/verify.js")
  const { beginWriter, endWriter } = await import("../src/execution-proof.js")
  const cwd = fixture(t)
  put(cwd, ".nvmrc", process.version)
  confirmCheck(cwd, "node --test", undefined, { runtime: { runner: "node", executable: process.execPath } })
  const saved = process.env.KRIYA_VERIFY_CHECK
  const writer = {}
  try {
    process.env.KRIYA_VERIFY_CHECK = "echo legacy"
    const runner = checkRunner(cwd, () => assert.fail("dispatched"))
    assert.equal(runner.check.command, "node --test")
    beginWriter(writer, cwd)
    assert.equal((await runner.runCheck()).exitCode, 1)
  } finally {
    endWriter(writer)
    if (saved === undefined) delete process.env.KRIYA_VERIFY_CHECK
    else process.env.KRIYA_VERIFY_CHECK = saved
  }
})
