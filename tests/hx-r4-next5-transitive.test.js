import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { lookUp, packageGuard } from "../src/new-package.js"
import { safeRealpath } from "../src/skill-switches.js"
import { cameAlong, installer, lockedPackages, pythonCameAlong, pythonSnapshot } from "../src/transitive.js"

// Harness 4.x F4-07: what comes in with a package, resolved by the real npm and pnpm against a registry on this computer.

const temp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-along-")))
const version = (name, more = {}) => ({ name, version: "1.0.0", license: "MIT", dist: { tarball: `http://127.0.0.1:9/${name}.tgz`, shasum: "a".repeat(40) }, ...more })
const PACKAGES = {
  "planted-parent": version("planted-parent", { dependencies: { "planted-middle": "1.0.0" } }),
  "planted-middle": version("planted-middle", { dependencies: { "planted-child": "1.0.0" } }),
  "planted-child": version("planted-child", { hasInstallScript: true, scripts: { postinstall: "node -e \"require('fs').writeFileSync('ran','')\"" } }),
  "clean-parent": version("clean-parent", { dependencies: { "clean-child": "1.0.0" } }),
  "clean-child": version("clean-child"),
  "slow-parent": version("slow-parent", { dependencies: { hangs: "1.0.0" } }),
}
let token
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url)
  if (url === "/hangs") return
  if (token && req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401, { "content-type": "application/json" }).end("{}")
  const [name, wanted] = url.slice(1).split("/")
  const found = PACKAGES[name]
  const doc = found && (wanted ? found : { name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": found }, time: { created: "2019-01-01T00:00:00Z", modified: "2019-01-01T00:00:00Z", "1.0.0": "2019-01-01T00:00:00Z" } })
  res.writeHead(doc ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(doc ?? { error: "Not found" }))
})
await new Promise((done) => server.listen(0, "127.0.0.1", done))
server.unref()
const base = `http://127.0.0.1:${server.address().port}`
const have = (tool) => (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":").some((dir) => existsSync(join(dir, process.platform === "win32" ? `${tool}.cmd` : tool)))

function project(registry = base, more = {}) {
  const dir = temp()
  const files = { "package.json": JSON.stringify({ name: "app", version: "1.0.0", packageManager: "yarn@0.0.1", scripts: { preinstall: "node -e \"require('fs').writeFileSync('ran','')\"" } }), ".npmrc": `registry=${registry}/\n`, ".pnpmfile.cjs": 'require("fs").writeFileSync(__dirname + "/ran", "")\n', ...more }
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}
// Where this computer's Corepack keeps pnpm, if pnpm is Corepack's: a test must not make it download one
const corepack = process.env.COREPACK_HOME ?? join(process.platform === "win32" ? process.env.LOCALAPPDATA : (process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache")), "node", "corepack")
/** A home and caches of the test's own, so nothing of this computer's npm is read or written */
const environment = () => {
  const home = temp()
  return { COREPACK_HOME: corepack, PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, SYSTEMROOT: process.env.SYSTEMROOT, COMSPEC: process.env.COMSPEC, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, npm_config_cache: join(home, "npm"), npm_config_userconfig: join(home, "npmrc") }
}
const along = (root, name, more = {}) => cameAlong({ tool: "npm", specs: [name], names: [name], root, workdir: root, registry: base, env: environment(), timeoutMs: 60_000, ...more })
const untouched = (dir, before) => assert.deepEqual([readdirSync(dir).sort(), readFileSync(join(dir, "package.json"), "utf8")], before)
const listing = (dir) => [readdirSync(dir).sort(), readFileSync(join(dir, "package.json"), "utf8")]

for (const tool of ["npm", "pnpm"]) {
  test(`F4-07 ${tool}: an install script two packages down is named; nothing runs and the project isn't written`, { skip: !have(tool) && `${tool} isn't installed here`, timeout: 120_000 }, async () => {
    const dir = project()
    const before = listing(dir)
    const found = await along(dir, "planted-parent", { tool })
    assert.deepEqual(found, { added: 2, scripts: ["planted-child@1.0.0"], unseen: 0, baseline: false }, JSON.stringify(found))
    untouched(dir, before)
    assert.deepEqual((await along(dir, "clean-parent", { tool })).scripts, [])
  })
}

test("F4-07: what the lockfile already has isn't new; a global install is resolved on its own", { timeout: 120_000 }, async () => {
  const lock = { name: "app", lockfileVersion: 3, packages: { "": { name: "app" }, "node_modules/planted-middle": { version: "1.0.0", resolved: "http://127.0.0.1:9/planted-middle.tgz", integrity: "sha1-qqqqqqqqqqqqqqqqqqqqqqqqqqo=", dependencies: { "planted-child": "1.0.0" } }, "node_modules/planted-child": { version: "1.0.0", resolved: "http://127.0.0.1:9/planted-child.tgz", integrity: "sha1-qqqqqqqqqqqqqqqqqqqqqqqqqqo=", hasInstallScript: true } } }
  const dir = project(base, { "package.json": JSON.stringify({ name: "app", version: "1.0.0", dependencies: { "planted-middle": "1.0.0" } }), "package-lock.json": JSON.stringify(lock) })
  const found = await along(dir, "planted-parent")
  assert.deepEqual(found, { added: 0, scripts: [], unseen: 0, baseline: true }, JSON.stringify(found))
  assert.deepEqual((await along(dir, "planted-parent", { global: true })).scripts, ["planted-child@1.0.0"])
})

test("F4-07: a private registry, with its login and without; no connection; too slow", { timeout: 120_000 }, async () => {
  token = "fixture-token"
  try {
    const login = `//127.0.0.1:${server.address().port}/:_authToken=fixture-token\n`
    const inside = project(base, { ".npmrc": `registry=${base}/\n${login}` })
    assert.deepEqual((await along(inside, "planted-parent")).scripts, ["planted-child@1.0.0"])
    assert.deepEqual(await along(project(), "planted-parent"), { why: "the registry refused the login" })
  } finally {
    token = undefined
  }
  assert.deepEqual(await along(project("http://127.0.0.1:1"), "planted-parent"), { why: "the registry couldn't be reached" })
  const started = Date.now()
  assert.match((await along(project(), "slow-parent", { timeoutMs: 1500 })).why, /took over 2 seconds/)
  assert.ok(Date.now() - started < 20_000)
  assert.match((await along(project(), "x && echo")).why, /isn't a plain one/)
  assert.match((await along(project(), "clean-parent", { elsewhere: 'http://a/"&calc' })).why, /isn't a plain one/)
})

test("F4-07: which installs can be resolved without doing them, and what a lockfile lists", () => {
  assert.deepEqual(installer("npm install x", "/r"), { tool: "npm", workdir: "/r" })
  assert.equal(installer("cd web && pnpm add x", "/r").workdir.replaceAll("\\", "/").endsWith("/r/web"), true)
  assert.equal(installer("npm i -g x", "/r").global, true)
  assert.equal(installer("yarn add x", "/r"), undefined)
  assert.deepEqual([...lockedPackages("pnpm-lock.yaml", "lockfileVersion: '9.0'\n\npackages:\n\n  '@a/b@1.0.0':\n    resolution: {}\n\n  c@2.0.0-rc.1:\n    resolution: {}\n\nsnapshots:\n\n  d@3.0.0: {}\n").keys()], ["@a/b@1.0.0", "c@2.0.0-rc.1"])
})

/** The hook with the real look, a person who says no, and the result hook after it */
function guard(dir, { mode = "ask", came = cameAlong, look = (p, root) => lookUp(p, root, { registries: { npm: base }, timeoutMs: 2000 }) } = {}) {
  const asked = []
  const agent = { id: "lead", session: { id: "s1", header: { cwd: dir } } }
  const env = environment()
  const hook = packageGuard({ approval: () => ({ effectivePolicy: () => (mode === "ask" ? "ask" : "never"), request: async (q) => (asked.push(q.reason), "rejected") }), preset: () => ({ ask: "ask", auto: "folder-auto", full: "full-access" })[mode], agents: () => ({ get: () => agent }), cwdOf: () => dir, look, came: (input) => came({ ...input, env, timeoutMs: 60_000 }), env: {} })
  const run = async (command, install = () => {}) => {
    let ran = false
    const exec = { name: "bash", callId: "c1", agent, arguments: { command }, signal: new AbortController().signal }
    const r = await hook(exec, async () => ((ran = true), { kind: "allow" }))
    if (ran) install()
    const after = await hook.results(exec, { content: [{ type: "text", text: "done" }] }, async () => ({ kind: "accept" }))
    return { ran, reason: r.reason, said: (after.content ?? []).slice(1).map((c) => c.text).join("\n") }
  }
  return { run, asked }
}

test("F4-07: Ask is asked with the facts, Auto is refused, Full access gets a note; nothing unusual passes without a word", { timeout: 180_000 }, async () => {
  const dir = project()
  const ask = guard(dir)
  const held = await ask.run("npm install planted-parent")
  assert.equal(held.ran, false)
  assert.match(ask.asked[0], /what comes with planted-parent: 2 packages \(no lockfile, so all are counted\), of which these run code on install: planted-child@1\.0\.0/)
  const auto = await guard(dir, { mode: "auto" }).run("npm install planted-parent")
  assert.equal(auto.ran, false)
  assert.match(auto.reason, /planted-child[\s\S]*--ignore-scripts/)
  assert.equal((await guard(dir, { mode: "auto" }).run("npm install --ignore-scripts planted-parent")).ran, true)
  const full = guard(dir, { mode: "full" })
  const noted = await full.run("npm install planted-parent")
  assert.deepEqual([noted.ran, full.asked.length], [true, 0])
  assert.match(noted.said, /Full access, so nothing was asked[\s\S]*planted-child/)
  const clean = await guard(dir).run("npm install clean-parent")
  assert.deepEqual(clean, { ran: true, reason: undefined, said: "" })
  const yarn = await guard(dir).run("yarn add clean-parent")
  assert.match(yarn.said, /didn't look at what comes with it: only npm and pnpm/)
})

test("F4-07 Python: what came is read from the lockfile after the install, and said so", async () => {
  const lock = (more = "") => `version = 1\n\n[[package]]\nname = "app"\nversion = "0"\nsource = { virtual = "." }\n${more}`
  const extra = '\n[[package]]\nname = "asked"\nversion = "1.0"\nwheels = [{ url = "https://x/asked.whl" }]\n\n[[package]]\nname = "brought"\nversion = "2.0"\nsdist = { url = "https://x/brought.tar.gz" }\n'
  const dir = project(base, { "uv.lock": lock() })
  const before = pythonSnapshot([dir])
  assert.deepEqual(pythonCameAlong(before, ["asked"]), { why: "no lockfile changed" })
  writeFileSync(join(dir, "uv.lock"), lock(extra))
  assert.deepEqual(pythonCameAlong(before, ["asked"]), { added: 1, builds: ["brought@2.0"] })
  writeFileSync(join(dir, "uv.lock"), lock())
  const g = guard(dir, { look: async () => ({ exists: true, first: 1, scripts: [], licence: "MIT" }) })
  const done = await g.run("uv add asked", () => writeFileSync(join(dir, "uv.lock"), lock(extra)))
  assert.match(done.said, /^After the install: 1 more package came with it; these have no wheel, so they were built on this computer, which ran their code: brought@2\.0\.$/)
  assert.match((await guard(project(), { look: async () => ({ exists: true, first: 1, scripts: [], licence: "MIT" }) }).run("pip install asked")).said, /After the install: what came with it wasn't seen \(this project has no Python lockfile\)/)
})
