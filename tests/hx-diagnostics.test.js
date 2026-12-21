import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { BUDGET_MS, confirmChecker, confirmedCheckers, detectCheckers, diagnosticsHook, diagnosticsState, filterOutput, HEADING, MAX_CHARS } from "../src/diagnostics.js"
import { importGraph } from "../src/recon.js"
import { CHARS_PER_TOKEN, mapWanted, MAX_TOKENS, rankedMap, repoMaps } from "../src/repo-map.js"
import { freshHome, ROOT } from "./helpers.js"
import { safeRealpath } from "../src/skill-switches.js"

// HXT-DIAG-01…07 and HXT-MAP-01…03 (Harness 3.0 HX12, PERFORMANCE_ENGINE §6–§7, REAUDIT HXR-10).
// Checkers come from fixture projects; runs go through a stub of the host's ctx.shell run, so no
// checker is installed or downloaded and no real project code runs here.

const project = (files) => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-diag-")))
  mkdirSync(join(dir, ".git"))
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true })
    writeFileSync(join(dir, name), body)
    if (name.includes(".bin/") || name.includes("/bin/")) chmodSync(join(dir, name), 0o755)
  }
  return dir
}
const BIN = "#!/bin/sh\nexit 0\n"
const FIXTURES = {
  ts: { "tsconfig.json": "{}", "node_modules/.bin/tsc": BIN },
  eslint: { "eslint.config.js": "export default []", "node_modules/.bin/eslint": BIN },
  pyright: { "pyproject.toml": "", ".venv/bin/pyright": BIN },
  mypy: { "pyproject.toml": "", ".venv/bin/mypy": BIN },
  go: { "go.mod": "module x" },
  rust: { "Cargo.toml": "[package]" },
}
const withPath = { path: () => true }
const noPath = { path: () => false }

test("HXT-DIAG-01: checkers are detected from each language fixture's own files; none offered when not installed", () => {
  const ids = (files, opts = withPath) => detectCheckers(project(files), opts).map((c) => c.id)
  assert.deepEqual(ids(FIXTURES.ts), ["tsc"])
  assert.deepEqual(ids(FIXTURES.eslint), ["eslint"])
  assert.deepEqual(ids(FIXTURES.pyright), ["pyright"])
  assert.deepEqual(ids(FIXTURES.mypy), ["mypy"])
  assert.deepEqual(ids(FIXTURES.go), ["go-vet"])
  assert.deepEqual(ids(FIXTURES.rust), ["cargo-check"])
  // Config without the program (or the toolchain), or the program without its config: nothing; no npx, no install
  assert.deepEqual(ids({ "tsconfig.json": "{}" }), [])
  assert.deepEqual(ids({ "node_modules/.bin/eslint": BIN }), [])
  assert.deepEqual(ids(FIXTURES.go, noPath), [])
  assert.deepEqual(ids(FIXTURES.rust, noPath), [])
  for (const files of Object.values(FIXTURES)) for (const c of detectCheckers(project(files), withPath)) assert.doesNotMatch(c.command("src/a.x"), /\b(npx|pnpx|bunx|uvx|pip|npm i|install)\b/)
  // Windows PowerShell syntax: call operator `&` and doubled single-quote escaping, preferring .cmd shims
  const winDir = project({ "tsconfig.json": "{}", "node_modules/.bin/tsc": BIN, "node_modules/.bin/tsc.cmd": "@echo off\r\n" })
  const winTsc = detectCheckers(winDir, { ...withPath, platform: "win32" })
  assert.equal(winTsc.length, 1)
  assert.match(winTsc[0].command("src/a.ts"), /^& '.*tsc\.cmd' --noEmit --incremental --tsBuildInfoFile '/)
})

const stubHost = (dir, over = {}) => {
  const runs = []
  const notes = []
  return {
    runs,
    notes,
    host: {
      cwd: async () => dir,
      readOnly: () => false,
      home: over.home,
      note: (_exec, kind, fields) => notes.push({ kind, ...fields }),
      run: async (command, exec, workdir, options) => (runs.push({ command, workdir, options }), over.run ? over.run(command, options) : { exitCode: 2, output: "src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/other.ts(3,1): error TS1005: ';' expected." }),
      ...over.host,
    },
  }
}
const edit = (path = "src/a.ts", agent = { id: "a1", session: { id: "s1" } }) => ({ name: "edit", arguments: { file_path: path }, agent })
const ok = { content: [{ type: "text", text: "Edited." }] }
const accept = async () => ({ kind: "accept" })

test("HXT-DIAG-02: unconfirmed → no run and one skip 'unconfirmed'; Read only → no run", async () => {
  const home = freshHome()
  const dir = project(FIXTURES.ts)
  const a = stubHost(dir, { home })
  const hook = diagnosticsHook(a.host)
  assert.deepEqual(await hook(edit(), ok, accept), { kind: "accept" })
  await hook(edit(), ok, accept)
  assert.equal(a.runs.length, 0)
  assert.deepEqual(a.notes, [{ kind: "skip", engine: "diagnostics", reason: "unconfirmed" }])
  confirmChecker(dir, ["tsc"], home)
  const b = stubHost(dir, { home, host: { readOnly: () => true } })
  await diagnosticsHook(b.host)(edit(), ok, accept)
  assert.equal(b.runs.length, 0)
  assert.equal(b.notes[0].reason, "read-only")
})

test("HXT-DIAG-03: confirmed runs go through the host's run in the project folder; tsc's build info is in the OS temp folder", async () => {
  const home = freshHome()
  const dir = project(FIXTURES.ts)
  confirmChecker(dir, ["tsc"], home)
  const a = stubHost(dir, { home })
  await diagnosticsHook(a.host)(edit(), ok, accept)
  assert.equal(a.runs.length, 1)
  assert.equal(a.runs[0].workdir, dir)
  // Linux: bwrap's workspace-write gives each command a fresh /tmp, so no build info at all (3.1.x Wave 3)
  if (process.platform === "linux") assert.doesNotMatch(a.runs[0].command, /--incremental|tsbuildinfo/)
  else {
    assert.match(a.runs[0].command, /--noEmit --incremental --tsBuildInfoFile '/)
    assert.ok(a.runs[0].command.includes(`'${join(tmpdir(), "kriya-tsc-")}`))
  }
  assert.ok(!a.runs[0].command.includes(home))
})

test("HXT-DIAG-04: 20 s budget: the run gets what is left of it, and a timed-out checker adds nothing", async () => {
  const home = freshHome()
  const dir = project({ ...FIXTURES.ts, ...FIXTURES.eslint })
  confirmChecker(dir, ["tsc", "eslint"], home)
  let t = 0
  const a = stubHost(dir, { home, host: { now: () => t }, run: (command, options) => ((t += 15_000), { timedOut: true, output: "" }) })
  const out = await diagnosticsHook(a.host)(edit(), ok, accept)
  assert.equal(BUDGET_MS, 20_000)
  assert.equal(a.runs[0].options.timeoutMs, 20_000)
  assert.equal(a.runs[1].options.timeoutMs, 5_000)
  assert.deepEqual(out, { kind: "accept" })
  assert.deepEqual(a.notes.map((n) => n.reason), ["20 s budget", "20 s budget"])
})

test("HXT-DIAG-05: one run in flight per session: a newer edit aborts the older", async () => {
  const home = freshHome()
  const dir = project(FIXTURES.ts)
  confirmChecker(dir, ["tsc"], home)
  let release
  const a = stubHost(dir, {
    home,
    run: (command, options) =>
      new Promise((done) => {
        if (!release) {
          release = () => done({ exitCode: 2, output: "src/a.ts(1,1): error" })
          options.signal.addEventListener("abort", () => done({ aborted: true, output: "" }))
        } else done({ exitCode: 0, output: "" })
      }),
  })
  const hook = diagnosticsHook(a.host)
  const first = hook(edit(), ok, accept)
  await new Promise((r) => setImmediate(r))
  const second = hook(edit(), ok, accept)
  assert.deepEqual(await first, { kind: "accept" }, "the older run adds nothing")
  await second
  assert.ok(a.runs[0].options.signal.aborted)
  assert.ok(a.notes.some((n) => n.reason === "superseded by a newer edit"))
})

test("HXT-DIAG-06: only the changed file's diagnostics, at most 1,500 characters, under 'Diagnostics after this edit'", async () => {
  const home = freshHome()
  const dir = project(FIXTURES.ts)
  confirmChecker(dir, ["tsc"], home)
  const a = stubHost(dir, { home })
  const out = await diagnosticsHook(a.host)(edit(join(dir, "src/a.ts")), ok, accept)
  const text = out.content.at(-1).text
  assert.ok(text.startsWith(`${HEADING}:`))
  assert.match(text, /src\/a\.ts\(1,7\): error TS2322/)
  assert.doesNotMatch(text, /src\/other\.ts/)
  assert.equal(out.content[0].text, "Edited.")
  assert.ok(filterOutput(Array.from({ length: 400 }, (_, i) => `src/a.ts(${i},1): error TS1: x`).join("\n"), "src/a.ts").length <= MAX_CHARS)
  // A package checker keeps the lines under the file's folder
  assert.equal(filterOutput("pkg/a.go:3:2: x declared and not used\nother/b.go:1:1: y", "pkg/a.go", "package"), "pkg/a.go:3:2: x declared and not used")
  assert.equal(a.notes.at(-1).kind, "engine")
})

test("HXT-DIAG-07: kriya diagnostics [use|off] records the person's confirmation per project", () => {
  const home = freshHome()
  const dir = project(FIXTURES.ts)
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), "diagnostics", ...args], { cwd: dir, env: { ...process.env, KRIYA_HOME: home }, encoding: "utf8" })
  const list = run()
  assert.equal(list.status, 0, list.stderr)
  assert.match(list.stdout, /TypeScript \(tsc --noEmit\)/)
  assert.match(list.stdout, /not confirmed/)
  const use = run("use")
  assert.equal(use.status, 0, use.stderr)
  assert.deepEqual(confirmedCheckers(dir, home), ["tsc"])
  assert.deepEqual(diagnosticsState(dir, home).confirmed, ["tsc"])
  assert.equal(run("off").status, 0)
  assert.deepEqual(confirmedCheckers(dir, home), [])
  assert.notEqual(run("bogus").status, 0)
})

test("HXT-MAP-01: a ranked map within 1,500 tokens from the import graph", () => {
  const files = { "src/core.js": "export function core() {}\n", "src/old.js": "export const old = 1\n" }
  for (let i = 0; i < 6; i++) files[`src/use${i}.js`] = `import { core } from "./core.js"\nexport function use${i}() { return core() }\n`
  files["src/billing.js"] = "export function charge() {}\n"
  const dir = project(files)
  spawnSync("git", ["init", "-q"], { cwd: dir })
  const past = new Date(Date.now() - 30 * 24 * 3600 * 1000)
  for (const f of Object.keys(files)) utimesSync(join(dir, f), past, past)
  const map = rankedMap(importGraph(dir), { request: "fix billing" })
  const lines = map.split("\n").slice(1)
  // Most imported first, then the file the request mentions, ahead of the rest
  assert.match(lines[0], /src\/core\.js \(imported by 6\): core/, map)
  assert.match(lines[1], /src\/billing\.js: charge/, map)
  const big = { ...files }
  for (let i = 0; i < 400; i++) big[`src/m${i}.js`] = `export function f${i}a() {}\nexport function f${i}b() {}\n`
  const dir2 = project(big)
  spawnSync("git", ["init", "-q"], { cwd: dir2 })
  assert.ok(rankedMap(importGraph(dir2)).length <= MAX_TOKENS * CHARS_PER_TOKEN)
})

test("HXT-MAP-02: injected only on explore, plan and first-build requests", () => {
  assert.equal(mapWanted({ builder: false, planned: false }), true, "explore / plan: a lead with no plan")
  assert.equal(mapWanted({ builder: false, planned: true }), false, "a lead after its plan")
  assert.equal(mapWanted({ builder: true, attempt: 1 }), true, "first build")
  assert.equal(mapWanted({ builder: true, attempt: 2 }), false, "later attempts")
})

test("HXT-MAP-03: rebuilt only when the tree's hash changes", () => {
  const dir = project({ "a.js": "export const a = 1\n" })
  spawnSync("git", ["init", "-q"], { cwd: dir })
  const maps = repoMaps()
  assert.equal(maps.get(dir).rebuilt, true)
  assert.equal(maps.get(dir).rebuilt, false)
  writeFileSync(join(dir, "b.js"), "export function b() {}\n")
  const again = maps.get(dir)
  assert.equal(again.rebuilt, true)
  assert.match(again.text, /b\.js: b/)
})
