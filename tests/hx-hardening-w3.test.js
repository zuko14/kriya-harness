import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path, { basename, join, parse } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { underFolder } from "../plugins/mission/index.js"
import { waveDEngines } from "../plugins/loop/index.js"
import { pathAllowed } from "../src/agents.js"
import { ignoreSecrets } from "../src/cockpit.js"
import { confirmMemory, listMemory, saveMemory, searchMemory } from "../src/memory-local.js"
import { detectCheckers } from "../src/diagnostics.js"
import { writeAtomic } from "../src/paths.js"
import { findProjects } from "../src/projects.js"
import { affectedTests, importers, importGraph, insideFolder, ReconError, targetedTests } from "../src/recon.js"
import { recordedPath } from "../src/runrecord.js"
import { safeRealpath } from "../src/skill-switches.js"
import { ladder, syntaxCommand } from "../src/strict.js"
import { runSwarm, sweepRunDirs } from "../src/swarm.js"
import { shapeTestOutput } from "../src/test-shape.js"
import { insidePath } from "../src/tool-repair.js"
import { addressMessage, findingContext, UxError } from "../src/ux.js"
import { confirmCheck, verifyStep } from "../src/verify.js"
import { freshHome, ROOT } from "./helpers.js"

// Kriya Harness 3.1.x hardening, Wave 3 (Kriya-Tavi status.md "Wave 3"): Windows and Linux paths,
// CRLF output, atomic temp files and Indian-language memory search. Fakes, scratch folders and
// child processes of this package only; no model, no network, never the person's ~/.kriya.

const tmp = (prefix = "kriya-w3-") => safeRealpath(mkdtempSync(join(tmpdir(), prefix)))
const POSIX = process.platform !== "win32"
const ROOT_USER = POSIX && process.getuid?.() === 0
const gitRepo = (files = {}) => {
  const root = tmp()
  const git = (...a) => execFileSync("git", a, { cwd: root, stdio: "pipe" })
  git("init", "-q")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "t@example.com")
  git("config", "user.name", "t")
  for (const [rel, body] of Object.entries({ "a.js": "a0\n", ...files })) {
    mkdirSync(join(root, rel, ".."), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  git("add", "-A")
  git("commit", "-qm", "init")
  return root
}

test("W3-01: the ladder runs Python tests with pytest before a JS runner; Windows quotes for PowerShell", () => {
  const root = gitRepo({ "package.json": JSON.stringify({ scripts: { test: "vitest run" } }), "app.py": "x = 1\n", "tests/test_app.py": "def test_a():\n  assert 1\n", "src/it's.js": "1\n" })
  const posix = ladder(root, ["app.py"], ["tests/test_app.py"], [], "darwin")
  assert.equal(posix.find((r) => r.name === "affected tests").command, "python3 -m pytest -q 'tests/test_app.py'")
  // A JS test still goes to the project's JS runner, byte for byte as before
  assert.equal(ladder(root, [], ["src/a.test.js"], [], "darwin")[0].command, "npx --no-install vitest run 'src/a.test.js'")
  const win = ladder(root, ["app.py", "src/it's.js"], ["tests/test_app.py"], [], "win32")
  assert.match(win.find((r) => r.name === "affected tests").command, /^(python|py -3) -m pytest -q 'tests\/test_app\.py'$/)
  const syntax = win.find((r) => r.name === "syntax").command
  assert.match(syntax, /node --check 'src\/it''s\.js'/, "PowerShell doubles a single quote")
  assert.doesNotMatch(syntax, /'\\''/, "no POSIX quoting on Windows")
  assert.match(syntax, / && (python|py -3) -c "import ast,sys; ast\.parse\(open\(sys\.argv\[1\], encoding='utf-8'\)\.read\(\), sys\.argv\[1\]\)" 'app\.py'/)
  assert.match(syntaxCommand(["c.json"], "win32"), /^node -e "JSON\.parse\(require\('fs'\)\.readFileSync\(process\.argv\[1\], 'utf8'\)\)" 'c\.json'$/)
  assert.doesNotMatch(syntaxCommand(["c.json", "app.py"], "win32"), /\$/, "nothing PowerShell would expand")
  // POSIX unchanged
  assert.match(syntaxCommand(["it's.js"], "linux"), /'it'\\''s\.js'/)
})

test("W3-02a: recon: a root session folder, `..foo`, Windows slashes and _test.go", () => {
  const top = parse(tmpdir()).root
  assert.equal(insideFolder(top, "etc/x"), join(top, "etc", "x"), "a session in / (or C:\\) keeps its files")
  const dir = tmp()
  assert.equal(insideFolder(dir, "..foo"), join(dir, "..foo"), "a file named ..foo is inside")
  assert.throws(() => insideFolder(dir, "../x"), ReconError)
  assert.throws(() => insideFolder(dir, ".."), ReconError)
  assert.throws(() => insideFolder(`${dir}x`, join(dir, "a")), ReconError)
  // Windows' `\` and Go's _test.go count as tests; POSIX `/` graph keys resolve on Windows too
  const graph = { files: ["pkg/a.go", "pkg/a_test.go"], importedBy: new Map([["src/a.js", new Set(["tests\\a.spec.js"])]]), text: () => "" }
  assert.deepEqual(targetedTests(dir, ["src/a.js", "pkg/a.go"], graph), ["pkg/a_test.go", "tests\\a.spec.js"])
  assert.deepEqual(importers(dir, "src\\a.js", graph), ["tests\\a.spec.js"])
})

test("W3-02b: recon: an unreadable folder doesn't stop the walk; affectedTests builds one graph", { skip: !POSIX && "chmod 000 and the git shim are POSIX-only" }, () => {
  // No git repository: the fallback walk; one unreadable folder doesn't stop it
  const plain = tmp()
  mkdirSync(join(plain, "src"))
  mkdirSync(join(plain, "locked"))
  writeFileSync(join(plain, "src", "a.js"), "export const a = 1\n")
  writeFileSync(join(plain, "locked", "b.js"), "export const b = 1\n")
  chmodSync(join(plain, "locked"), 0o000)
  try {
    const files = importGraph(plain).files.map((f) => f.split(path.sep).join("/"))
    assert.ok(files.includes("src/a.js"), JSON.stringify(files))
    if (!ROOT_USER) assert.ok(!files.includes("locked/b.js"))
  } finally {
    chmodSync(join(plain, "locked"), 0o700)
  }

  // affectedTests: the importers of three changed files, from one graph (one `git ls-files`)
  const root = gitRepo({ "src/x.js": "export const x = 1\n", "src/y.js": "export const y = 1\n", "src/z.js": "export const z = 1\n", "tests/xyz.test.js": 'import "../src/x.js"\nimport "../src/y.js"\nimport "../src/z.js"\n' })
  const bin = tmp()
  const log = join(bin, "calls.log")
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  writeFileSync(join(bin, "git"), `#!/bin/sh\n[ "$1" = "ls-files" ] && echo x >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
  const prior = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${prior}`
  try {
    assert.deepEqual(affectedTests(root, ["src/x.js", "src/y.js", "src/z.js"]), ["tests/xyz.test.js"])
  } finally {
    process.env.PATH = prior
  }
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1, "the import graph was built once")
})

test("W3-03: sweepRunDirs survives a folder gone mid-sweep; a part's read-only inputs are made writable once compared", async () => {
  const home = tmp()
  const group = join(home, "swarm", "abcd")
  for (const id of ["r1", "r2"]) {
    mkdirSync(join(group, id), { recursive: true })
    writeFileSync(join(group, id, ".owner"), JSON.stringify({ pid: 999_999_999, at: 0 }))
  }
  let once = false
  // The first owner check removes both folders: the other is then gone between listing and stat
  const alive = () => {
    if (!once) (once = true), rmSync(group, { recursive: true, force: true })
    return false
  }
  const r = await sweepRunDirs(home, { alive })
  assert.ok(r.removed.length <= 2)
  assert.equal(existsSync(group), false)
  assert.deepEqual(await sweepRunDirs(join(home, "nothing-here")), { removed: [], kept: [] })

  // Swarm v2: an unchanged input is deleted, a failed part retried; the input's own file is writable by then
  const root = gitRepo({ "b.js": "b0\n" })
  writeFileSync(join(root, "data.json"), '{"rows":1}\n')
  const outside = tmp()
  let tries = 0
  const run = async ({ cwd }) => {
    tries++
    const id = basename(cwd)
    if (tries === 1) linkSync(join(cwd, "data.json"), join(outside, `${id}-data.json`))
    writeFileSync(join(cwd, `${id}.js`), `${id}1\n`)
    return { code: tries === 1 ? 1 : 0, output: tries === 1 ? "boom" : "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: { KRIYA_SWARM2: "on" }, run, parts: [{ id: "a", title: "a", task: "a", paths: ["a.js"], inputs: ["data.json"] }, { id: "b", title: "b", task: "b", paths: ["b.js"], after: ["a"] }] })
  assert.equal(tries, 3, JSON.stringify(result))
  assert.equal(result.parts.find((p) => p.id === "a").status, "applied")
  assert.ok(result.parts.find((p) => p.id === "a").retried)
  const copy = statSync(join(outside, "a-data.json"))
  assert.ok(copy.mode & 0o200, `the compared input is writable (mode ${(copy.mode & 0o777).toString(8)}), so Windows can delete it`)
})

test("W3-04: test output in CRLF is shaped, and pwsh results are shaped like bash's", async () => {
  const home = freshHome()
  const lines = ["▶ suite", "  ✖ adds two numbers (1.2ms)", "    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:", "    at file:///C:/w/tests/a.test.js:4:10", "✖ failing tests:", "", "test at tests\\a.test.js:3:1", "✖ adds two numbers (1.2ms)", "  AssertionError [ERR_ASSERTION]: 3 !== 4", "ℹ tests 2", "ℹ pass 1", "ℹ fail 1"]
  const crlf = lines.join("\r\n")
  const shaped = shapeTestOutput({ command: "node --test", output: crlf, exitCode: 1, session: "s-w3", home })
  assert.ok(shaped, "CRLF output is shaped")
  assert.match(shaped.text, /^node --test: 1 failed, 1 passed \(exit 1\)/)
  assert.match(shaped.text, /✖ adds two numbers\n/)
  assert.doesNotMatch(shaped.text, /\r/)
  assert.equal(shapeTestOutput({ command: "node --test", output: lines.join("\n"), exitCode: 1, session: "s-w3", home }).text.split("\n")[1], shaped.text.split("\n")[1])

  const listeners = new Map()
  const ctx = { get: (k) => (k === "profileContext" ? { name: "kriya-run" } : k === "kriyaFilters" ? { clean: async (_exec, result) => result.content } : undefined), on: (e, fn) => listeners.set(e, [...(listeners.get(e) ?? []), fn]), systemPrompt: { section() {} }, tools: { schemas: () => [] } }
  const dir = tmp()
  waveDEngines(ctx, { host: { cwd: async () => dir }, folders: new WeakMap(), builders: new Set(), readOnly: () => false, env: { KRIYA_CONTEXT_ENGINE: "on" } })
  const agent = { id: "a1", session: { id: "s-w3", header: { cwd: dir } } }
  const post = (name) =>
    (listeners.get("tools/post-execute") ?? []).reduceRight((next, fn) => () => fn({ name, agent, arguments: { command: "node --test" } }, { value: { exitCode: 1 }, content: [{ type: "text", text: crlf }] }, next), async () => ({ kind: "accept" }))()
  for (const name of ["bash", "pwsh"]) assert.match((await post(name)).content?.[0]?.text ?? "", /^node --test: 1 failed/, name)
  assert.equal((await post("read")).content, undefined)
})

test("W3-05: Mission, verify, cockpit, presets, ux, runrecord, agents and projects with Windows paths and CRLF", async () => {
  // Mission: a nested folder by the platform's own rules, never a sibling with the same prefix
  assert.equal(underFolder("C:\\w\\app\\src", "C:\\w\\app", path.win32), true)
  assert.equal(underFolder("c:\\W\\App", "C:\\w\\app", path.win32), true, "Windows ignores letter case")
  assert.equal(underFolder("C:\\w\\app2", "C:\\w\\app", path.win32), false)
  assert.equal(underFolder("C:\\w\\app", "C:\\", path.win32), true)
  assert.equal(underFolder("/w/app/src", "/w/app", path.posix), true)
  assert.equal(underFolder("/w/app2", "/w/app", path.posix), false)
  assert.equal(underFolder("/w/..app", "/w", path.posix), true)

  // verify: a type error printed as src\a.ts belongs to the changed src/a.ts
  freshHome()
  const repo = gitRepo({ "tsconfig.json": "{}\n", "node_modules/.bin/tsc": "#!/bin/sh\n", "src/a.ts": "export const a = 1\n" })
  confirmCheck(repo, "npm test")
  writeFileSync(join(repo, "src", "a.ts"), "export const a: string = 1\n")
  const seen = []
  const run = async (command) => (seen.push(command), /tsc/.test(command) ? { exitCode: 2, timedOut: false, output: "src\\a.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'." } : { exitCode: 0, timedOut: false, output: "" })
  const result = await verifyStep({ cwd: repo, sessionId: "s", step: "all", guard: true, strict: {}, run })
  assert.equal(result.status, "fail", JSON.stringify(result))
  assert.ok(!seen.includes("npm test"), "the type error failed the step before the person's check")

  // cockpit: a CRLF .gitignore isn't given the same line twice
  const fake = async (cmd, args) => {
    if (args.includes("--show-toplevel")) return { code: 0, stdout: `${cwdRepo}\n`, stderr: "" }
    if (args.includes("--others")) return { code: 0, stdout: ".env\0", stderr: "" }
    return { code: 0, stdout: "", stderr: "" }
  }
  const cwdRepo = tmp()
  writeFileSync(join(cwdRepo, ".gitignore"), "node_modules\r\n/.env\r\n")
  assert.deepEqual(await ignoreSecrets(cwdRepo, [".env"], fake), { added: [] })
  assert.equal(readFileSync(join(cwdRepo, ".gitignore"), "utf8"), "node_modules\r\n/.env\r\n")

  // presets: run as a script is recognised from any path (Windows drive letters, `#`, spaces)
  const presets = readFileSync(join(ROOT, "src", "presets.js"), "utf8")
  assert.match(presets, /import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href/)
  assert.doesNotMatch(presets, /new URL\(`file:\/\/\$\{process\.argv\[1\]\}`\)/)
  const odd = join(tmp(), "a #b", "presets.js")
  assert.notEqual(new URL(`file://${odd}`).href, pathToFileURL(odd).href, "the old form breaks on such a path")

  // ux and runrecord: a root-level `..foo` is inside; findings context without "\r"; a non-array refused cleanly
  const proj = tmp()
  writeFileSync(join(proj, "..foo"), "one\r\ntwo\r\nthree\r\n")
  const context = findingContext(proj, "..foo", 2)
  assert.equal(context?.kind, "lines")
  assert.doesNotMatch(context.text, /\r/)
  assert.equal(findingContext(proj, "../x", 1), undefined)
  assert.equal(recordedPath(proj, join(proj, "..foo")), "..foo")
  assert.equal(recordedPath(proj, join(proj, "..", "x")), "<outside the project>")
  assert.throws(() => addressMessage("high", undefined), UxError)
  assert.throws(() => addressMessage("high", null), UxError)

  // agents: a Windows path matches the same globs as git's
  assert.equal(pathAllowed("src\\lib\\a.ts", ["src/**"]), true)
  assert.equal(pathAllowed(".\\src\\a.ts", ["src/*.ts"]), true)
  assert.equal(pathAllowed("lib\\a.ts", ["src/**"]), false)

  // projects: `~\` expands on Windows (`~\code` names nothing on POSIX, so there `~/code`, as before)
  const home = tmp()
  mkdirSync(join(home, "mine", "one", ".git"), { recursive: true })
  const found = findProjects({ home, cwd: tmp(), extra: POSIX ? "~/mine" : "~\\mine" })
  assert.deepEqual(found.roots, [join(home, "mine")])
  assert.ok(found.projects.some((p) => p.path === join(home, "mine", "one")), JSON.stringify(found.projects))
})

test("W3-06: concurrent processes write one file through their own temp files; a failed write leaves no temp", async () => {
  const dir = tmp()
  const file = join(dir, "state.json")
  const script = `import { writeAtomic } from ${JSON.stringify(pathToFileURL(join(ROOT, "src", "paths.js")).href)}\nfor (let i = 0; i < 150; i++) writeAtomic(process.argv[1], JSON.stringify({ pid: process.pid, i }))\n`
  const run = promisify(execFile)
  // shortcut: one writer on Windows, where MoveFileEx onto a file another process is renaming can fail EPERM
  // (a separate, OS-level race this change doesn't claim to fix); four on POSIX
  await Promise.all(Array.from({ length: POSIX ? 4 : 1 }, () => run(process.execPath, ["--input-type=module", "-e", script, file])))
  assert.equal(JSON.parse(readFileSync(file, "utf8")).i, 149)
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "every temp file was renamed")
  // A rename onto a folder fails: the error surfaces and the temp is gone
  mkdirSync(join(dir, "taken"))
  writeFileSync(join(dir, "taken", "x"), "")
  assert.throws(() => writeAtomic(join(dir, "taken"), "x"))
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), [])
})

test("W3-07: memory search finds Hindi, Telugu and Tamil words", () => {
  const home = freshHome()
  const cwd = tmp()
  for (const content of ["हमारी टीम हिंदी में बात करती है", "తెలుగు లో నివేదిక పంపాలి", "தமிழ் மொழியில் பதில் தர வேண்டும்", "Reports go out on Friday"]) saveMemory({ cwd, content, home })
  for (const e of listMemory(cwd, home)) confirmMemory(cwd, e.n, { home })
  const hit = (query) => searchMemory({ cwd, query, home }).map((r) => r.content)
  assert.deepEqual(hit("हिंदी"), ["हमारी टीम हिंदी में बात करती है"])
  assert.deepEqual(hit("నివేదిక"), ["తెలుగు లో నివేదిక పంపాలి"])
  assert.deepEqual(hit("தமிழ்"), ["தமிழ் மொழியில் பதில் தர வேண்டும்"])
  assert.deepEqual(hit("friday?"), ["Reports go out on Friday"], "ASCII search unchanged")
})

test("W3-08: tool-repair matches a symlinked root; Linux tsc runs without a /tmp build info", () => {
  const real = tmp()
  mkdirSync(join(real, "src"))
  const link = join(tmp(), "link")
  symlinkSync(real, link, "junction")
  assert.equal(insidePath(link, join(real, "src", "a.js")), "src/a.js")
  assert.equal(insidePath(real, join(link, "src", "a.js")), "src/a.js")
  assert.equal(insidePath(real, join(real, "..foo")), "..foo")
  assert.equal(insidePath(real, join(real, "..", "x")), undefined)

  const ts = tmp()
  writeFileSync(join(ts, "tsconfig.json"), "{}")
  mkdirSync(join(ts, "node_modules", ".bin"), { recursive: true })
  writeFileSync(join(ts, "node_modules", ".bin", "tsc"), "")
  const tsc = (platform) => detectCheckers(ts, { path: () => false, platform }).find((c) => c.id === "tsc")?.command("src/a.ts")
  const linux = tsc("linux")
  // Check only the flags after the binary path: on Linux runners the scratch project itself lives under /tmp
  assert.match(linux, / --noEmit -p tsconfig\.json --pretty false$/)
  assert.doesNotMatch(linux.slice(linux.indexOf(" --noEmit")), /--incremental|tsbuildinfo|\/tmp/i)
  assert.match(tsc("darwin"), /--noEmit --incremental --tsBuildInfoFile '/)
})
