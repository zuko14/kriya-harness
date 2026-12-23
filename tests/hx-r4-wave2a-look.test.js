import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { answer, lookHandler } from "../plugins/changes/index.js"
import { createRepo } from "../plugins/repo/repo.js"
import { snapshot } from "../src/checkpoints.js"
import { lookFirst, lookText } from "../src/look-first.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-04, "Where to look first": the changed files and lines in order of facts (lines no test ran, how many
// files depend on it, auth, money, migrations, deletions). The same input gives the same order; nothing is called safe.

freshHome()
const git = (dir, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: dir, encoding: "utf8" })
const put = (dir, files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
}
function project(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-look-")))
  put(dir, files)
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "core.autocrlf", "false")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "chore: start")
  return dir
}

const BEFORE = {
  ".gitignore": "coverage/\ncoverage.*\n",
  "src/core.js": "export const a = 1\n",
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`src/use${n}.js`, `import { a } from "./core.js"\nexport const u${n} = a\n`])),
  "src/gate.js": "export const open = 1\n",
  "src/total.js": "export const total = 1\n",
  "src/plain.js": "export const p = 1\n",
  "src/old.js": "export const old = 1\n",
  "docs/notes.md": "hello\n",
}
const AFTER = {
  "src/core.js": "export const a = 1\nexport const b = 2\nexport const c = 3\n",
  // Lines 2, 3 and 5 are never run
  "src/gate.js": "export const open = 1\nexport function login(password) {\n  return check(password)\n}\nexport const later = 2\n",
  "src/total.js": "export const total = 1\nexport const invoiceAmount = 100n\n",
  "src/plain.js": "export const p = 1\nexport const q = 2\n",
  "db/migrations/002_drop.sql": "ALTER TABLE users ADD COLUMN seen int;\nDROP TABLE sessions_old;\n",
  "docs/notes.md": "hello\nthe password policy costs money\n",
}
const LCOV = "TN:\nSF:src/core.js\nDA:1,3\nDA:2,1\nDA:3,1\nend_of_record\nSF:src/gate.js\nDA:1,1\nDA:2,0\nDA:3,0\nDA:5,0\nend_of_record\nSF:src/total.js\nDA:1,1\nDA:2,4\nend_of_record\nSF:src/plain.js\nDA:1,1\nDA:2,1\nend_of_record\n"
function changed(coverage = {}) {
  const dir = project(BEFORE)
  put(dir, AFTER)
  rmSync(join(dir, "src/old.js"))
  put(dir, coverage)
  return dir
}
const look = async (dir) => lookFirst(dir, { from: "HEAD", to: await snapshot(dir) })
const brief = (map) => map.files.map((f) => [f.path, f.reasons.map((r) => `${r.kind}${r.lines?.length ? ` ${r.lines.join(",")}` : ""}${r.count ? ` ${r.count}` : ""}`).join(" + ")])

const EXPECTED = [
  ["db/migrations/002_drop.sql", "migration + deletion 2"],
  ["src/gate.js", "uncovered 2,3,5 + auth 2,3"],
  ["src/old.js", "deletion"],
  ["src/total.js", "money 2"],
  ["src/core.js", "reach 6"],
]

test("H4-04a: exactly the uncovered lines, and the same order every time", async () => {
  const dir = changed({ "coverage/lcov.info": LCOV })
  const map = await look(dir)
  assert.deepEqual(brief(map), EXPECTED)
  assert.equal(map.others, 2, "plain.js and the notes have none of these facts")
  assert.deepEqual(map.coverage, { from: ["coverage/lcov.info"], unknown: 0 })
  for (let i = 0; i < 5; i++) assert.deepEqual(await look(dir), map)
  // The order the files were written in doesn't matter
  const other = project(BEFORE)
  put(other, Object.fromEntries(Object.entries(AFTER).reverse()))
  rmSync(join(other, "src/old.js"))
  put(other, { "coverage/lcov.info": LCOV })
  assert.deepEqual(await look(other), map)
})

test("H4-04b: every coverage format gives the same lines", async () => {
  const lines = { "src/core.js": { 1: 3, 2: 1, 3: 1 }, "src/gate.js": { 1: 1, 2: 0, 3: 0, 5: 0 }, "src/total.js": { 1: 1, 2: 4 }, "src/plain.js": { 1: 1, 2: 1 } }
  const each = (f) => Object.entries(lines).map(([file, hits]) => f(file, Object.entries(hits)))
  const formats = {
    "coverage/coverage-final.json": (dir) => JSON.stringify(Object.fromEntries(each((file, hits) => [join(dir, file), { path: join(dir, file), statementMap: Object.fromEntries(hits.map(([n], i) => [i, { start: { line: Number(n), column: 0 }, end: { line: Number(n), column: 9 } }])), s: Object.fromEntries(hits.map(([, h], i) => [i, h])) }]))),
    "coverage.xml": () => `<?xml version="1.0"?><coverage><sources><source>.</source></sources><packages><package><classes>${each((file, hits) => `<class name="x" filename="${file}"><lines>${hits.map(([n, h]) => `<line number="${n}" hits="${h}"/>`).join("")}</lines></class>`).join("")}</classes></package></packages></coverage>`,
    "coverage.json": () => JSON.stringify({ meta: { format: 3 }, files: Object.fromEntries(each((file, hits) => [file, { executed_lines: hits.filter(([, h]) => h).map(([n]) => Number(n)), missing_lines: hits.filter(([, h]) => !h).map(([n]) => Number(n)) }])) }),
  }
  for (const [name, make] of Object.entries(formats)) {
    const dir = changed()
    put(dir, { [name]: make(dir) })
    const map = await look(dir)
    assert.deepEqual(brief(map), EXPECTED, name)
    assert.deepEqual(map.coverage.from, [name])
  }
  const go = project({ "go.mod": "module example.com/app\n\ngo 1.24\n", "a/a.go": "package a\n" })
  put(go, { "a/a.go": "package a\nfunc A() int {\n\treturn 1\n}\n", "coverage.out": "mode: set\nexample.com/app/a/a.go:2.14,4.2 1 0\n" })
  git(go, "config", "core.excludesFile", join(go, ".git", "x"))
  writeFileSync(join(go, ".git", "x"), "coverage.out\n")
  assert.deepEqual(brief(await look(go)), [["a/a.go", "uncovered 2,3,4"]])
})

test("H4-04c: no coverage, old coverage and a file the report doesn't name are unknown, never guessed", async () => {
  const none = await look(changed())
  assert.ok(!brief(none).some(([, r]) => /uncovered/.test(r)))
  assert.equal(none.coverage.unknown, 4)
  assert.match(lookText(none), /Coverage unknown for 4 changed files \(no coverage output that is newer than them names them\)/)

  const dir = changed({ "coverage/lcov.info": LCOV })
  const old = new Date(Date.now() - 60_000)
  utimesSync(join(dir, "coverage/lcov.info"), old, old)
  const stale = await look(dir)
  assert.deepEqual(brief(stale), brief(none), "written before the change: it says nothing about it")
  assert.deepEqual(stale.coverage.from, [])

  const partly = changed({ "coverage/lcov.info": LCOV.replace(/SF:src\/gate\.js[\s\S]*?end_of_record\n/, "") })
  const map = await look(partly)
  assert.equal(map.coverage.unknown, 1)
  assert.equal(map.files.find((f) => f.path === "src/gate.js").coverage, "unknown")
})

test("H4-04d: what is said: short, in order, with the rest counted, and no part called safe", async () => {
  const map = await look(changed({ "coverage/lcov.info": LCOV }))
  const said = lookText(map)
  assert.match(said, /1\. `db\/migrations\/002_drop\.sql`: a database migration; deletes data or files \(line 2\)/)
  assert.match(said, /2\. `src\/gate\.js`: no test ran lines 2–3, 5; touches sign-in or permissions \(lines 2–3\)/)
  assert.match(said, /3\. `src\/old\.js`: the file is deleted/)
  assert.match(said, /5\. `src\/core\.js`: 6 files depend on it/)
  assert.match(said, /2 more changed files have none of these facts\. That isn't a judgement about them\./)
  assert.doesNotMatch(said, /\bsafe\b|low risk|no risk|verified|fine\b/i)
  const short = lookText(map, { max: 2 })
  assert.match(short, /3 more files with such facts/)
  assert.equal(lookText({ files: [], others: 0, coverage: { from: [], unknown: 0 } }), "")
})

test("H4-04e: the pull request's body carries the same map, computed by Kriya", async () => {
  const dir = changed({ "coverage/lcov.info": LCOV })
  git(dir, "switch", "-q", "-c", "kriya/work-one")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "feat: change")
  const real = (file, args) => new Promise((done) => {
    if (file === "gh") return done({ code: 0, stdout: "gh version 2.103.3 --body-file", stderr: "" })
    try {
      done({ code: 0, stdout: git(dir, ...args), stderr: "" })
    } catch (error) {
      done({ code: 1, stdout: "", stderr: String(error.stderr ?? "") })
    }
  })
  const repo = createRepo({ root: dir, run: real })
  const map = await lookFirst(dir, { from: await repo.mergeBase(), to: "HEAD" })
  assert.deepEqual(brief(map), EXPECTED)
  const { body } = await repo.planPr({ title: "x" }, "RECEIPT", lookText(map))
  assert.match(body, /## Where to look first \(computed by Kriya Harness, not written by the agent\)\n\n1\. `db\/migrations/)
  assert.ok(body.indexOf("## Where to look first") < body.indexOf("## Agent's notes"))
  assert.doesNotMatch((await repo.planPr({ title: "x" }, "RECEIPT")).body, /Where to look first/)
})

test("H4-04f: the Changes tab's route answers for a session's own folder only", async () => {
  const dir = changed({ "coverage/lcov.info": LCOV })
  const handler = lookHandler(async (id) => (id === "s1" ? dir : undefined))
  const get = async (session) => {
    const r = await answer(handler, new Request(`http://localhost/api/kriya.changes.look?session=${session}`))
    return [r.status, await r.json()]
  }
  const [status, body] = await get("s1")
  assert.equal(status, 200)
  assert.deepEqual(body.files.map((f) => f.path), EXPECTED.map(([p]) => p))
  assert.equal(body.files[1].text, "no test ran lines 2–3, 5; touches sign-in or permissions (lines 2–3)")
  assert.doesNotMatch(JSON.stringify(body), /check\(password\)/, "lines are named by number, not shown")
  assert.equal((await get("nobody"))[0], 400)
})

test("H4-04g: kriya look prints it", () => {
  const dir = changed({ "coverage/lcov.info": LCOV })
  const out = execFileSync(process.execPath, [join(ROOT, "bin/kriya.js"), "look"], { cwd: dir, encoding: "utf8", env: { ...process.env, KRIYA_HOME: freshHome() } })
  assert.match(out, /1\. db\/migrations\/002_drop\.sql: a database migration/)
})

test("H4-04h: before the first commit everything is new, and an empty change says nothing", async () => {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-look-new-")))
  git(dir, "init", "-q", "-b", "main")
  put(dir, { "billing/charge.js": "export const amount = 1\n" })
  assert.deepEqual(brief(await look(dir)), [["billing/charge.js", "money 1"]])
  assert.equal(lookText(await look(project(BEFORE))), "")
})
