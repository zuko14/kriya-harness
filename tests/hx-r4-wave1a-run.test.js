import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { safeRealpath } from "../src/skill-switches.js"
import { freshHome } from "./helpers.js"
import { kriya, spikeRun } from "./fixtures/hx/spike.js"

// Harness 4.0 Wave 1A on the real, pinned DSH with a scripted model: the wiring of H4-01, H4-03 and H4-06, and that
// nothing of it is there with their switches off.

const win = process.platform === "win32"
const shell = win ? "pwsh" : "bash"
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p?.text ?? "").join("\n"))
const results = (body) => body.messages.filter((m) => m.role === "tool").map((m) => textOf(m.content))
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd, stdio: "ignore" })

function repo(files) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-w1a-")))
  git(dir, "init", "-q")
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "start")
  return dir
}

/** A model that makes these calls, one per answer, then says `last` */
const scripted = (calls, last = "Done.") => (body) => {
  if (!body.tools?.length) return { content: "Title" }
  const next = calls[results(body).length]
  return next ? { toolCall: next } : { content: last }
}
const run = (command) => ({ name: shell, args: { command, description: "Run it" } })
const lastResults = (chats) => results(chats.findLast((c) => c.body.tools?.length).body)

/* ───────────── H4-06 ───────────── */

function withData() {
  const dir = repo({ ".gitignore": "*.db\n.env\nran.txt\n", "package.json": JSON.stringify({ scripts: { "db:reset": "node reset.cjs" } }), "reset.cjs": 'require("node:fs").appendFileSync("ran.txt", "ran\\n")\n' })
  writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://dev@127.0.0.1:5432/app\n")
  const db = new DatabaseSync(join(dir, "dev.db"))
  db.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('an afternoon of work')")
  db.close()
  return dir
}
const wipes = [run(win ? "Remove-Item dev.db" : "rm dev.db"), run("npm run db:reset"), run("npm run db:reset")]

test("H4-06f: the agent deletes the database: it's saved and says so; repeating an unsnapshotted reset remains blocked (real DSH)", { timeout: 300_000 }, async () => {
  const dir = withData()
  const { run: done, chats, home } = await spikeRun({ dir, env: { KRIYA_LOOP_V2: "on" }, chat: scripted(wipes) })
  assert.equal(done.code, 0, done.stderr.slice(-800))
  const [removed, held, ran] = lastResults(chats)
  assert.match(removed, /Kriya saved dev\.db.*kriya undo --data/s)
  assert.ok(!existsSync(join(dir, "dev.db")))
  assert.match(held, /No snapshot of the local database: no local database is confirmed.*Nothing ran/s)
  assert.match(ran, /No snapshot of the local database: no local database is confirmed.*Nothing ran/s)
  assert.ok(!existsSync(join(dir, "ran.txt")))
  const back = await kriya(["undo", "--data"], dir, { KRIYA_HOME: home })
  assert.equal(back.code, 0, back.stderr)
  const db = new DatabaseSync(join(dir, "dev.db"))
  assert.equal(db.prepare("SELECT body FROM notes").get().body, "an afternoon of work")
  db.close()
})

test("H4-06f: without the switch nothing is copied, held back or said (real DSH)", { timeout: 300_000 }, async () => {
  const dir = withData()
  const { run: done, chats, home } = await spikeRun({ dir, chat: scripted(wipes) })
  assert.equal(done.code, 0, done.stderr.slice(-800))
  assert.doesNotMatch(lastResults(chats).join("\n"), /Kriya saved|No snapshot/)
  assert.ok(!existsSync(join(home, "data")))
  assert.equal(readFileSync(join(dir, "ran.txt"), "utf8"), "ran\nran\n")
})

/* ───────────── H4-03 ───────────── */

const ASK = "Write src/sim.js: export `createSim({ seed })` with an `advance(ms)` method. Don't touch billing.js, and create `src/sim.js`."
const WRONG = "export function createSim({ seed }) {\n  return { seed, t: 0 }\n}\nexport function advance(sim, ms) {\n  sim.t += ms\n  return sim\n}\n"
const RIGHT = "export function createSim({ seed }) {\n  let t = 0\n  return { seed, advance: (ms) => (t += ms) }\n}\n"
const wrote = (content) => ({ name: "write", args: { file_path: "src/sim.js", content } })
const notices = (chats) => chats.findLast((c) => c.body.tools?.length).body.messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).filter((t) => t.includes("compared the finished files"))

test("H4-03g: the wrong interface earns the agent one more turn, and the right one none (real DSH)", { timeout: 300_000 }, async () => {
  const start = () => repo({ "billing.js": "export const tax = 1\n" })
  const off = { KRIYA_CRITIC: "off" }
  const dir = start()
  // Wrong, told once, wrong again: the second time it's only on the list
  const { run: done, chats, home } = await spikeRun({ dir, job: ASK, env: { KRIYA_BLIND_REVIEW: "on", ...off }, chat: scripted([wrote(WRONG), wrote(WRONG.replace("t: 0", "t: 1"))], "Done.") })
  assert.equal(done.code, 0, done.stderr.slice(-800))
  assert.equal(notices(chats).length, 1, JSON.stringify(notices(chats)))
  assert.match(notices(chats)[0], /`advance\(ms\)` was asked for, and src\/sim\.js:4 has `advance\(sim, ms\)`/)
  const list = await kriya(["verify", "named"], dir, { KRIYA_HOME: home })
  assert.match(list.stdout, /found\s+createSim\(\{ seed \}\)/)
  assert.match(list.stdout, /missing\s+advance\(ms\)/)

  const right = await spikeRun({ dir: start(), job: ASK, env: { KRIYA_BLIND_REVIEW: "on", ...off }, chat: scripted([wrote(RIGHT)]) })
  assert.equal(right.run.code, 0, right.run.stderr.slice(-800))
  assert.deepEqual(notices(right.chats), [])

  const without = await spikeRun({ dir: start(), job: ASK, chat: scripted([wrote(WRONG)]) })
  assert.deepEqual(notices(without.chats), [])
  assert.ok(!existsSync(join(without.home, "named")))
})

/* ───────────── H4-01 ───────────── */

const SCRIPTS = {
  "report.js": 'const { total } = require("./total.js")\nconsole.log("Total: " + total([1, 2, 3]))\n',
  "total.js": "exports.total = (list) => list.reduce((a, b) => a + b, 0)\n",
}
const BROKEN = { name: "write", args: { file_path: "total.js", content: "exports.total = (list) => list.length\n" } }
const VERIFY = { name: "kriya_verify", args: { step: "totals" } }

test("H4-01h: what a project did before the first change is kept for the person to confirm, and never passes on its own (real DSH)", { timeout: 300_000 }, async () => {
  const dir = repo(SCRIPTS)
  // Read before it's changed, as DSH asks
  const { run: done, chats, home } = await spikeRun({ dir, env: { KRIYA_AUTO_CHECK: "on" }, chat: scripted([{ name: "read", args: { file_path: "total.js" } }, BROKEN, VERIFY]) })
  assert.equal(done.code, 0, done.stderr.slice(-800))
  const said = lastResults(chats).at(-1)
  assert.match(said, /nothing was run and the work is not checked/)
  assert.match(said, /1 thing this project did before your first change.*kriya verify starter/s)
  assert.doesNotMatch(said, /Step "totals" passes/)
  // Taken from the original, so the break the agent made is caught once the person confirms
  const env = { KRIYA_HOME: home }
  assert.equal((await kriya(["verify", "starter", "use"], dir, env)).code, 0)
  const caught = await kriya(["verify", "starter", "run"], dir, env)
  assert.equal(caught.code, 1)
  assert.match(caught.stdout, /Total: 6[\s\S]*Total: 3/)

  const off = await spikeRun({ dir: repo(SCRIPTS), chat: scripted([{ name: "read", args: { file_path: "total.js" } }, BROKEN, VERIFY]) })
  assert.doesNotMatch(lastResults(off.chats).at(-1), /starter/)
  assert.ok(!existsSync(join(off.home, "starter")))
})

test("H4-01h: a confirmed starter check runs in the session's sandbox, a server included, and says what it is (real DSH)", { timeout: 300_000 }, async () => {
  const server = 'require("node:http").createServer((req, res) => res.end(req.url === "/hi" ? "hello" : "home")).listen(process.env.PORT)\n'
  const dir = repo({ ...SCRIPTS, "server.js": server })
  const home = freshHome()
  assert.equal((await kriya(["verify", "starter"], dir, { KRIYA_HOME: home })).code, 0)
  const use = await kriya(["verify", "starter", "use"], dir, { KRIYA_HOME: home })
  assert.match(use.stdout, /starter check: 2 behaviours/)
  const { run: done, chats } = await spikeRun({ dir, home, chat: scripted([VERIFY, { name: "read", args: { file_path: "server.js" } }, { name: "write", args: { file_path: "server.js", content: server.replace('"hello"', '"goodbye"') } }, VERIFY]) })
  assert.equal(done.code, 0, done.stderr.slice(-800))
  const [first, , , second] = lastResults(chats)
  assert.match(first, /passes.*Session verdict: starter check: 2 behaviours/s)
  assert.doesNotMatch(first, /verified/)
  assert.match(second, /fails.*\/hi of `node server\.js` answered something else.*hello.*goodbye/s)
})
