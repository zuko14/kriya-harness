import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { after, test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { DOMAINS, domainsOf, probe, projectPackages, SAFE_ENV, TOOLS, toolchain, toolchainText } from "../src/toolchain.js"

const roots = []
const folder = (files = {}) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-tools-")))
  roots.push(dir)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}
after(() => roots.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const posix = process.platform !== "win32"
/** Programs that print a version, for a PATH of our own */
const fakeBin = (programs) => {
  const dir = folder()
  for (const [name, body] of Object.entries(programs)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  return dir
}

test("HX1B-TOOLS-01: all sixteen domains have their tools, and every tool says how to get it", () => {
  assert.deepEqual(Object.keys(DOMAINS).sort(), ["backend", "cloud", "data", "database", "designer", "devops", "frontend", "fullstack", "game", "graphics", "ml", "mobile", "qa", "sdet", "security", "systems"])
  for (const [domain, { tools }] of Object.entries(DOMAINS)) {
    assert.ok(tools.length >= 2, domain)
    for (const id of tools) assert.ok(TOOLS[id], `${domain}: ${id}`)
  }
  for (const [id, t] of Object.entries(TOOLS)) assert.ok(t.bins.length && t.get, id)
  // Every tool is looked for by some domain, or by the project's lockfile
  const wanted = new Set([...Object.values(DOMAINS).flatMap((d) => d.tools), "pnpm", "yarn", "bun"])
  assert.deepEqual(Object.keys(TOOLS).filter((id) => !wanted.has(id)), [])
})

test("HX1B-TOOLS-02: a project's files decide its domains, for each of the sixteen", () => {
  const pkg = (deps) => JSON.stringify({ dependencies: deps })
  const cases = {
    frontend: { "package.json": pkg({ react: "19" }) },
    designer: { "src/globals.css": ":root{}", "package.json": pkg({ react: "19" }) },
    backend: { "package.json": pkg({ fastify: "5" }) },
    fullstack: { "package.json": pkg({ next: "16" }) },
    mobile: { "pubspec.yaml": "name: a" },
    game: { "project.godot": "" },
    graphics: { "package.json": pkg({ three: "0.180" }) },
    devops: { ".github/workflows/ci.yml": "on: push" },
    cloud: { "infra/main.tf": "" },
    systems: { "Cargo.toml": "[package]" },
    data: { "dbt_project.yml": "name: a" },
    ml: { "requirements.txt": "torch==2.6\n" },
    database: { "supabase/migrations/1.sql": "select 1" },
    security: { ".semgrep.yml": "rules: []" },
    qa: { "package.json": JSON.stringify({ devDependencies: { vitest: "4" } }) },
    sdet: { "playwright.config.ts": "" },
  }
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(DOMAINS).sort())
  for (const [domain, files] of Object.entries(cases)) assert.ok(domainsOf(folder(files)).includes(domain), `${domain}: ${domainsOf(folder(files))}`)
  assert.deepEqual(domainsOf(folder({ "notes.txt": "hi" })), [])
  assert.deepEqual(domainsOf(folder({ "node_modules/a/Cargo.toml": "", "vendor/b/main.tf": "" })), [], "other people's code doesn't count")
})

test("HX1B-TOOLS-03: a program is found by looking, run only for its version, in a neutral folder with no secret in its environment", { skip: !posix && "uses sh scripts" }, async () => {
  const bin = fakeBin({ terraform: 'echo "Terraform v1.13.2"; env > "$(dirname "$0")/env.txt"; pwd > "$(dirname "$0")/cwd.txt"', psql: "exit 3", slow: "sleep 30" })
  const secret = "should-not-travel"
  process.env.KRIYA_TEST_PRIVATE = secret
  try {
    const env = { ...process.env, PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin` }
    const seen = await probe(["terraform", "psql", "cargo"], { env, timeoutMs: 4000 })
    assert.deepEqual([seen.terraform.state, seen.terraform.version], ["ready", "1.13.2"])
    assert.equal(seen.psql.state, "broken", "on PATH, but it doesn't answer")
    assert.equal(seen.cargo.state, "missing")
    const got = readFileSync(join(bin, "env.txt"), "utf8")
    assert.doesNotMatch(got, new RegExp(secret))
    for (const line of got.split("\n").filter(Boolean)) assert.ok([...SAFE_ENV, "PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(line.split("=")[0]) || /^(CHECKPOINT|GH_NO|DOTNET|RUSTUP|SEMGREP|NO_)/.test(line), line)
    assert.notEqual(safeRealpath(readFileSync(join(bin, "cwd.txt"), "utf8").trim()), safeRealpath(process.cwd()))
  } finally {
    delete process.env.KRIYA_TEST_PRIVATE
  }
})

test("HX1B-TOOLS-04: a program that hangs costs its time limit, not the session", { skip: !posix && "uses sh scripts" }, async () => {
  // A wrapper that starts something else, as version managers do: both must end
  const bin = fakeBin({ psql: '[ "$1" = first ] && exit; sleep 30 & echo $! > "$(dirname "$0")/pid"; wait' })
  // macOS looks a new program over the first time it starts, for up to seconds; that isn't what the limit is about
  execFileSync(join(bin, "psql"), ["first"])
  const start = performance.now()
  const seen = await probe(["psql"], { env: { PATH: `${bin}${delimiter}/bin${delimiter}/usr/bin` }, timeoutMs: 1500 }) // long enough for a busy computer to start the script
  assert.ok(performance.now() - start < 5000)
  assert.equal(seen.psql.state, "broken")
  const pid = Number(readFileSync(join(bin, "pid"), "utf8"))
  const alive = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  for (const until = Date.now() + 3000; alive() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 20))
  assert.throws(() => process.kill(pid, 0), /ESRCH/, "what the wrapper started is gone too")
})

test("HX1B-TOOLS-05: Python's and Node's packages are read from their folders; nothing is imported or run", () => {
  const dir = folder({
    ".venv/pyvenv.cfg": "home = /usr/bin\nversion = 3.12.4\n",
    ".venv/lib/python3.12/site-packages/torch-2.6.0.dist-info/METADATA": "",
    ".venv/lib/python3.12/site-packages/numpy-2.1.0.dist-info/METADATA": "",
    ".venv/lib/python3.12/site-packages/left_pad-1.0.dist-info/METADATA": "",
    "node_modules/three/package.json": '{"version":"0.180.0"}',
    "node_modules/@playwright/test/package.json": '{"version":"1.60.0"}',
    "package.json": '{"dependencies":{"three":"*"},"devDependencies":{"@playwright/test":"*","vitest":"4"}}',
  })
  const p = projectPackages(dir)
  assert.deepEqual(p.python, { version: "3.12.4", folder: ".venv", packages: ["numpy 2.1.0", "torch 2.6.0"] })
  assert.deepEqual(p.node.installed, ["@playwright/test 1.60.0", "three 0.180.0"])
  assert.deepEqual(p.node.missing, ["vitest"], "declared, not installed yet")
})

test("HX1B-TOOLS-06: the agent's text is short, names what is missing, and carries no path, value or address", async () => {
  const dir = folder({ "infra/main.tf": "", "requirements.txt": "torch\n", ".env": "DATABASE_URL=postgresql://app:pw@db.acme.dev/live\n" })
  const run = async (id) => ({ state: id === "python3" ? "ready" : "missing", ...(id === "python3" && { version: "3.13.2" }) })
  const summary = await toolchain(dir, { probe: async (ids) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await run(id)]))), gpu: async () => "Apple GPU (MPS)", docker: async () => false })
  const text = toolchainText(summary)
  assert.ok(text.length <= 1200, String(text.length))
  assert.match(text, /python3 3\.13\.2/)
  assert.match(text, /Not installed: .*terraform/)
  assert.match(text, /Apple GPU \(MPS\)/)
  assert.match(text, /DATABASE_URL in \.env points off this computer/)
  assert.doesNotMatch(text, /acme|:pw|\/Users|\/private|\/tmp/)
  assert.ok(!text.includes(dir), text)
  assert.equal(toolchainText(await toolchain(folder({ "notes.txt": "" }), { probe: async () => assert.fail("nothing to look for") })), "", "a folder with no project gets no text")
})

test("HX1B-TOOLS-07: on this computer a real look is quick, runs nothing slow and leaves the project as it was", async () => {
  const dir = folder({ "package.json": '{"dependencies":{"react":"19"}}', "Cargo.toml": "", "rust-toolchain.toml": '[toolchain]\nchannel = "1.60.0"\n', "infra/a.tf": "", "a.py": "" })
  const start = performance.now()
  const summary = await toolchain(dir)
  assert.ok(performance.now() - start < 8000, `${Math.round(performance.now() - start)} ms`)
  assert.notEqual(summary.tools.node.state, "missing")
  // Its answer, without the two-second limit a busy CI computer can pass
  assert.equal((await probe(["node"], { timeoutMs: 30_000 })).node.state, "ready")
  assert.ok(!existsSync(join(dir, ".terraform")) && !existsSync(join(dir, "target")))
  for (const [id, t] of Object.entries(TOOLS)) if (/^(flutter|gradle|aws|gcloud|az|semgrep)$/.test(id)) assert.equal(t.version, undefined, `${id} is too slow, or calls home, to run`)
})

test("HX1B-TOOLS-08: when there is too much to say, the database warning stays", () => {
  const many = Object.fromEntries(Object.keys(TOOLS).map((id) => [id, { state: "missing" }]))
  const packages = { python: { version: "3.12.4", folder: ".venv", packages: Array.from({ length: 40 }, (_, i) => `some-long-package-name-${i} 1.0.${i}`) }, node: { installed: [], missing: Array.from({ length: 30 }, (_, i) => `@scope/long-package-${i}`) } }
  const text = toolchainText({ domains: ["ml"], tools: { ...many, python3: { state: "ready", version: "3.13.2" }, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`tool-number-${i}`, { state: "ready", version: "1.2.3" }])) }, packages, hosted: [{ variable: "DATABASE_URL", file: ".env" }] })
  assert.ok(text.length <= 1200)
  assert.match(text, /DATABASE_URL in \.env points off this computer/)
})

test("HX1B-TOOLS-09: kriya doctor lists this project's tools as ok or note, never as a failure, with how to get each", async () => {
  const { doctorTools } = await import("../src/doctor.js")
  const lines = []
  const look = async () => ({ domains: ["cloud", "data"], tools: { terraform: { state: "missing" }, python3: { state: "ready", version: "3.13.2" }, tflint: { state: "missing" }, kubectl: { state: "broken" } }, packages: { node: { installed: ["@playwright/test 1.60.0"], missing: ["vitest"] } }, hosted: [], stack: {} })
  await doctorTools({ say: (l) => lines.push(l), look })
  const out = lines.join("\n")
  assert.match(out, /^ok    this project: cloud, data$/m)
  assert.match(out, /^ok    python3 3\.13\.2$/m)
  assert.match(out, /^note  terraform isn't installed — brew install opentofu$/m)
  assert.match(out, /^note  tflint isn't installed \(optional\)/m)
  assert.match(out, /^note  kubectl is there but doesn't answer/m)
  assert.match(out, /^ok    packages: @playwright\/test 1\.60\.0$/m)
  assert.match(out, /^note  declared but not installed: vitest/m)
  assert.doesNotMatch(out, /FAIL/)
  lines.length = 0
  await doctorTools({ say: (l) => lines.push(l), all: true, look: async (_root, { all }) => (assert.equal(all, true), { domains: Object.keys(DOMAINS), tools: Object.fromEntries(Object.keys(TOOLS).map((id) => [id, { state: "missing" }])), packages: {}, stack: {}, hosted: [] }) })
  for (const domain of Object.keys(DOMAINS)) assert.ok(lines.some((l) => l.startsWith(`${domain}:`)), domain)
})

test("HX1B-TOOLS-10: the plugin looks before the agent's first request, once per project, and never holds a session up", async () => {
  const { apply } = await import("../plugins/toolchain/index.js")
  const on = {}
  let section
  let looks = 0
  const ctx = { on: (name, f) => (on[name] = f), systemPrompt: { section: (s) => (section = s) } }
  const dir = folder({ "package.json": '{"dependencies":{"react":"19"}}' })
  apply(ctx, { look: async () => (looks++, { domains: ["frontend"], tools: { node: { state: "ready", version: "24.22.0" } }, packages: {}, stack: {}, hosted: [] }), waitMs: 200 })
  const agent = { session: { header: { cwd: dir } } }
  assert.equal(section.interpolate, false)
  assert.equal(section.text({ scope: agent }), "", "nothing before the look")
  await on["agent/created"]({ agent })
  await on["agent/created"]({ agent: { session: { header: { cwd: dir } } } })
  assert.equal(looks, 1)
  assert.match(section.text({ scope: agent }), /node 24\.22\.0/)
  assert.equal(section.text({}), "")
  // A look that hangs or throws costs the wait at most, and says nothing
  for (const look of [() => new Promise(() => {}), async () => { throw new Error("no") }]) {
    apply(ctx, { look, waitMs: 50 })
    const start = performance.now()
    await on["agent/created"]({ agent })
    assert.ok(performance.now() - start < 1000)
    assert.equal(section.text({ scope: agent }), "")
  }
})
