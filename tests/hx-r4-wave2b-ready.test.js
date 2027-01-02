import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, beforeEach, test } from "node:test"

import { agentsEngine } from "../plugins/agents/index.js"
import { commandRunner } from "../plugins/loop/index.js"
import { addAutomation, runAutomation } from "../src/automations.js"
import { runBestOfN } from "../src/best-of-n.js"
import { projectSecrets } from "../src/project-secrets.js"
import { checkEnv, confirmRecipe, forgetLease, listLeases, openLease, parseRecipe, passedSecrets, readRecipe, ReadyError, sweepLeases, useShell } from "../src/ready.js"
import { safeRealpath } from "../src/skill-switches.js"
import { claimRunDir, runSwarm, sweepRunDirs, swarmReport } from "../src/swarm.js"
import { startDb } from "./fixtures/ready-db.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-16, ready worktrees (src/ready.js): real git worktrees, a real app that needs a port and a database, and
// a stand-in for DSH's shell (the real one is in hx-r4-wave2b-ready-run.test.js).

const PASSWORD = "Zx9-ready-7Qp2mL"
const tmp = (name) => safeRealpath(mkdtempSync(join(tmpdir(), `kriya-${name}-`)))
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, encoding: "utf8" })

// The one database server every copy shares, as a person's Postgres would be
const databases = new Map()
let db
before(async () => (db = await startDb({ databases, password: PASSWORD })))
after(() => db.close())

/** DSH's shell as far as recipes use it: secret-named variables of this process dropped, the request's own passed */
const shellHost = (log = []) => ({
  effect: (start) => void start(),
  shell: {
    // What runs a command on Windows below, so that a chain is rewritten for it as in a session
    pwshPath: "powershell.exe",
    resolve: (request) => request,
    execute: async (spec) => ({
      result: () =>
        new Promise((done) => {
          log.push(spec)
          const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/KEY|PASSWORD|SECRET|TOKEN/i.test(k)))
          const child = spawn(spec.command, { shell: process.platform === "win32" ? "powershell.exe" : "/bin/sh", cwd: spec.workdir, env: { ...env, ...spec.env } })
          const out = { stdout: "", stderr: "" }
          for (const s of ["stdout", "stderr"]) child[s].on("data", (d) => (out[s] += d))
          child.on("close", (exitCode) => done({ exitCode, timedOut: false, aborted: false, stdout: { text: out.stdout }, stderr: { text: out.stderr } }))
        }),
    }),
  },
})
const ran = []
useShell(shellHost(ran), { home: tmp("none"), env: { KRIYA_SWARM_CHILD: "1" } })
beforeEach(() => (databases.clear(), (ran.length = 0), (db.meetAt = 3), (db.met = 0)))

const RECIPE = () => ({
  prepare: "node db.mjs create {db}",
  cleanup: "node db.mjs drop {db}",
  env: ["DB_PASSWORD"],
  set: { PORT: "{port}", DB_NAME: "{db}", DB_PORT: String(db.port) },
})
/** The fixture app in a repository, its password in an ignored .env; `recipe` confirmed unless it says otherwise */
function app({ recipe = RECIPE(), confirm = true, home = freshHome(), files = {} } = {}) {
  const root = tmp("app")
  cpSync(join(ROOT, "tests", "fixtures", "ready"), root, { recursive: true })
  const all = { "defaults.json": JSON.stringify({ port: 19_787, db: "shared" }), ".gitignore": ".env\nnode_modules\n", "a.txt": "a\n", ...files }
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  writeFileSync(join(root, ".env"), `DB_PASSWORD=${PASSWORD}\n`)
  if (recipe) {
    mkdirSync(join(root, ".kriya"), { recursive: true })
    writeFileSync(join(root, ".kriya", "worktree.json"), JSON.stringify(recipe, null, 2))
  }
  git(root, "init", "-q")
  git(root, "config", "core.autocrlf", "false")
  git(root, "add", "-A")
  git(root, "commit", "-qm", "start")
  if (recipe && confirm) confirmRecipe(root, readRecipe(root, home).id, home)
  return { root, home }
}
/** The agent's stand-in: writes its file, then runs the app's check with the environment it was given */
const agent = (seen = []) => async ({ cwd, prompt, def, env }) => {
  seen.push({ cwd, prompt: prompt ?? def.prompt, env })
  const file = /write (\S+)/.exec(prompt ?? def.prompt)?.[1] ?? "made.txt"
  writeFileSync(join(cwd, file), "new\n")
  return new Promise((done) => {
    const child = spawn(process.execPath, ["check.mjs"], { cwd, env: { ...process.env, DB_PASSWORD: PASSWORD, DB_PORT: String(db.port), ...env } })
    let output = ""
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (output += d))
    child.on("close", (code) => done({ code, output }))
  })
}
const parts = (n = 3) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, title: `Part ${i}`, task: `write p${i}.txt`, paths: [`p${i}.txt`] }))
const worktrees = (root) => git(root, "worktree", "list").trim().split("\n").length
/** Nothing of any copy is left: worktrees, run folders, leases, databases */
function clean({ root, home }) {
  assert.equal(worktrees(root), 1)
  assert.deepEqual(listLeases(home), [])
  assert.deepEqual([...databases.keys()], [])
  for (const dir of ["swarm", "bon", "agents-runs", join("automations", "work")]) if (existsSync(join(worktreeHome(home), dir))) assert.deepEqual(readdirSync(join(worktreeHome(home), dir), { recursive: true, withFileTypes: true }).filter((e) => e.name === ".owner").map((e) => e.name), [], dir)
}

for (const swarm2 of ["off", "on"])
  test(`H4-16a: three copies at once, each with its own port and database, all pass and leave nothing (swarm2 ${swarm2})`, { timeout: 120_000 }, async () => {
    const at = app()
    const seen = []
    const result = await runSwarm({ ...at, env: { KRIYA_SWARM2: swarm2 }, parts: parts(), run: agent(seen) })
    assert.deepEqual(result.parts.map((p) => p.status), ["applied", "applied", "applied"], JSON.stringify(result.parts))
    assert.equal(new Set(seen.map((s) => s.env.PORT)).size, 3)
    assert.equal(new Set(seen.map((s) => s.env.DB_NAME)).size, 3)
    for (const s of seen) {
      assert.ok(s.prompt.includes(s.env.DB_NAME) && s.prompt.includes("DB_PASSWORD"), "the names, the port and the database are told")
      assert.ok(!s.prompt.includes(PASSWORD), "the value isn't")
    }
    clean(at)
  })

test("H4-16b: the control: without the recipe, or with one that isn't confirmed, the same three collide", { timeout: 120_000 }, async () => {
  for (const options of [{ recipe: null }, { confirm: false }]) {
    databases.set("shared", [])
    const at = app(options)
    const result = await runSwarm({ ...at, env: {}, parts: parts(), run: agent() })
    assert.ok(result.parts.filter((p) => p.status === "failed").length >= 2, JSON.stringify(result.parts))
    assert.equal(ran.length, 0)
    assert.equal(Boolean(result.note), options.confirm === false)
    if (result.note) assert.match(swarmReport(result), /isn't confirmed/)
  }
})

test("H4-16c: best-of-n, automations and worktree agents set their copies up and clean them the same way", { timeout: 120_000 }, async () => {
  const bon = app()
  const seen = []
  const kept = await runBestOfN({ ...bon, session: "s", step: 1, prompt: "write p.txt", n: 3, parallel: true, env: {}, run: agent(seen) })
  assert.equal(kept.applied, true, JSON.stringify(kept))
  assert.equal(new Set(seen.map((s) => s.env.PORT)).size, 3)
  clean(bon)

  db.meetAt = 1
  const auto = app()
  const def = (mode) => addAutomation({ project: auto.root, schedule: "daily 09:00", mode, prompt: "write p.txt", name: mode }, auto.home)
  const entry = await runAutomation(def("ask"), { home: auto.home, env: {}, run: agent() })
  assert.equal(entry.verdict, "finished", entry.report)
  assert.deepEqual(entry.files, ["p.txt"])
  assert.equal(ran.length, 8)
  const read = await runAutomation(def("read"), { home: auto.home, env: {}, run: async () => ({ code: 0, output: "" }) })
  assert.match(read.note, /Read only run needs no setup/)
  assert.equal(ran.length, 8, "nothing was set up for it")
  clean(auto)

  const one = app({ files: { "docs/a.md": "old\n" } })
  const child = agent()
  const engine = agentsEngine({ on() {}, get: () => null, tools: { schemas: () => ["read", "edit", "write"].map((name) => ({ name })) } }, { home: one.home, env: {}, runProcess: (o) => child({ ...o, prompt: "write docs/a.md" }) })
  const result = await engine.run({ parent: { id: "p", session: { id: "s1", header: { cwd: one.root } } }, agent: "docs", task: "update docs" })
  assert.equal(result.status, "applied", result.text)
  clean(one)
})

test("H4-16d: any byte changed takes the confirmation back; the id is of what was read", () => {
  const { root, home } = app({ confirm: false })
  const file = join(root, ".kriya", "worktree.json")
  const { id, confirmed } = readRecipe(root, home)
  assert.equal(confirmed, false)
  writeFileSync(file, `${readFileSync(file, "utf8")}\n`)
  assert.throws(() => confirmRecipe(root, id, home), /isn't the one/)
  confirmRecipe(root, readRecipe(root, home).id, home)
  assert.equal(readRecipe(root, home).confirmed, true)
  writeFileSync(file, `${readFileSync(file, "utf8")} `)
  assert.equal(readRecipe(root, home).confirmed, false)
})

test("H4-16e: a recipe with a typo, a value for a secret, or a variable that changes Kriya itself is refused", () => {
  const ok = { prepare: "x", env: ["PG_PASSWORD"], set: { DATABASE_URL: "postgres://app:{PG_PASSWORD}@localhost:5432/{db}", NODE_ENV: "test", PORT: "{port1}" }, checks: ["npm test"] }
  assert.deepEqual(parseRecipe(JSON.stringify(ok)).set, ok.set)
  for (const [bad, why] of [
    [{ ...ok, cleanUp: "x" }, /unknown key "cleanUp"/],
    [{ ...ok, set: { DATABASE_URL: "postgres://app:hunter22@localhost/{db}" } }, /holds a secret/],
    [{ ...ok, set: { API_TOKEN: "abcdefghij1234567890" } }, /holds a secret/],
    [{ ...ok, set: { A: "{OTHER}" } }, /neither/],
    [{ ...ok, set: { NODE_OPTIONS: "--require x" } }, /can't change/],
    [{ ...ok, env: ["PATH"] }, /env lists/],
    [{ ...ok, env: ["A=1"] }, /env lists/],
    [{ ...ok, set: { KRIYA_HOME: "/x" } }, /can't change/],
    [{ ...ok, prepare: 5 }, /must be a command/],
    [{ cleanup: "x" }, /sets nothing up/],
    [[], /object/],
  ])
    assert.throws(() => parseRecipe(JSON.stringify(bad)), why)
})

test("H4-16f: an install can't touch the project's own node_modules, and what setup wrote is never in a patch", { timeout: 60_000 }, async () => {
  db.meetAt = 1
  const script = 'const fs = require("node:fs"); if (fs.existsSync("node_modules")) for (const f of fs.readdirSync("node_modules")) fs.rmSync("node_modules/" + f, { recursive: true }); fs.mkdirSync("node_modules/own", { recursive: true }); fs.writeFileSync("generated.txt", "g"); fs.appendFileSync("a.txt", "setup\\n")'
  for (const ignored of [".env\nnode_modules\n", ".env\n"]) {
    const at = app({ recipe: { ...RECIPE(), install: "node install.cjs" }, files: { "install.cjs": script, ".gitignore": ignored } })
    mkdirSync(join(at.root, "node_modules", "kept"), { recursive: true })
    let own
    const child = agent()
    const result = await runSwarm({ ...at, env: {}, parts: parts(2), run: (o) => ((own = existsSync(join(o.cwd, "node_modules", "own"))), child(o)) })
    assert.equal(own, true)
    assert.deepEqual(result.parts.map((p) => [p.status, p.changed]), [["applied", ["p0.txt"]], ["applied", ["p1.txt"]]], JSON.stringify(result.parts))
    assert.deepEqual(readdirSync(join(at.root, "node_modules")), ["kept"])
    assert.equal(readFileSync(join(at.root, "a.txt"), "utf8"), "a\n")
    assert.ok(!existsSync(join(at.root, "generated.txt")))
    clean(at)
  }
})

test("H4-16g: a setup that fails, or writes a secret file git would take, stops that copy before any model call, says why without the value, and still cleans up", { timeout: 60_000 }, async () => {
  const failing = app({ recipe: { ...RECIPE(), prepare: "node db.mjs create {db} && node db.mjs create {db}" } })
  let called = 0
  const run = async () => (called++, { code: 0, output: "" })
  const result = await runSwarm({ ...failing, env: {}, parts: parts(2), run })
  assert.deepEqual(result.parts.map((p) => p.status), ["failed", "failed"])
  assert.match(result.parts[0].output, /prepare failed \(exit 1\)[\s\S]*409/)
  assert.ok(!JSON.stringify(result).includes(PASSWORD))
  clean(failing)
  const leaky = app({ recipe: { ...RECIPE(), prepare: 'node db.mjs create {db} && node -e "require(\'fs\').writeFileSync(\'prod.env\', \'A=1\')"' } })
  const second = await runSwarm({ ...leaky, env: {}, parts: parts(2), run })
  assert.match(second.parts[0].output, /wrote prod\.env, which git doesn't ignore/)
  clean(leaky)
  const missing = app({ recipe: { ...RECIPE(), env: ["DB_PASSWORD", "NOT_SET_ANYWHERE"] } })
  assert.match((await runSwarm({ ...missing, env: {}, parts: parts(2), run })).parts[0].output, /NOT_SET_ANYWHERE isn't set/)
  clean(missing)
  assert.equal(called, 0)
})

test("H4-16h: a failed part is cleaned up and set up again before its retry", { timeout: 60_000 }, async () => {
  db.meetAt = 1
  const at = app()
  let tries = 0
  const child = agent()
  const run = async (o) => (/write p0/.test(o.prompt) && !tries++ ? { code: 1, output: "no" } : child(o))
  const result = await runSwarm({ ...at, env: { KRIYA_SWARM2: "on" }, parts: parts(2), run })
  assert.deepEqual(result.parts.map((p) => [p.status, Boolean(p.retried)]), [["applied", true], ["applied", false]], JSON.stringify(result.parts))
  assert.equal(ran.filter((r) => / create /.test(r.command)).length, 3)
  clean(at)
})

test("H4-16i: after a crash the copy waits for its cleanup, which the next Kriya runs; one that fails is kept, said, and tried again", { timeout: 60_000 }, async () => {
  const at = app()
  const { recipe } = readRecipe(at.root, at.home)
  const dir = join(at.home, "swarm", "x", "run")
  mkdirSync(dir, { recursive: true })
  claimRunDir(dir)
  const tree = join(dir, "1")
  git(at.root, "worktree", "add", "-q", "--detach", tree)
  const { lease } = await openLease({ ...at, tree, dir, recipe, env: {} })
  databases.set(lease.own.db, [])
  const dead = spawnSync(process.execPath, ["-e", ""]).pid
  writeFileSync(join(dir, ".owner"), JSON.stringify({ pid: dead }))
  const file = join(at.home, "trust", "worktrees", `${lease.own.port}.json`)
  assert.ok(!readFileSync(file, "utf8").includes(PASSWORD), "no value on disk")
  // The start-up sweep has no shell: it leaves the folder
  await sweepRunDirs(at.home)
  assert.ok(existsSync(tree))
  assert.throws(() => forgetLease(lease.own.port, at.home), /in use now/)
  writeFileSync(file, JSON.stringify({ ...lease, pid: dead }))
  databases.delete(lease.own.db)
  const [left] = await sweepLeases(at.home, {})
  assert.match(left.note, /cleanup failed[\s\S]*404/)
  assert.ok(!left.note.includes(PASSWORD))
  assert.ok(!existsSync(tree), "the folder doesn't wait for ever")
  databases.set(lease.own.db, [])
  // Its own script went with the copy: this one runs from an empty folder
  writeFileSync(file, JSON.stringify({ ...left, recipe: { ...recipe, cleanup: `node ${JSON.stringify(join(at.root, "db.mjs"))} drop {db}` } }))
  assert.deepEqual(await sweepLeases(at.home, {}), [])
  clean(at)
})

test("H4-16j: ports something listens on are passed over, and one left listening after the cleanup is said", { timeout: 60_000 }, async () => {
  const at = app({ recipe: { set: { PORT: "{port}" } } })
  const { recipe } = readRecipe(at.root, at.home)
  const first = await openLease({ ...at, tree: "/t1", dir: null, recipe, from: 1199 })
  forgetLater(at.home, first.lease)
  const busy = createServer()
  await new Promise((go) => busy.listen(first.lease.own.port + 4, "127.0.0.1", go))
  const second = await openLease({ ...at, tree: "/t2", dir: null, recipe, from: (first.lease.own.port - 20_000) / 10 })
  assert.notEqual(second.lease.own.port, first.lease.own.port)
  assert.ok(second.lease.own.port >= 20_000 && second.lease.own.port < 32_000)
  await new Promise((go) => busy.close(go))
  forgetLater(at.home, second.lease)
  // A server the copy's agent started and left
  let orphan
  const result = await runSwarm({ ...at, env: {}, parts: parts(2), run: async ({ cwd, env, prompt }) => {
    writeFileSync(join(cwd, /write (\S+)/.exec(prompt)[1]), "x")
    if (!orphan) await new Promise((go) => (orphan = createServer()).listen(Number(env.PORT), "127.0.0.1", go))
    return { code: 0, output: "" }
  } })
  assert.deepEqual(result.parts.map((p) => p.status), ["applied", "applied"])
  assert.match(listLeases(at.home)[0].note, /may still be running: port \d+ is in use/)
  await new Promise((go) => orphan.close(go))
  assert.deepEqual(await sweepLeases(at.home, {}), [])
})
/** Gives a lease back as a dead process's would be */
function forgetLater(home, lease) {
  writeFileSync(join(home, "trust", "worktrees", `${lease.own.port}.json`), JSON.stringify({ ...lease, pid: null }))
  forgetLease(lease.own.port, home)
}

test("H4-16k: the setup is left out when the project's check doesn't need it", async () => {
  const files = { "package.json": JSON.stringify({ scripts: { test: "node check.mjs", lint: "node -e 0" } }) }
  for (const [checks, times] of [[["npm run e2e"], 0], [["npm test"], 4]]) {
    ran.length = 0
    db.meetAt = 1
    const at = app({ recipe: { ...RECIPE(), checks }, files })
    databases.set("shared", [])
    const result = await runSwarm({ ...at, env: {}, parts: parts(2), run: async ({ cwd, prompt }) => (writeFileSync(join(cwd, /write (\S+)/.exec(prompt)[1]), "x"), { code: 0, output: "" }) })
    assert.equal(ran.length, times)
    if (!times) assert.match(result.note, /doesn't need it/)
  }
})

test("H4-16l: in the copy, the check gets the secret by name and the model never sees it", async () => {
  const env = { DB_PASSWORD: PASSWORD, DATABASE_URL: `postgres://app:${PASSWORD}@localhost/kriya_x`, PORT: "20010", PATH: "/x", KRIYA_WORKTREE_ENV: "PORT,DB_PASSWORD,DATABASE_URL,PATH", KRIYA_WORKTREE_SECRETS: "DB_PASSWORD,DATABASE_URL" }
  assert.deepEqual(Object.keys(checkEnv(env)), ["PORT", "DB_PASSWORD", "DATABASE_URL"])
  assert.equal(checkEnv({}), undefined)
  const project = projectSecrets({ passed: passedSecrets(env) })
  assert.ok(!project.hide(`connecting to ${env.DATABASE_URL} with ${PASSWORD}`).includes(PASSWORD))
  assert.match(project.hide("listening on 20010"), /20010/)
  assert.equal(project.size > 0, true)
  // Without a recipe the check's request is the one of before
  const asked = []
  const ctx = { shell: { resolve: (r) => (asked.push(r), r), execute: async () => ({ result: async () => ({ exitCode: 0, stdout: { text: "" }, stderr: { text: "" } }) }) }, shellEnv: { collect: () => ({}) } }
  const exec = { agent: { session: {} }, signal: new AbortController().signal }
  await commandRunner(ctx)("npm test", exec, "/x")
  assert.ok(!("env" in asked[0]))
  Object.assign(process.env, { KRIYA_WORKTREE_ENV: "DB_PASSWORD", DB_PASSWORD: PASSWORD })
  try {
    await commandRunner(ctx)("npm test", exec, "/x")
    assert.deepEqual(asked[1].env, { DB_PASSWORD: PASSWORD })
  } finally {
    delete process.env.KRIYA_WORKTREE_ENV
    delete process.env.DB_PASSWORD
  }
})

test("H4-16m: kriya worktree shows the recipe and confirms only by its id, never from a session's shell", () => {
  const { root, home } = app({ confirm: false })
  const cli = (args, shell = "") => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "worktree", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, KRIYA_HOME: home, KRIYA_AGENT_SHELL: shell } })
  const { id } = readRecipe(root, home)
  assert.match(cli([], "1").stdout, new RegExp(`node db.mjs create[\\s\\S]*Not confirmed[\\s\\S]*confirm ${id}`))
  const refused = cli(["confirm", id], "1")
  assert.equal(refused.status, 1)
  assert.match(refused.stdout, /yours alone/)
  assert.equal(readRecipe(root, home).confirmed, false)
  assert.equal(cli(["confirm", "000000000000"]).status, 1)
  assert.equal(cli(["confirm", id]).status, 0)
  assert.match(cli([]).stdout, /Confirmed: each copy/)
  assert.equal(cli(["forget", "1"]).status, 1)
  assert.throws(() => forgetLease(1, home), ReadyError)
})

test("H4-16-fixture: the meeting waits for a slow third as long as somebody is at work, and gives up only when all is quiet (HXR-257)", { timeout: 60_000 }, async (t) => {
  const meet = (d) => fetch(`http://127.0.0.1:${d.port}/meet`, { method: "POST", headers: { authorization: "pw" } })
  const slow = await startDb({ databases: new Map(), password: "pw", patienceMs: 2000 })
  t.after(() => slow.close())
  const two = [meet(slow), meet(slow)]
  // Longer in all than the patience, never quiet for that long
  for (let i = 0; i < 13; i++) (await new Promise((done) => setTimeout(done, 200)), slow.alive())
  assert.equal(slow.met, 0, "nobody was sent on alone")
  await Promise.all([...two, meet(slow)])
  assert.equal(slow.met, 3)
  const quiet = await startDb({ databases: new Map(), password: "pw", patienceMs: 50 })
  t.after(() => quiet.close())
  await Promise.all([meet(quiet), meet(quiet)])
  assert.equal(quiet.met, 2, "the third never came, and that is what it says")
})
