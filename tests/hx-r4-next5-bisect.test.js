import { worktreeHome } from "../src/worktree-home.js"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { bisect, bisectText } from "../src/bisect.js"
import { smartDeny } from "../src/lean.js"
import { personRun } from "../src/starter.js"
import { git, put, repo } from "./fixtures/hx/exits.js"

// Harness 4.x Wave N5, H4-33: which commit broke it. Real Git, real commands, throwaway copies; the person's folder,
// branch and index are the same before and after.

const BIN = fileURLToPath(new URL("../bin/kriya.js", import.meta.url))
const commit = (dir, files, message) => {
  put(dir, files)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", message)
  return git(dir, "rev-parse", "HEAD").out
}
const CHECK = 'const { rate } = require("./src/rate.js")\nif (rate(100) !== 18) { console.error("AssertionError: rate(100) is " + rate(100)); process.exit(1) }\n'
const RATE = { good: "exports.rate = (n) => n * 18 / 100\n", bad: "exports.rate = (n) => n * 8 / 100\n" }
// The build fails where its marker says so
const BUILD = 'process.exit(require("node:fs").existsSync("broken") ? 1 : 0)\n'

/** `count` commits; the rate breaks at `breaks`; the commits in `unbuildable` can't be built */
function history({ count = 30, breaks = 17, unbuildable = [] } = {}) {
  const dir = repo({ "check.js": CHECK, "build.js": BUILD, "src/rate.js": RATE.good })
  const shas = [git(dir, "rev-parse", "HEAD").out]
  for (let i = 1; i <= count; i++) shas.push(commit(dir, { [`notes/${i}.txt`]: `${i}\n`, broken: unbuildable.includes(i) ? "x" : null, ...(i === breaks && { "src/rate.js": RATE.bad }) }, i === breaks ? "tune the rate" : `step ${i}`))
  return { dir, shas }
}
const state = (dir) => [git(dir, "rev-parse", "HEAD").out, git(dir, "symbolic-ref", "HEAD").out, git(dir, "status", "--porcelain=v2", "--branch").out, git(dir, "worktree", "list").out, git(dir, "stash", "list").out]
const look = (dir, shas, more = {}) => bisect({ cwd: dir, command: "node check.js", good: shas[0], build: "node build.js", run: personRun, ...more })

test("H4-33a: thirty commits, one planted break, three that don't build: the commit, its file, and nothing moved", { timeout: 300_000 }, async () => {
  const { dir, shas } = history({ unbuildable: [8, 15, 23] })
  // The person's own work in progress, left as it is
  put(dir, { "src/rate.js": `${RATE.bad}// mid-edit\n`, "new.txt": "untracked\n" })
  const before = state(dir)
  const found = await look(dir, shas)
  assert.equal(found.outcome, "found")
  assert.equal(found.commit.sha, shas[17].slice(0, 10))
  assert.equal(found.commit.subject, "tune the rate")
  assert.equal(found.parent, shas[16].slice(0, 10))
  assert.deepEqual(found.files, ["notes/17.txt", "src/rate.js"])
  assert.equal(found.commits, 30)
  assert.ok(found.skipped.length >= 1 && found.skipped.every((s) => s.why === "it doesn't build"), JSON.stringify(found.skipped))
  assert.ok(found.runs <= 14, `${found.runs} runs`)
  const said = bisectText(found)
  assert.match(said, new RegExp(`^First bad commit: ${shas[17].slice(0, 10)} `))
  assert.match(said, /AssertionError: rate\(100\) is 8/)
  assert.match(said, /Couldn't try \d commit/)
  assert.ok(said.length < 1500, `${said.length} characters`)
  assert.deepEqual(state(dir), before)
  assert.equal(readFileSync(join(dir, "new.txt"), "utf8"), "untracked\n")
})

test("H4-33b: where the commits beside the break can't be built, it names the few it is among", { timeout: 300_000 }, async () => {
  const { dir, shas } = history({ count: 12, breaks: 6, unbuildable: [5, 6, 7] })
  const found = await look(dir, shas)
  assert.equal(found.outcome, "range")
  assert.deepEqual(found.range.map((c) => c.sha), [5, 6, 7, 8].map((i) => shas[i].slice(0, 10)))
  assert.equal(found.parent, shas[4].slice(0, 10))
  assert.equal(found.skipped.length, 3)
  assert.match(bisectText(found), /in one of these 4 commits, between/)
})

test("H4-33c: a flaky command, a good end that fails and a bad end that passes all end in can't tell", { timeout: 300_000 }, async () => {
  const { dir, shas } = history({ count: 8, breaks: 4 })
  const counter = join(mkdtempSync(join(tmpdir(), "kriya-n5-flaky-")), "n")
  const flaky = `const fs = require("node:fs"); let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(counter)}, "utf8")) } catch {}; fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1)); process.exit(n % 2)\n`
  const head = commit(dir, { "flaky.js": flaky }, "add a flaky test")
  const good = commit(dir, { "other.txt": "x\n" }, "more")
  const found = await bisect({ cwd: dir, command: "node flaky.js", good: head, bad: good, run: personRun })
  assert.equal(found.outcome, "can't tell")
  assert.match(found.why, /both answers at the good commit/)
  assert.equal(found.commit, undefined)
  assert.match(bisectText(found), /^Can't tell: /)
  assert.match((await look(dir, [shas[5]], { bad: shas[7] })).why, /fails at the good commit/)
  assert.match((await look(dir, shas, { bad: shas[2] })).why, /passes at the bad commit/)
  rmSync(counter, { force: true })
})

test("H4-33d: it refuses what it mustn't start, and a commit it mustn't read as an option", async () => {
  const { dir, shas } = history({ count: 3, breaks: 2 })
  const never = async () => assert.fail("nothing may start")
  const refused = (more, pattern) => assert.rejects(bisect({ cwd: dir, command: "node check.js", good: shas[0], run: never, ...more }), (e) => e instanceof Error && pattern.test(e.message))
  await refused({ env: { ...process.env, DATABASE_URL: "postgres://u:p@db.example.com/x" } }, /variable DATABASE_URL.*isn't on this computer/)
  put(dir, { ".env.local": "DATABASE_URL=postgres://u:p@db.abc.supabase.co:5432/postgres\n" })
  await refused({}, /DATABASE_URL in \.env\.local points at a database/)
  put(dir, { ".env.local": null })
  await refused({ command: "git push origin main" }, /on old versions/)
  await refused({ command: "gh pr merge 3" }, /on old versions/)
  await refused({ build: "git push" }, /on old versions/)
  await refused({ good: "--output=/tmp/x" }, /no good commit/)
  await refused({ good: "nothing-like-it" }, /no good commit/)
  await refused({ good: shas[3], bad: shas[1] }, /isn't after the good one/)
  git(dir, "checkout", "-q", "-b", "side", shas[1])
  const side = commit(dir, { "side.txt": "s\n" }, "side")
  git(dir, "checkout", "-q", "main")
  await refused({ good: side }, /isn't on the bad commit's main line/)
})

test("H4-33e: what a killed bisect left is swept, and nothing is left after a finished or stopped one", { timeout: 300_000 }, async () => {
  const { dir, shas } = history({ count: 4, breaks: 2 })
  const home = process.env.KRIYA_HOME
  const left = () => {
    const runs = join(worktreeHome(home), "agents-runs")
    return existsSync(runs) ? readdirSync(runs).flatMap((g) => readdirSync(join(runs, g))) : []
  }
  await look(dir, shas)
  assert.deepEqual(left(), [])
  const stop = new AbortController()
  await assert.rejects(look(dir, shas, { signal: stop.signal, run: async (c, w) => (stop.abort(), personRun(c, w)) }), /stopped/)
  assert.deepEqual(left(), [])
  assert.equal(git(dir, "worktree", "list").out.split("\n").length, 1)
})

test("H4-33f: kriya bisect in a terminal, and the family is hidden until the words call for it", { timeout: 300_000 }, () => {
  const { dir, shas } = history({ count: 6, breaks: 3 })
  const out = execFileSync(process.execPath, [BIN, "bisect", "node check.js", "--good", shas[0]], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: "" } })
  assert.match(out, new RegExp(`First bad commit: ${shas[3].slice(0, 10)}`))
  const flaky = spawnSync(process.execPath, [BIN, "bisect", "node check.js", "--good", shas[4]], { cwd: dir, encoding: "utf8" })
  assert.equal(flaky.status, 2)
  assert.match(flaky.stdout, /Can't tell/)
  const usage = spawnSync(process.execPath, [BIN, "bisect", "node check.js"], { cwd: dir, encoding: "utf8" })
  assert.equal(usage.status, 1)
  for (const env of [{}, { KRIYA_CONTEXT_ENGINE: "on" }]) {
    const hidden = (text) => smartDeny(["kriya_bisect", "read"], text, { env }).includes("kriya_bisect")
    assert.equal(hidden("add a CSV export"), true)
    for (const text of ["export worked last week", "this used to work, find which commit broke it", "a regression since yesterday", "git bisect this"]) assert.equal(hidden(text), false, text)
  }
})

test("H4-33g: the found commit and its parent are each run again; one that answers differently the second time is can't tell", { timeout: 300_000 }, async () => {
  // The broken commit, then its parent: fails or passes the first time only
  for (const [at, first] of [[4, 1], [3, 0]]) {
    const { dir, shas } = history({ count: 8, breaks: 4 })
    const seen = join(mkdtempSync(join(tmpdir(), "kriya-n5-once-")), "seen")
    put(dir, { "once.js": `const fs = require("node:fs")\nconst { rate } = require(process.cwd() + "/src/rate.js")\nlet code = rate(100) === 18 ? 0 : 1\nif (fs.existsSync("notes/${at}.txt") && !fs.existsSync("notes/${at + 1}.txt")) {\n  if (fs.existsSync(${JSON.stringify(seen)})) code = ${1 - first}\n  else fs.writeFileSync(${JSON.stringify(seen)}, "")\n}\nprocess.exit(code)\n` })
    const found = await look(dir, shas, { command: `node ${JSON.stringify(join(dir, "once.js"))}`, build: undefined })
    assert.equal(found.outcome, "can't tell", `commit ${at}: ${bisectText(found)}`)
    assert.match(found.why, new RegExp(`commit ${shas[at].slice(0, 10)}`), found.why)
  }
})
