import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, test } from "node:test"

import { browserTarget } from "../src/browser.js"
import { confirmRecipe, listLeases, readRecipe, useShell } from "../src/ready.js"
import { beforeAndAfter, comparison, scenarioOf } from "../src/scenario.js"
import { safeRealpath } from "../src/skill-switches.js"
import { personRun } from "../src/starter.js"
import { freshHome } from "./helpers.js"

// Harness 4.x F4-10: with a confirmed worktree recipe, the version before has its own packages and data too. The change
// here renames a column and upgrades a package, which a replay on today's install and database gets wrong.

const noBrowser = browserTarget() ? false : "no Chrome or Chromium on this computer"
const tmp = (name) => safeRealpath(mkdtempSync(join(tmpdir(), `kriya-${name}-`)))

// DSH's shell as far as the copies use it (the real one is in hx-r4-wave2b-ready-run.test.js)
const shellHost = {
  effect: (start) => void start(),
  shell: {
    pwshPath: "powershell.exe",
    resolve: (request) => request,
    execute: async (spec) => ({
      result: () =>
        new Promise((done) => {
          const child = spawn(spec.command, { shell: process.platform === "win32" ? "powershell.exe" : "/bin/sh", cwd: spec.workdir, env: { ...process.env, ...spec.env } })
          const out = { stdout: "", stderr: "" }
          for (const s of ["stdout", "stderr"]) child[s].on("data", (d) => (out[s] += d))
          child.on("close", (exitCode) => done({ exitCode, timedOut: false, aborted: false, stdout: { text: out.stdout }, stderr: { text: out.stderr } }))
        }),
    }),
  },
}

const INSTALL = `const fs = require("node:fs")
const { greeter } = require("./package.json").dependencies
fs.mkdirSync("node_modules/greeter", { recursive: true })
fs.copyFileSync("vendor/greeter-" + greeter + ".js", "node_modules/greeter/index.js")
`
const MIGRATE = `const fs = require("node:fs")
fs.writeFileSync(process.env.SHOP_DB, JSON.stringify({ [require("./schema.json").column]: "Asha" }))
`
const server = (call) => `const http = require("node:http")
const greeter = require("greeter")
const { column } = require("./schema.json")
http.createServer((req, res) => {
  const row = JSON.parse(require("node:fs").readFileSync(process.env.SHOP_DB, "utf8"))
  res.writeHead(200, { "content-type": "text/html" }).end("<p>" + ${call}(row[column]) + "</p>")
}).listen(process.env.PORT, "127.0.0.1")
`
const GREETER_1 = `module.exports = (name) => "Hello " + name\n`
const GREETER_2 = `exports.greet = (name) => "Hello " + name\n`

function shop({ recipe }) {
  const dir = tmp("shop")
  const data = tmp("shop-db")
  const put = (name, text) => (mkdirSync(dirname(join(dir, name)), { recursive: true }), writeFileSync(join(dir, name), text))
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" })
  const version = (greeter, column, call) => {
    put("package.json", JSON.stringify({ name: "shop", dependencies: { greeter } }))
    put("schema.json", JSON.stringify({ column }))
    put("server.js", server(call))
  }
  put(".gitignore", "node_modules\n")
  put("vendor/greeter-1.0.0.js", GREETER_1)
  put("vendor/greeter-2.0.0.js", GREETER_2)
  put("install.js", INSTALL)
  put("migrate.js", MIGRATE)
  if (recipe) put(".kriya/worktree.json", JSON.stringify({ install: "node install.js", prepare: "node migrate.js", set: { SHOP_DB: join(data, "{db}.json") } }))
  version("1.0.0", "name", "greeter")
  git("init", "-q")
  git("add", "-A")
  git("commit", "-qm", "start")
  // The change, not committed: today's install and today's database are the new ones
  version("2.0.0", "full_name", "greeter.greet")
  put("node_modules/greeter/index.js", GREETER_2)
  writeFileSync(join(data, "shared.json"), JSON.stringify({ full_name: "Asha" }))
  process.env.SHOP_DB = join(data, "shared.json")
  return { dir, git }
}

const SCENARIO = () => scenarioOf({ name: "Greets", app: "node server.js", steps: ['see "Hello Asha"'] })
after(() => delete process.env.SHOP_DB)

test("F4-10a: without a recipe the earlier version runs on today's install and data, and the answer says so", { timeout: 180_000, skip: noBrowser }, async () => {
  freshHome()
  const { dir } = shop({ recipe: false })
  const result = await beforeAndAfter(dir, SCENARIO(), { run: personRun })
  assert.equal(result.after.ok, true, JSON.stringify(result.after))
  assert.notEqual(result.before.ok, true, "the old code can't read today's column and package")
  assert.match(comparison(result), /Both versions used the packages installed now and the same local database[^\n]*worktree\.json/)
})

test("F4-10b: with a confirmed recipe each version has its own, both pass, and the copies are gone", { timeout: 240_000, skip: noBrowser }, async () => {
  const home = freshHome()
  const { dir, git } = shop({ recipe: true })
  // Not confirmed yet: as before, with why
  useShell(shellHost, { home, env: { KRIYA_SWARM_CHILD: "1" } })
  assert.match((await beforeAndAfter(dir, SCENARIO(), { run: personRun })).limit, /isn't confirmed/)
  confirmRecipe(dir, readRecipe(dir).id)
  const result = await beforeAndAfter(dir, SCENARIO(), { run: () => assert.fail("the app runs in the copy, by the recipe's shell") })
  assert.equal(result.before.ok, true, JSON.stringify(result.before))
  assert.equal(result.after.ok, true, JSON.stringify(result.after))
  assert.equal(result.outcome, "worked already")
  assert.match(comparison(result), /copy set up by the worktree recipe\. Files git ignores aren't in a copy\./)
  assert.equal(git("worktree", "list").trim().split("\n").length, 1)
  assert.deepEqual(listLeases(home), [])
  assert.deepEqual(readdirSync(join(worktreeHome(home), "agents-runs")).flatMap((d) => readdirSync(join(worktreeHome(home), "agents-runs", d))), [])
  assert.equal(git("status", "--porcelain").includes("package.json"), true, "the person's folder is as it was")
})

test("F4-10c: a recipe that names a database elsewhere starts nothing", { timeout: 120_000, skip: noBrowser }, async () => {
  const home = freshHome()
  const { dir } = shop({ recipe: true })
  writeFileSync(join(dir, ".kriya", "worktree.json"), JSON.stringify({ set: { SHOP_DB: "postgres://app@db.example.com:5432/{db}" } }))
  useShell(shellHost, { home, env: { KRIYA_SWARM_CHILD: "1" } })
  confirmRecipe(dir, readRecipe(dir).id)
  const result = await beforeAndAfter(dir, SCENARIO(), { run: personRun })
  for (const side of [result.before, result.after]) assert.match(side.problem, /SHOP_DB in the worktree recipe isn't on this computer/)
})
