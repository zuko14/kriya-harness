import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { addedPackages, lookUp, packageGuard, unusual } from "../src/new-package.js"
import { safeRealpath } from "../src/skill-switches.js"

// Harness 4.0 H4-08: the new-package check (src/new-package.js), against a registry on this computer.

const NOW = Date.parse("2026-12-23T12:00:00Z")
const old = "2019-01-01T00:00:00Z"
const npm = (name, { created = old, license = "MIT", scripts } = {}) => ({ name, "dist-tags": { latest: "1.2.0" }, time: { created, "1.2.0": created }, versions: { "1.2.0": { version: "1.2.0", license, ...(scripts && { scripts }) } } })
const PACKAGES = {
  "/left-pad": npm("left-pad"),
  "/@scope%2ftool": npm("@scope/tool"),
  "/fresh-thing": npm("fresh-thing", { created: "2026-12-20T00:00:00Z" }),
  "/runs-code": npm("runs-code", { scripts: { postinstall: "node steal.js", test: "x" } }),
  "/closed": npm("closed", { license: "SEE LICENSE IN EULA.txt" }),
  "/no-licence": npm("no-licence", { license: null }),
  "/expres": npm("expres"),
  "/big-one": npm("big-one"),
  "/pypi/requests/json": { info: { license: "Apache-2.0", classifiers: ["License :: OSI Approved :: Apache Software License"] }, releases: { "1.0": [{ upload_time_iso_8601: old }] }, urls: [{ packagetype: "bdist_wheel" }] },
  "/pypi/young-lib/json": { info: { license: "MIT", classifiers: [] }, releases: { "0.1": [{ upload_time_iso_8601: "2026-12-22T00:00:00Z" }] }, urls: [{ packagetype: "sdist" }] },
}
const seen = []
const server = createServer((req, res) => {
  seen.push(req.url)
  if (/^\/(?:hangs|typescript|big-one$)/.test(req.url)) return
  const [, name, version] = /^(\/(?!pypi)[^/]+)(?:\/(.+))?$/.exec(req.url) ?? [undefined, req.url]
  const found = version ? PACKAGES[name]?.versions[version === "latest" ? PACKAGES[name]["dist-tags"].latest : version] : PACKAGES[name]
  res.writeHead(found ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(found ?? { error: "Not found" }))
})
await new Promise((done) => server.listen(0, "127.0.0.1", done))
server.unref()
const base = `http://127.0.0.1:${server.address().port}`
const registries = { npm: base, pypi: `${base}/pypi` }

function project(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-package-")))
  for (const [name, body] of Object.entries({ "package.json": { dependencies: { "left-pad": "^1.0.0", internal: "1.0.0" } }, ...files })) writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body))
  return dir
}
/** The hook, for a person in `mode` who answers `answer` */
function guard(cwd, { mode = "ask", answer = "allowed-once", helper = false } = {}) {
  const asked = []
  const lead = { id: "lead", session: { id: "s1", header: { cwd } } }
  const agent = helper ? { id: "h", session: { id: "s2", header: { cwd, origin: "subagent", parentSession: "s1" } } } : lead
  const hook = packageGuard({
    approval: () => ({ effectivePolicy: () => (mode === "ask" ? "ask" : "never"), request: async (q) => (asked.push(q.reason), answer) }),
    preset: () => ({ ask: "ask", auto: "folder-auto", full: "full-access" })[mode],
    agents: () => ({ get: () => lead }),
    cwdOf: () => cwd,
    look: (p, root) => lookUp(p, root, { registries, timeoutMs: 400 }),
    now: () => NOW,
    env: {},
  })
  const run = async (command, name = "bash") => {
    let ran = false
    const r = await hook({ name, agent, arguments: { command }, signal: new AbortController().signal }, async () => ((ran = true), { kind: "allow" }))
    return { ran, reason: r.reason }
  }
  return { run, asked }
}

test("H4-08a: which packages a command would add is read from the command", () => {
  const names = (command) => addedPackages(command).map((p) => `${p.from}:${p.name}${p.version ? `@${p.version}` : ""}`)
  assert.deepEqual(names("npm install left-pad"), ["npm:left-pad"])
  assert.deepEqual(names("cd web && pnpm add -D @scope/tool@2.0.0 left-pad"), ["npm:@scope/tool@2.0.0", "npm:left-pad"])
  assert.deepEqual(names("npm i --save-dev --workspace app 'left-pad'"), ["npm:left-pad"])
  for (const command of ["npm i -P left-pad", "npm i -f left-pad", "npm i --optional left-pad", "npm i -w app left-pad", "pnpm add -w left-pad", "pnpm -r add left-pad", "pnpm -F app add left-pad", "yarn add -E left-pad", "npm.cmd install left-pad", "FOO=1 sudo npm install -g left-pad"]) assert.deepEqual(names(command), ["npm:left-pad"], command)
  assert.deepEqual(names("yarn add left-pad; bun add runs-code"), ["npm:left-pad", "npm:runs-code"])
  assert.deepEqual(names("npx -y cowsay hi && pnpm dlx fresh-thing"), ["npm:cowsay", "npm:fresh-thing"])
  assert.deepEqual(names("npx -p @scope/tool tool --flag"), ["npm:@scope/tool"])
  assert.deepEqual(names("npm create vite@latest my-app -- --template react"), ["npm:create-vite@latest"])
  assert.deepEqual(names("npm install alias@npm:runs-code@1.2.0"), ["npm:runs-code@1.2.0"])
  assert.deepEqual(names("pip install 'requests>=2' Young_Lib[extra]==0.1"), ["pypi:requests", "pypi:young-lib@0.1"])
  assert.deepEqual(names("python3 -m pip install -U requests && uv add requests && poetry add requests"), ["pypi:requests", "pypi:requests", "pypi:requests"])
  assert.deepEqual(names("npm install git+https://example.com/a/b.git"), ["npm:git+https://example.com/a/b.git"])
  // Nothing new: what the lockfile or a file already says, or the project's own folders
  for (const command of ["npm ci", "npm install", "npm i --omit=dev", "pnpm install --frozen-lockfile", "yarn", "bun install", "pip install -r requirements.txt", "pip install -e .", "npm install ./packages/a ../b", "npm run install-things", "echo npm install left-pad", "git commit -m 'npm install left-pad'", "poetry install", "uv sync", "npm uninstall left-pad", "npm test"]) assert.deepEqual(names(command), [], command)
})

test("H4-08b: misspelt, brand-new, code that runs on install, no usable licence: each stops and asks, with the facts", async () => {
  const dir = project()
  const cases = [
    ["npm install leftpad", /leftpad.*isn't in the registry.*left-pad/s],
    ["npm install expres", /expres.*one letter from express/s],
    ["npm install fresh-thing", /fresh-thing.*first published 3 days ago/s],
    ["npm install runs-code", /runs-code.*runs code of its own when it's installed \(postinstall\)/s],
    ["npm install closed", /closed.*licence.*SEE LICENSE/s],
    ["npm install no-licence", /no licence/],
    ["npm install hangs", /couldn't be looked up/],
    ["npm install git+https://example.com/a/b.git", /straight from an address/],
    ["pip install young-lib", /young-lib.*1 day ago.*built on this computer/s],
    ["npm install fresh-thing --registry https://elsewhere.example", /another registry/],
  ]
  for (const [command, facts] of cases) {
    const yes = guard(dir)
    assert.equal((await yes.run(command)).ran, true, command)
    assert.equal(yes.asked.length, 1, command)
    assert.match(yes.asked[0], facts)
    assert.ok(yes.asked[0].includes(command))
    const no = guard(dir, { answer: "denied" })
    const refused = await no.run(command)
    assert.equal(refused.ran, false)
    assert.match(refused.reason, /didn't approve/)
  }
})

test("H4-08c: a known package, and a lockfile install of what is locked, pass without a word or a request", async () => {
  const dir = project({ "package-lock.json": { packages: { "": {}, "node_modules/left-pad": { version: "1.2.0" }, "node_modules/runs-code": { version: "1.2.0" }, "node_modules/a/node_modules/fresh-thing": { version: "1.0.0" } } }, "requirements.txt": "young_lib==0.1\n" })
  const { run, asked } = guard(dir)
  seen.length = 0
  for (const command of ["npm ci", "npm install", "npm install runs-code", "npm install runs-code@1.2.0 fresh-thing", "npm install left-pad", "npm install internal", "pip install young-lib"]) assert.equal((await run(command)).ran, true, command)
  assert.deepEqual([asked, seen], [[], []])
  // Not locked, and nothing odd about it: looked up, not asked
  assert.equal((await run("npm install @scope/tool")).ran, true)
  assert.equal((await run("pip install requests")).ran, true)
  assert.deepEqual(asked, [])
  // A package's two lookups go out together, so either may arrive first
  assert.deepEqual(seen.toSorted(), ["/@scope%2ftool", "/@scope%2ftool/latest", "/pypi/requests/json"])
  // One everybody has isn't asked about because its record is slow; of another, what couldn't be read is said
  assert.equal((await run("npm install typescript")).ran, true)
  assert.deepEqual(asked, [])
  await run("npm install big-one")
  assert.match(asked.pop(), /since when it exists isn't known: no answer/)
  // Another version of a locked package is a new one
  await run("npm install runs-code@1.2.1")
  assert.equal(asked.length, 1)
  // A program the project has is run, not fetched
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
  writeFileSync(join(dir, "node_modules", ".bin", "tsc"), "")
  assert.equal((await run("npx tsc --noEmit")).ran, true)
  assert.equal(asked.length, 1)
})

test("H4-08d: asked once per package; without its install scripts one isn't asked about", async () => {
  const { run, asked } = guard(project())
  await run("npm install runs-code")
  await run("npm install runs-code --save-dev")
  assert.equal(asked.length, 1)
  const other = guard(project())
  assert.equal((await other.run("npm install --ignore-scripts runs-code")).ran, true)
  assert.equal(other.asked.length, 0)
})

test("H4-08e: nobody to ask means no: Auto and helpers are refused with the facts; Full access isn't looked at", async () => {
  const dir = project()
  const auto = guard(dir, { mode: "auto" })
  const held = await auto.run("npm install runs-code")
  assert.equal(held.ran, false)
  assert.match(held.reason, /postinstall[\s\S]*--ignore-scripts/)
  assert.equal((await auto.run("npm install @scope/tool")).ran, true)
  const helper = await guard(dir, { helper: true }).run("npm install fresh-thing")
  assert.equal(helper.ran, false)
  assert.match(helper.reason, /3 days ago/)
  seen.length = 0
  assert.equal((await guard(dir, { mode: "full" }).run("npm install runs-code")).ran, true)
  assert.deepEqual(seen, [])
})

test("H4-08f: what is unusual is decided by code from the facts", () => {
  const fine = { exists: true, first: Date.parse(old), scripts: [], licence: "MIT" }
  assert.deepEqual(unusual({ name: "zod", from: "npm" }, fine, { now: NOW }), [])
  assert.deepEqual(unusual({ name: "zod", from: "npm" }, { ...fine, licence: "(MIT OR GPL-3.0)" }, { now: NOW }), [])
  assert.equal(unusual({ name: "zod", from: "npm" }, { ...fine, licence: "GPL-3.0" }, { now: NOW }).length, 1)
  assert.equal(unusual({ name: "tiny-thing", from: "npm" }, { ...fine, first: undefined }, { now: NOW }).length, 1)
  // Real packages a letter apart aren't mistaken for each other
  assert.deepEqual(unusual({ name: "preact", from: "npm" }, fine, { now: NOW, known: ["react"] }), [])
})
