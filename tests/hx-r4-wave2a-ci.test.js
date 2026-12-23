import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { repoTools } from "../plugins/repo/index.js"
import { runner } from "../plugins/repo/repo.js"
import { ciCovers, ciDiff, ciText, missingChecks, readCi, recordRan } from "../src/ci.js"
import { kriyaHome } from "../src/paths.js"
import { safeRealpath } from "../src/skill-switches.js"
import { parseYaml, YamlError } from "../src/yaml.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-10, "Same as CI": the project's workflow files against this computer and what really ran here.
// Fixture workflows with known differences, and the two past CI failures replayed on the workflow they failed on.

freshHome()
const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" })
function project(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-ci-")))
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "core.autocrlf", "false")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "chore: start")
  return dir
}
const here = (versions, platform = "darwin") => ({ platform, env: {}, probe: async (ids) => Object.fromEntries(ids.map((id) => [id, versions[id] ? { state: "ready", version: versions[id] } : { state: "missing" }])) })
const states = (d) => Object.fromEntries(d.commands.map((c) => [c.run, c.state]))

const WORKFLOW = `name: ci
on:
  push:
    branches: [main]
  pull_request:
env:
  APP_MODE: from-the-workflow
jobs:
  test:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        node: ["20.11", 22]
    env:
      API_TOKEN: \${{ secrets.API_TOKEN }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node }}
      - run: npm ci
      - run: npm run lint
      - run: |
          npm run build
          npm test -- --coverage
      - run: node scripts/e2e.js
        working-directory: web
      - name: loops
        run: |
          for f in *.sql; do psql -f "$f"; done
      - run: npm publish
      - run: echo "\${{ github.sha }}" | tee sha.txt
  python:
    runs-on: macos-14
    container: python:3.12
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_PASSWORD: hunter2-in-the-workflow
    steps:
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - uses: some-org/special-action@v1
      - run: pytest -q
  shared:
    uses: ./.github/workflows/shared.yml
`
const PACKAGE = JSON.stringify({ scripts: { lint: "eslint .", build: "tsc -p .", test: "vitest run", check: "npm run lint && npm run build && npm test" } })

test("H4-10a: what CI does is read exactly from the workflow file, and what can't be read is named, not guessed", async () => {
  const dir = project({ ".github/workflows/ci.yml": WORKFLOW, "package.json": PACKAGE, ".github/workflows/nightly.yaml": "on:\n  schedule:\n    - cron: '0 2 * * *'\njobs: {}\n", ".github/workflows/odd.yml": "on: push\njobs: &a\n  x: 1\n" })
  const ci = readCi(dir)
  assert.deepEqual(ci.systems, ["darwin", "linux", "win32"])
  assert.deepEqual(ci.runtimes, [
    { tool: "node", version: "20.11", jobs: ["test"] },
    { tool: "node", version: "22", jobs: ["test"] },
    { tool: "python3", version: "3.12", jobs: ["python"] },
  ])
  assert.deepEqual(ci.commands.map((c) => [c.run, c.dir, c.jobs.join(), c.systems.join(), c.kind]), [
    ["npm ci", "", "test", "linux,win32", "setup"],
    ["npm run lint", "", "test", "linux,win32", "check"],
    ["npm run build", "", "test", "linux,win32", "check"],
    ["npm test -- --coverage", "", "test", "linux,win32", "check"],
    ["node scripts/e2e.js", "web", "test", "linux,win32", "check"],
    ["npm publish", "", "test", "linux,win32", "outward"],
    ["pytest -q", "", "python", "darwin", "check"],
  ])
  assert.deepEqual(ci.env, [
    { name: "API_TOKEN", secret: true },
    { name: "APP_MODE", secret: false },
    { name: "POSTGRES_PASSWORD", secret: false },
  ])
  assert.deepEqual(ci.notCompared, [
    "ci.yml, job test: a step with shell control lines (loops)",
    "ci.yml, job test: a step that uses ${{ github.sha }}",
    "ci.yml, job python: runs in the container image python:3.12",
    "ci.yml, job python: the service postgres",
    "ci.yml, job python: the action some-org/special-action",
    "ci.yml, job shared: another workflow (./.github/workflows/shared.yml)",
    "nightly.yaml: doesn't start on a push or a pull request (schedule)",
    "odd.yml: Kriya can't read it (line 2: an anchor, alias or tag)",
  ])
})

test("H4-10b: the differences: runtime, systems, commands never run here, variable names and never a value", async () => {
  const dir = project({ ".github/workflows/ci.yml": WORKFLOW, "package.json": PACKAGE })
  const d = await ciDiff(dir, here({ node: "22.4.1", python3: "3.11.2" }))
  assert.deepEqual(d.runtimes, [
    { tool: "node", ci: "20.11", here: "22.4.1", same: false, jobs: ["test"] },
    { tool: "node", ci: "22", here: "22.4.1", same: true, jobs: ["test"] },
    { tool: "python3", ci: "3.12", here: "3.11.2", same: false, jobs: ["python"] },
  ])
  assert.deepEqual(d.systems, { here: "darwin", notHere: ["linux", "win32"] })
  assert.deepEqual(Object.values(states(d)), ["never", "never", "never", "never", "never"], "setup and publishing aren't checks to run here")
  assert.deepEqual(d.env, [{ name: "API_TOKEN", secret: true, here: false }, { name: "APP_MODE", secret: false, here: false }, { name: "POSTGRES_PASSWORD", secret: false, here: false }])
  const said = ciText(d)
  assert.match(said, /Node: CI uses 20\.11 .*here it's 22\.4\.1/)
  assert.match(said, /CI also runs Linux and Windows, you didn't/)
  assert.match(said, /Never run here: `npm run lint`/)
  assert.match(said, /API_TOKEN \(a secret\)/)
  assert.match(said, /Not compared:/)
  assert.doesNotMatch(said + JSON.stringify(d), /from-the-workflow|hunter2/, "a value in the workflow is never shown")
  assert.doesNotMatch(said, /\bsafe\b|\bverified\b/i)
})

test("H4-10c: a run counts for what it really ran: scripts are followed, a commit keeps it, a later edit makes it old, a failure isn't a pass", async () => {
  const dir = project({ ".github/workflows/ci.yml": WORKFLOW, "package.json": PACKAGE, "src/a.js": "1\n" })
  assert.deepEqual(ciCovers(dir, "git status"), [])
  assert.deepEqual(ciCovers(dir, "npm run check").length, 2, "lint and build; CI's test has a flag of its own")
  await recordRan(dir, "npm run check", 0)
  const look = async () => states(await ciDiff(dir, here({})))
  assert.deepEqual(await look(), { "npm run lint": "passed", "npm run build": "passed", "npm test -- --coverage": "never", "node scripts/e2e.js": "never", "pytest -q": "never" })
  writeFileSync(join(dir, "src/a.js"), "2\n")
  assert.equal((await look())["npm run lint"], "older")
  await recordRan(dir, "FOO=supersecret npm run lint", 0)
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "fix: two")
  assert.equal((await look())["npm run lint"], "passed", "committing the same files changes nothing that was checked")
  await recordRan(dir, "npm run lint", 1)
  assert.equal((await look())["npm run lint"], "failed")
  // In web/, the same words are another command
  await recordRan(dir, "node scripts/e2e.js", 0)
  assert.equal((await look())["node scripts/e2e.js"], "never")
  await recordRan(dir, "cd web && node scripts/e2e.js", 0)
  assert.equal((await look())["node scripts/e2e.js"], "passed")
  const kept = readdirSync(join(kriyaHome(), "ran")).map((f) => readFileSync(join(kriyaHome(), "ran", f), "utf8")).join("")
  assert.doesNotMatch(kept, /supersecret/, "only the workflow's own words are kept")
})

const KRIYA_CI = readFileSync(join(ROOT, "tests/fixtures/ci/kriya-bb05920.yml"), "utf8")
const KRIYA_SCRIPTS = {
  test: 'node --test "tests/*.test.js"',
  "check:pins": "node scripts/check-pins.js",
  "check:seams": "node scripts/check-seams.js",
  "check:notices": "node scripts/notices.js --check",
  "check:brand": "node scripts/build-brand.js --check",
  check: "npm run check:pins && npm run check:seams && npm run check:notices && npm run check:brand && npm test",
  "release:check": "npm run check:pins && npm run check:seams && node scripts/notices.js --check --strict",
  sbom: "npm sbom --sbom-format cyclonedx --omit dev",
}
const kriyaAt = () => {
  const suites = [...KRIYA_CI.matchAll(/tests\/[\w-]+\.test\.js/g)].map((m) => m[0])
  return project({ ".github/workflows/ci.yml": KRIYA_CI, "package.json": JSON.stringify({ scripts: KRIYA_SCRIPTS }), ...Object.fromEntries([...suites, "tests/hx-a.test.js", "tests/hx-b.test.js"].map((f) => [f, "\n"])) })
}

test("H4-10d: HXR-133 replayed: the gate passed here, and the script only CI ran is named before the push", async () => {
  const dir = kriyaAt()
  await recordRan(dir, "npm run check && npm run release:check", 0)
  const d = await ciDiff(dir, here({ node: "24.22.0" }))
  assert.deepEqual(d.commands.filter((c) => c.state !== "passed").map((c) => c.run), ["node scripts/smoke.js", "node src/edit/runtime/windows-sandbox.js", "npm run -s sbom > sbom.cdx.json"], "every test file CI names one by one already ran in the whole suite")
  assert.deepEqual(missingChecks(d).map((c) => c.run), ["node scripts/smoke.js", "node src/edit/runtime/windows-sandbox.js"], "one that writes a file is said, not offered")
  assert.match(ciText(d), /Never run here: `node scripts\/smoke\.js` \(job windows-smoke, on Windows\)/)
})

test("H4-10e: HXR-65 replayed: a Windows path bug and an Ubuntu timeout can only be warned about as systems CI also runs", async () => {
  const dir = kriyaAt()
  for (const c of ["npm run check && npm run release:check", "node scripts/smoke.js", "node src/edit/runtime/windows-sandbox.js", "npm run -s sbom > sbom.cdx.json"]) await recordRan(dir, c, 0)
  const d = await ciDiff(dir, here({ node: "24.22.0" }))
  assert.deepEqual(d.commands.filter((c) => c.state !== "passed"), [], "nothing that could be run here was left out")
  assert.deepEqual(missingChecks(d), [])
  const said = ciText(d)
  assert.match(said, /CI also runs Linux and Windows, you didn't/)
  assert.match(said, /Node: CI uses 24\.9 .*here it's 24\.22\.0/)
  assert.doesNotMatch(said, /timeout|8\.3|RUNNER/i, "it doesn't pretend to know more")
})

const CLEAN = "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: node ok.js\n"
const exec = { agent: { id: "head-1" }, signal: new AbortController().signal, callId: "c1" }
function pushable(files) {
  const dir = project(files)
  const bare = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-ci-bare-")))
  git(bare, "init", "-q", "--bare", "-b", "main")
  git(dir, "remote", "add", "origin", bare)
  git(dir, "push", "-q", "origin", "main")
  git(dir, "switch", "-q", "-c", "kriya/work-one")
  git(dir, "commit", "-q", "--allow-empty", "-m", "feat: one")
  return { dir, bare, pushed: () => git(bare, "branch", "--list", "kriya/*").trim() }
}
const pushTool = (dir, more) => {
  const asked = []
  const tool = repoTools({ cwd: async () => dir, approve: async (_e, reason) => (asked.push(reason), true), readOnly: () => false, run: runner(), started: 0, ...more }).find((t) => t.name === "repo_push")
  return { push: () => tool.execute({}, exec), asked }
}

test("H4-10f: before a push the missing checks are offered; a failing one stops the push, a passing one is counted, saying no pushes with the list", async () => {
  const files = { ".github/workflows/ci.yml": CLEAN, "ok.js": "" }
  const failing = pushable(files)
  const ran = []
  const offers = []
  const run = (code) => async (_exec, command, workdir) => (ran.push([command, workdir]), { exitCode: code, timedOut: false, output: "boom" })
  const yes = async (_exec, list) => (offers.push(list.map((c) => c.run)), true)
  const first = pushTool(failing.dir, { offerChecks: yes, runCheck: run(1) })
  await assert.rejects(first.push(), /Not pushed: CI's `node ok\.js` failed here \(exit 1\)[\s\S]*boom/)
  assert.deepEqual(offers, [["node ok.js"]])
  assert.deepEqual(ran, [["node ok.js", failing.dir]])
  assert.equal(failing.pushed(), "")
  assert.deepEqual(first.asked, [], "nothing was asked for a push that doesn't happen")

  const passing = pushable(files)
  const second = pushTool(passing.dir, { offerChecks: yes, runCheck: run(0) })
  await second.push()
  assert.match(passing.pushed(), /kriya\/work-one/)
  assert.doesNotMatch(second.asked[0], /Never run here/)

  const declined = pushable(files)
  const third = pushTool(declined.dir, { offerChecks: async () => false, runCheck: () => assert.fail("nothing runs that wasn't accepted") })
  await third.push()
  assert.match(third.asked[0], /Push kriya\/work-one[\s\S]*Never run here: `node ok\.js`/)
})

test("H4-10g: with no workflow files the push reads as it always did, and nothing is written", async () => {
  const plain = pushable({ "ok.js": "" })
  const { push, asked } = pushTool(plain.dir, { offerChecks: () => assert.fail("nothing to offer") })
  await push()
  assert.match(asked[0], /^Push kriya\/work-one to origin with 1 commit\(s\):\n[0-9a-f]+ feat: one$/)
  assert.equal(ciText(await ciDiff(plain.dir, here({}))), "")
  assert.deepEqual(ciCovers(plain.dir, "node ok.js"), [])
})

test("H4-10h: the YAML it reads, and the YAML it refuses", () => {
  assert.deepEqual(parseYaml('a: 1\nb: "x # y" # note\nc:\n- d: |\n    one\n    two\n  e: [1, "2", {f: g}]\nh: >-\n  long\n  line\non:\n  push:\n'), { a: 1, b: "x # y", c: [{ d: "one\ntwo\n", e: [1, "2", { f: "g" }] }], h: "long line", on: { push: null } })
  assert.deepEqual(parseYaml("v: 20.10\nw: '20.10'\r\nurl: http://x/y#z\n"), { v: 20.1, w: "20.10", url: "http://x/y#z" })
  for (const bad of ["a: &x 1", "a: *x", "a: !!str 1", "a: 1\n---\nb: 2", "\ta: 1", "a: 'x", "a: [1", "a: 1\na: 2", "a: b: c", "? a\n: b"]) assert.throws(() => parseYaml(bad), YamlError, bad)
})

test("H4-10i: kriya ci says the same in a terminal, and runs nothing of CI's", () => {
  const dir = project({ ".github/workflows/ci.yml": CLEAN, "ok.js": "require('fs').writeFileSync('ran','')" })
  const home = freshHome()
  const kriya = (...args) => execFileSync(process.execPath, [join(ROOT, "bin/kriya.js"), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: home } })
  assert.match(kriya("ci"), /Never run here: `node ok\.js` \(job test, on Linux\)/)
  assert.equal(JSON.parse(kriya("ci", "--json")).commands[0].state, "never")
  assert.equal(git(dir, "status", "--porcelain"), "")
})
