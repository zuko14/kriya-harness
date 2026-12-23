import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"

import { withBestOfN } from "../plugins/loop/index.js"
import { bestOfNReport, HAND_OFF_AT, runBestOfN } from "../src/best-of-n.js"
import { checkpoint, listCheckpoints, restoreTree, shadowDir, snapshot, trackedRoot, treeFileDiff } from "../src/checkpoints.js"
import { safeRealpath } from "../src/skill-switches.js"
import { followChild, runSwarm } from "../src/swarm.js"
import { freshHome } from "./helpers.js"

// Session 1A: the audit of the modules that drive git (checkpoints, swarm, best-of-n). Real git, no
// model, nothing leaves this machine. Every test here failed on the code before the audit.

const POSIX = process.platform !== "win32"
const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const put = (dir, files) => {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), body)
  }
}
/** A repository with these files committed, in a fresh Kriya home */
function repo(files) {
  freshHome()
  return another(files)
}
function another(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-1a-")))
  git(dir, "init", "-q", "-b", "main")
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v)
  put(dir, files)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}
/** Runs `fn` with these environment variables, then puts the old ones back */
async function withEnv(vars, fn) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    return await fn()
  } finally {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}
/** Kept under the name git gives the folder: C:/work on Windows, not C:\\work */
const indexOf = (dir) => join(process.env.KRIYA_HOME, "checkpoint-index", `${createHash("sha256").update(git(dir, "rev-parse", "--show-toplevel")).digest("hex").slice(0, 16)}.index`)

test("checkpoints: many at once all succeed, and so do restores", async () => {
  const dir = repo({ "a.txt": "0\n" })
  const first = await checkpoint(dir, "s", "start")
  const saved = await Promise.all(Array.from({ length: 8 }, (_, i) => (writeFileSync(join(dir, `f${i}.txt`), `${i}\n`), checkpoint(dir, `s${i}`, `n${i}`))))
  assert.equal(saved.filter((c) => c?.created).length, 8)
  const full = await snapshot(dir)
  const back = await Promise.all([restoreTree(dir, first.tree, "one"), restoreTree(dir, full, "two"), restoreTree(dir, first.tree, "three")])
  // Whichever came last, the files are one of the two states whole, and each state replaced was kept
  assert.ok([first.tree, full].includes(await snapshot(dir)))
  const undone = (await listCheckpoints(dir)).filter((c) => c.kind === "undone")
  assert.equal(undone.length, back.filter((r) => r.changed).length)
  assert.ok(undone.length >= 1)
})

test("checkpoints: a lock left by a killed git doesn't stop them, and one that may be alive isn't removed", async () => {
  const dir = repo({ "a.txt": "0\n" })
  await checkpoint(dir, "s", "start")
  const lock = `${indexOf(dir)}.lock`
  writeFileSync(lock, "")
  writeFileSync(join(dir, "a.txt"), "1\n")
  assert.equal((await checkpoint(dir, "s", "fresh lock")).created, true)
  assert.ok(existsSync(lock), "another process may hold it")
  const old = new Date(Date.now() - 3_600_000)
  utimesSync(lock, old, old)
  writeFileSync(join(dir, "a.txt"), "2\n")
  assert.equal((await checkpoint(dir, "s", "old lock")).created, true)
  assert.equal(existsSync(lock), false)
  assert.deepEqual(readdirSync(dirname(lock)), [indexOf(dir).slice(dirname(lock).length + 1)], "nothing temporary stays behind")
})

// Git compares times in whole seconds, and looks inside a file only when its time isn't older than the index's
test("checkpoints: an edit of the same size, in the same second as the last one, isn't missed while another process holds the index", async () => {
  const dir = repo({ "a.txt": "0\n" })
  await new Promise((r) => setTimeout(r, 1050 - (Date.now() % 1000)))
  writeFileSync(join(dir, "a.txt"), "1\n")
  await checkpoint(dir, "s", "start")
  writeFileSync(`${indexOf(dir)}.lock`, "")
  writeFileSync(join(dir, "a.txt"), "2\n")
  await new Promise((r) => setTimeout(r, 1050 - (Date.now() % 1000)))
  const next = await checkpoint(dir, "s", "next")
  assert.equal(next.created, true)
  assert.equal(git(dir, "show", `${next.tree}:a.txt`), "2")
})

test("checkpoints: Kriya's own damaged index is rebuilt", async () => {
  const dir = repo({ "a.txt": "0\n" })
  await checkpoint(dir, "s", "start")
  writeFileSync(indexOf(dir), "not an index")
  writeFileSync(join(dir, "a.txt"), "1\n")
  assert.equal((await checkpoint(dir, "s", "next")).created, true)
})

test("checkpoints: a nested repository with no commit yet doesn't stop them; a file that can't be read still does", async () => {
  const dir = repo({ "a.txt": "0\n" })
  put(dir, { "new app/index.js": "1\n", "b.txt": "b\n" })
  git(join(dir, "new app"), "init", "-q")
  const saved = await checkpoint(dir, "s", "with a nested repository")
  assert.match(git(dir, "ls-tree", "-r", "--name-only", saved.tree), /^a\.txt\nb\.txt$/)
  if (!POSIX || process.getuid() === 0) return
  put(dir, { "locked.txt": "x\n" })
  chmodSync(join(dir, "locked.txt"), 0)
  await assert.rejects(checkpoint(dir, "s", "unreadable"), /locked\.txt/)
  chmodSync(join(dir, "locked.txt"), 0o600)
})

test("checkpoints: a half-made private store is finished instead of failing for good", async () => {
  freshHome()
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-1a-plain-")))
  put(dir, { "a.txt": "0\n" })
  mkdirSync(dirname(shadowDir(dir)), { recursive: true })
  git(dir, "init", "-q", "--bare", shadowDir(dir)) // killed right after this
  assert.equal((await checkpoint(dir, "s", "start")).created, true)

  freshHome()
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => trackedRoot(dir).then((r) => r?.shadow))), [true, true, true])
})

test("checkpoints: however a folder is spelled, it has one private history", async () => {
  freshHome()
  const dir = mkdtempSync(join(tmpdir(), "kriya-1a-spelled-"))
  const real = safeRealpath(dir)
  // On Windows the temp folder can be a short name (RUNNER~1), and letter case doesn't matter
  for (const spelled of [dir, real, ...(POSIX ? [] : [real.toUpperCase()])]) assert.equal((await trackedRoot(spelled)).root, real, spelled)
  assert.equal(await trackedRoot(join(dir, "gone")), undefined)
})

test("checkpoints: undoing a rename that only changed the case keeps the file", async () => {
  const dir = repo({ "Foo.js": "1\n" })
  const { tree } = await checkpoint(dir, "s", "start")
  renameSync(join(dir, "Foo.js"), join(dir, "foo.js"))
  unlinkSync(indexOf(dir)) // the next snapshot sees the new name only
  await restoreTree(dir, tree, "undo")
  assert.equal(readFileSync(join(dir, "Foo.js"), "utf8"), "1\n")
})

test("checkpoints: a file's diff ignores the person's diff settings and reads [id] as a name, not a pattern", async () => {
  const dir = repo({ "app/[id]/page.js": "1\n", "app/i/page.js": "1\n" })
  const from = (await checkpoint(dir, "s", "a")).tree
  put(dir, { "app/[id]/page.js": "2\n", "app/i/page.js": "2\n" })
  const to = (await checkpoint(dir, "s", "b")).tree
  git(dir, "config", "diff.external", "echo EXTERNAL")
  git(dir, "config", "diff.noprefix", "true")
  const diff = await treeFileDiff(dir, from, to, "app/[id]/page.js")
  assert.equal(diff.match(/^diff --git /gm)?.length, 1)
  assert.match(diff, /^diff --git a\/app\/\[id\]\/page\.js b\//)
})

test("checkpoints: started from a git hook, they save this folder and not the repository the hook names", async () => {
  const dir = repo({ "a.txt": "0\n" })
  const other = another({ "z.txt": "z\n" })
  writeFileSync(join(dir, "a.txt"), "1\n")
  const saved = await withEnv({ GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other, GIT_INDEX_FILE: join(other, ".git", "index") }, () => checkpoint(dir, "s", "in a hook"))
  assert.equal(git(dir, "show", `${saved.tree}:a.txt`), "1")
  assert.equal(git(other, "status", "--porcelain"), "")
})

test("checkpoints: a file an undo can't remove is reported, not passed over", { skip: !POSIX || process.getuid?.() === 0 }, async () => {
  const dir = repo({ "a.txt": "0\n" })
  const { tree } = await checkpoint(dir, "s", "start")
  put(dir, { "a.txt": "1\n", "stuck/new.txt": "x\n" })
  chmodSync(join(dir, "stuck"), 0o500)
  try {
    await assert.rejects(restoreTree(dir, tree, "undo"), /stuck\/new\.txt couldn't be removed; every other file was put back/)
  } finally {
    chmodSync(join(dir, "stuck"), 0o700)
  }
  assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "0\n")
})

test("checkpoints: git ending before it read its input is an error, not a crash", { skip: !POSIX }, async () => {
  const dir = repo({ "a.txt": "0\n" })
  const { tree } = await checkpoint(dir, "s", "empty")
  put(dir, Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`${"n".repeat(120)}${i}.txt`, "x"])))
  const full = (await checkpoint(dir, "s", "many")).tree
  await restoreTree(dir, tree, "back")
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  const bin = mkdtempSync(join(tmpdir(), "kriya-1a-bin-"))
  writeFileSync(join(bin, "git"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = checkout-index ] && { exec 0<&-; echo "fatal: disk full" >&2; exit 128; }; done\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, "git"), 0o755)
  await withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}` }, () => assert.rejects(restoreTree(dir, full, "again"), /disk full/))
})

/** A swarm of two parts, each writing the files it is given in its own copy */
const swarm = (root, parts, vars = {}) => runSwarm({ root, home: mkdtempSync(join(tmpdir(), "kriya-1a-home-")), env: { ...vars }, parts: parts.map(({ writes, ...p }) => ({ title: p.paths[0], task: "t", ...p })), run: async ({ cwd, prompt }) => {
  const part = parts.find((p) => prompt.includes(`paths: ${p.paths.join(", ")}.`))
  put(cwd, part.writes)
  return { code: 0, output: "ok" }
} })
const V2 = { KRIYA_SWARM2: "on" }
const two = [{ paths: ["a.txt"], writes: { "a.txt": "A\n" } }, { paths: ["b.txt"], writes: { "b.txt": "B\n" } }]
const states = (r) => r.parts.map((p) => p.status)

for (const [name, vars] of [["v1", {}], ["v2", V2]]) {
  test(`swarm ${name}: the person's git settings don't turn good parts into conflicts`, async () => {
    const root = repo({ "a.txt": "a  \n1\n2\n3\n", "b.txt": "b\n1\n2\n3\n" })
    for (const [k, v] of [["diff.noprefix", "true"], ["color.diff", "always"], ["color.ui", "always"], ["diff.external", "echo"], ["diff.context", "0"], ["apply.whitespace", "error"]]) git(root, "config", k, v)
    const r = await swarm(root, [{ paths: ["a.txt"], writes: { "a.txt": "A  \n1\n2\n3  \n" } }, { paths: ["b.txt"], writes: { "b.txt": "B\n1\n2\n3\n" } }], vars)
    assert.deepEqual(states(r), ["applied", "applied"], r.parts.map((p) => p.output).join("\n"))
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "A  \n1\n2\n3  \n")
  })

  test(`swarm ${name}: a committed node_modules stays as it is`, async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n", "node_modules/x/index.js": "1\n" })
    const r = await swarm(root, two, vars)
    assert.deepEqual(states(r), ["applied", "applied"], r.parts.map((p) => p.output).join("\n"))
    assert.deepEqual(r.parts.map((p) => p.changed), [["a.txt"], ["b.txt"]])
    assert.equal(readFileSync(join(root, "node_modules/x/index.js"), "utf8"), "1\n")
  })

  test(`swarm ${name}: started from a git hook, the hook's index is left alone`, async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" })
    writeFileSync(join(root, "c.txt"), "staged\n")
    git(root, "add", "c.txt")
    const before = git(root, "diff", "--cached")
    const r = await withEnv({ GIT_DIR: join(root, ".git"), GIT_INDEX_FILE: join(root, ".git", "index") }, () => swarm(root, two, vars))
    assert.deepEqual(states(r), ["applied", "applied"], r.parts.map((p) => p.output).join("\n"))
    assert.equal(git(root, "diff", "--cached"), before)
  })

  test(`swarm ${name}: changes that can't be copied are an error that says so, never a silent start from HEAD`, async () => {
    const root = repo({ "a.txt": "a\n", "b.txt": "b\n" })
    git(root, "checkout", "-qb", "other")
    writeFileSync(join(root, "a.txt"), "other\n")
    git(root, "commit", "-qam", "other")
    git(root, "checkout", "-q", "main")
    writeFileSync(join(root, "a.txt"), "main\n")
    git(root, "commit", "-qam", "main")
    assert.throws(() => git(root, "merge", "other"))
    await assert.rejects(swarm(root, two, vars), /couldn't copy your current changes.*merge/is)
  })
}

test("swarm v2: part ids are names, not folders", async () => {
  const root = repo({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n", "d.txt": "d\n" })
  const parts = ["A", "a", "read-cache", "NUL"].map((id, i) => ({ id, paths: [`${"abcd"[i]}.txt`], writes: { [`${"abcd"[i]}.txt`]: "new\n" } }))
  const r = await swarm(root, parts, V2)
  assert.deepEqual(states(r), ["applied", "applied", "applied", "applied"], r.parts.map((p) => p.output).join("\n"))
})

test("swarm: a part's output keeps letters whose bytes arrive in two pieces", async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
  const done = followChild(child, { ms: 5000 })
  const bytes = Buffer.from("नमस्ते")
  child.stdout.write(bytes.subarray(0, 4))
  await new Promise((go) => setImmediate(go))
  child.stdout.end(bytes.subarray(4))
  await new Promise((go) => child.stdout.once("end", go))
  child.emit("close", 0, null)
  assert.equal((await done).output, "नमस्ते")
})

const bon = (root, run, more = {}) => runBestOfN({ root, session: "s", step: 1, prompt: "p", n: 2, home: process.env.KRIYA_HOME, run, ...more })

test("best-of-n: a candidate that throws loses alone; when none could start, the normal builder gets the step", async () => {
  for (const parallel of [false, true]) {
    const root = repo({ "a.txt": "a\n" })
    const r = await bon(root, async ({ cwd }) => {
      if (basename(cwd) === "1") throw new Error("boom")
      writeFileSync(join(cwd, "a.txt"), "good\n")
      return { code: 0, output: "" }
    }, { parallel })
    assert.equal(r.winner, 2)
    assert.equal(r.applied, true)
    assert.match(r.candidates[0].why, /couldn't run: boom/)
  }
  // None could run: the step goes to the normal builder instead of failing
  const root = repo({ "a.txt": "a\n" })
  const host = withBestOfN({ spawn: async () => "the normal builder" }, { cwd: async () => root, run: async () => Promise.reject(new Error("no disk")), home: process.env.KRIYA_HOME, env: {} })
  assert.equal(await host.spawn({ agent: { id: "s", session: { id: "s" } } }, "p", "1. a", { n: 1, attempt: HAND_OFF_AT }), "the normal builder")
})

test("1A-SAFE-14: Best of N hands each candidate the person's words, only with auto-safety on", async () => {
  const root = repo({ "a.txt": "a\n" })
  const seen = async (env) => {
    const got = []
    const host = withBestOfN({ spawn: async () => "normal" }, { cwd: async () => root, words: () => ["Add a login page"], run: async (o) => (got.push(o.env.KRIYA_PERSON_WORDS), { code: 1, output: "" }), home: process.env.KRIYA_HOME, env })
    await host.spawn({ agent: { id: "s", session: { id: "s" } } }, "p", "1. a", { n: 1, attempt: HAND_OFF_AT })
    return [...new Set(got)]
  }
  assert.deepEqual(await seen({ KRIYA_AUTO_SAFETY: "on" }), [JSON.stringify(["Add a login page"])])
  assert.deepEqual(await seen({}), [undefined])
})

test("best-of-n: after Stop no further candidate starts and nothing is applied", async () => {
  const root = repo({ "a.txt": "a\n" })
  const stop = new AbortController()
  let started = 0
  const r = await bon(root, async ({ cwd }) => {
    started++
    writeFileSync(join(cwd, "a.txt"), "late\n")
    stop.abort()
    return { code: 0, output: "" }
  }, { signal: stop.signal })
  assert.equal(started, 1)
  assert.ok(!r.applied && r.stopped)
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "a\n")
  assert.match(bestOfNReport(r), /stopped; nothing was changed/)
})

test("best-of-n: a pass recorded by an earlier run of the same step never vouches for a later candidate", async () => {
  const root = repo({ "a.txt": "a\n" })
  const write = async ({ cwd }) => (writeFileSync(join(cwd, "a.txt"), "x\n"), { code: 0, output: "" })
  const checked = async (input) => {
    const folder = join(process.env.KRIYA_HOME, "progress", createHash("sha256").update(safeRealpath(input.cwd)).digest("hex").slice(0, 16))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "child.json"), JSON.stringify({ runs: [{ status: "pass", gates: [] }] }))
    return write(input)
  }
  assert.equal((await bon(root, checked, { requireVerify: true })).applied, true)
  git(root, "checkout", "-q", "a.txt")
  const again = await bon(root, write, { requireVerify: true })
  assert.ok(!again.applied)
  assert.match(again.candidates[0].why, /unverified/)
})
