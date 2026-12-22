import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { test } from "node:test"
import { createContext, runInContext } from "node:vm"

import { memoryRoute } from "../plugins/memory/index.js"
import { missionBoard } from "../plugins/mission/index.js"
import { buildActivitySnapshot, turnError } from "../src/activity-ui.js"
import { addAutomation, applyEntry, AutomationError, listQueue, listRunning, loadAutomations, MAX_QUEUE, overview, pauseAutomation, queueDir, recoverRuns, startRun, stopRun, tick } from "../src/automations.js"
import { confirmAll, confirmMemory, editMemory, listMemory, memorySection, promptNotes, saveMemory } from "../src/memory-local.js"
import { stateOf, taskQueue } from "../src/mission.js"
import { MODE_CATALOG } from "../src/mode-catalog.js"
import { countingProxy, presetsStatus, qualify, QualifyError, readQualified, writeQualified } from "../src/presets.js"
import { listRules, noteFailure } from "../src/rules.js"
import { addWorktree, followChild, removeWorktrees, runSwarm, slots, swarmBoard, trackSwarm, validateParts2 } from "../src/swarm.js"
import { WORK_MODES, workGuidance, workForMessage } from "../src/work.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Peak UI/UX, Automations, Modes and Swarm pass (Kriya-Tavi status.md, 2026-12-22): one regression test per
// fix. Real git worktrees; every child run is a stand-in, so no model is called.

// Never the person's own home, whichever function is called without one
process.env.KRIYA_HOME = freshHome()

const tmp = () => safeRealpath(mkdtempSync(join(tmpdir(), "kriya-peak-")))
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
function repo(files = { "a.js": "a0\n", "b.js": "b0\n", "c.js": "c0\n" }) {
  const root = tmp()
  sh(root, "init", "-q")
  for (const [k, v] of [["core.autocrlf", "false"], ["user.email", "t@example.com"], ["user.name", "t"]]) sh(root, "config", k, v)
  for (const [f, text] of Object.entries(files)) put(root, f, text)
  sh(root, "add", "-A")
  sh(root, "commit", "-qm", "init")
  return root
}
const put = (root, file, text) => (mkdirSync(join(root, file, ".."), { recursive: true }), writeFileSync(join(root, file), text))
const read = (root, file) => readFileSync(join(root, file), "utf8")
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (ok, ms = 15_000) => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out waiting")
    await sleep(10)
  }
}

/* ───────────────────────── Swarm ───────────────────────── */

const V2 = { KRIYA_SWARM2: "on" }
const part = (id, paths, extra = {}) => ({ id, title: `part ${id}`, task: `do ${id}`, paths, ...extra })
const statuses = (result) => result.parts.map((p) => p.status)

test("PEAK-SW-01: a later part starts from the files an earlier one created, and may change them", async () => {
  const root = repo()
  const run = async ({ cwd }) => {
    if (basename(cwd) === "types") put(cwd, "src/types.js", "export const A = 1\n")
    else put(cwd, "src/types.js", `${read(cwd, "src/types.js")}export const B = 2\n`)
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: V2, run, parts: [part("types", ["src"]), part("more", ["src/types.js"], { after: ["types"] })] })
  assert.deepEqual(statuses(result), ["applied", "applied"], JSON.stringify(result))
  assert.equal(read(root, "src/types.js"), "export const A = 1\nexport const B = 2\n")
  assert.equal(sh(root, "diff", "--cached", "--name-only"), "", "the project's index is untouched")
  assert.equal(sh(root, "stash", "list"), "")
})

test("PEAK-SW-02: a second swarm continues on the first one's uncommitted files; a secret-like one and one outside its paths stay out", async () => {
  const root = repo()
  put(root, "src/new.js", "one\n")
  put(root, "src/.env.local", "KEY=x\n")
  put(root, "notes.txt", "mine\n")
  const seen = {}
  const run = async ({ cwd }) => {
    if (basename(cwd) === "x") {
      seen.new = existsSync(join(cwd, "src/new.js"))
      seen.env = existsSync(join(cwd, "src/.env.local"))
      seen.notes = existsSync(join(cwd, "notes.txt"))
      put(cwd, "src/new.js", "one\ntwo\n")
    } else put(cwd, "b.js", "b1\n")
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: V2, run, parts: [part("x", ["src"]), part("y", ["b.js"])] })
  assert.deepEqual(seen, { new: true, env: false, notes: false })
  assert.deepEqual(statuses(result), ["applied", "applied"], JSON.stringify(result))
  assert.equal(read(root, "src/new.js"), "one\ntwo\n")
  assert.equal(result.untracked, 1, "only notes.txt is reported as left out")
})

test("PEAK-SW-03: moving a file in from outside its paths is out of scope; names git would quote work", async () => {
  const root = repo({ "a.js": "a0\n", "lib/old.js": "x\n".repeat(20), "docs/हिंदी नोट.md": "नमस्ते\n" })
  const run = async ({ cwd }) => {
    if (basename(cwd) === "move") {
      put(cwd, "src/new.js", read(cwd, "lib/old.js"))
      rmSync(join(cwd, "lib/old.js"))
    } else put(cwd, "docs/हिंदी नोट.md", "नमस्ते, दुनिया\n")
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: V2, run, parts: [part("move", ["src"]), part("docs", ["docs"])] })
  assert.deepEqual(statuses(result), ["out of scope", "applied"], JSON.stringify(result))
  assert.deepEqual(result.parts[0].outside, ["lib/old.js"])
  assert.ok(existsSync(join(root, "lib/old.js")))
  assert.equal(read(root, "docs/हिंदी नोट.md"), "नमस्ते, दुनिया\n")
})

test("PEAK-SW-04: nothing is applied after Stop, and no part starts", async () => {
  const root = repo()
  const stop = new AbortController()
  const started = []
  const run = async ({ cwd }) => {
    started.push(basename(cwd))
    put(cwd, "a.js", "changed\n")
    stop.abort()
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home: tmp(), env: V2, run, signal: stop.signal, parts: [part("a", ["a.js"]), part("b", ["b.js"], { after: ["a"] })] })
  assert.deepEqual(started, ["a"])
  assert.ok(!statuses(result).includes("applied"), JSON.stringify(result))
  assert.equal(read(root, "a.js"), "a0\n")
})

test("PEAK-SW-05: one part that throws fails alone; the other's work lands and every worktree goes", async () => {
  const root = repo()
  const home = tmp()
  const run = async ({ cwd }) => {
    if (basename(cwd) === "a") throw new Error("spawn failed")
    put(cwd, "b.js", "b1\n")
    return { code: 0, output: "" }
  }
  const result = await runSwarm({ root, home, env: V2, run, parts: [part("a", ["a.js"]), part("b", ["b.js"])] })
  assert.deepEqual(statuses(result), ["failed", "applied"])
  assert.match(result.parts[0].output, /spawn failed/)
  assert.equal(sh(root, "worktree", "list").trim().split("\n").length, 1)
})

test("PEAK-SW-06: parts in order may share a path, through others too; parts that could run at once may not", () => {
  const root = repo()
  const chain = [part("a", ["a.js"]), part("b", ["b.js"], { after: ["a"] }), part("c", ["a.js"], { after: ["b"] })]
  assert.deepEqual(validateParts2(chain, root).waves, [["a"], ["b"], ["c"]])
  assert.throws(() => validateParts2([part("a", ["a.js"]), part("b", ["b.js"]), part("c", ["a.js"], { after: ["b"] })], root), /a\.js/)
})

test("PEAK-SW-07: a part starts as soon as the ones it waits for are applied, not when their whole wave ends", async () => {
  const root = repo({ "a.js": "a0\n", "b.js": "b0\n", "c.js": "c0\n" })
  let release
  const slow = new Promise((go) => (release = go))
  const order = []
  const run = async ({ cwd }) => {
    const id = basename(cwd)
    order.push(id)
    if (id === "b") await slow
    if (id === "c") release()
    put(cwd, `${id}.js`, `${id}1\n`)
    return { code: 0, output: "" }
  }
  // c waits only for a: it must run while b is still going, or b would wait for ever
  const result = await runSwarm({ root, home: tmp(), env: V2, run, parts: [part("a", ["a.js"]), part("b", ["b.js"]), part("c", ["c.js"], { after: ["a"] })] })
  assert.deepEqual(statuses(result), ["applied", "applied", "applied"])
  assert.equal(order.at(-1), "c")
})

test("PEAK-SW-08: a child that ignores the request to stop is killed, at its time limit or on Stop", async () => {
  const stubborn = () => spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); console.log('up'); setInterval(()=>{},1000)"], { stdio: ["ignore", "pipe", "pipe"] })
  const up = (child) => new Promise((done) => child.stdout.once("data", done))
  const late = stubborn()
  await up(late)
  const timed = await followChild(late, { ms: 50, graceMs: 100 })
  assert.equal(timed.stopped, true)
  assert.equal(timed.timedOut, true)
  const stop = new AbortController()
  const other = stubborn()
  await up(other)
  const going = followChild(other, { ms: 60_000, signal: stop.signal, graceMs: 100 })
  stop.abort()
  const stopped = await going
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.timedOut, undefined)
  await until(() => late.exitCode !== null || late.signalCode !== null)
  await until(() => other.exitCode !== null || other.signalCode !== null)
})

test("PEAK-SW-09: slots hold their limit, and many worktrees at once in one repository all start", async () => {
  const take = slots(2)
  let now = 0
  let most = 0
  await Promise.all(Array.from({ length: 6 }, () => take(async () => ((most = Math.max(most, ++now)), await sleep(5), now--))))
  assert.equal(most, 2)
  const root = repo()
  const dir = tmp()
  const head = sh(root, "rev-parse", "HEAD").trim()
  const trees = Array.from({ length: 6 }, (_, i) => join(dir, `t${i}`))
  await Promise.all(trees.map((t) => addWorktree(root, t, head)))
  assert.ok(trees.every((t) => existsSync(join(t, "a.js"))))
  await removeWorktrees(root, trees, dir)
  assert.equal(sh(root, "worktree", "list").trim().split("\n").length, 1)
})

test("PEAK-SW-10: the Activity bar names each part, and a turn whose parts didn't land doesn't just say Done", () => {
  let t = 1000
  const on = trackSwarm("s-parts", [{ title: "Types" }, { title: "Docs" }], () => t)
  on(0, "running")
  t = 3000
  on(0, "applied")
  on(1, "running")
  on(1, "conflict")
  const state = { turnStartedAt: 500, turnEndedAt: 4000, endReason: "done", activities: [{ id: "x", status: "done", label: "Built 2 parts", startedAt: 900 }] }
  const snap = buildActivitySnapshot("s-parts", state, { swarm: swarmBoard("s-parts"), now: 9000 })
  assert.deepEqual(snap.subagents.map((s) => [s.label, s.status, s.word]), [["Types", "done", "applied"], ["Docs", "error", "conflict"]])
  assert.equal(snap.subagents[0].elapsedMs, 2000)
  assert.equal(snap.label, "Finished · 1 of 2 parts applied")
  // The next turn's bar doesn't show the last turn's parts
  assert.equal(buildActivitySnapshot("s-parts", { ...state, turnStartedAt: 5000 }, { swarm: swarmBoard("s-parts") }).subagents.length, 0)
})

/* ───────────────────────── Activity ───────────────────────── */

test("PEAK-ACT-01: a turn that ended with an error says why; one that recovered from a failed tool is done", () => {
  const failed = [{ id: "x", status: "error", label: "Ran a command", startedAt: 10 }]
  const error = buildActivitySnapshot("s", { turnStartedAt: 1, turnEndedAt: 20, endReason: "error", endError: "busy (500)", activities: failed }, {})
  assert.equal(error.status, "failed")
  assert.equal(error.attention.detail, "busy (500)")
  assert.equal(buildActivitySnapshot("s", { turnStartedAt: 1, turnEndedAt: 20, endReason: "done", activities: failed }, {}).status, "done")
})

test("PEAK-ACT-02: a session at rest after a restart shows no clock; a running one does", () => {
  const plan = { planRows: [{ n: 1, title: "Read", status: "fail" }] }
  assert.equal(buildActivitySnapshot("s", { startedAt: 1000 }, { ...plan, now: 90_000 }).elapsedMs, 0)
  assert.equal(buildActivitySnapshot("s", { startedAt: 1000, turnStartedAt: 80_000, running: true }, { ...plan, now: 90_000 }).elapsedMs, 10_000)
})

test("PEAK-ACT-03: a model server's JSON error reads as a sentence; anything else is left as it is", () => {
  assert.equal(turnError('500: {"message":"scripted failure"}'), "scripted failure (500)")
  assert.equal(turnError('429 {"error":{"message":"slow down"}}'), "slow down (429)")
  assert.equal(turnError('400: {"error":"bad model"}'), "bad model (400)")
  for (const same of ["plain text", '500: {"code":7}', "500: {broken", undefined]) assert.equal(turnError(same), same)
})

/* ───────────────────────── Automations ───────────────────────── */

const ON = { KRIYA_AUTOMATIONS: "on", KRIYA_STANDALONE: "on" }
const def = (project, extra = {}) => ({ project, schedule: "daily 09:00", mode: "read", prompt: "Review the code.", ...extra })
/** Runs that wait until the test lets them go */
function held() {
  const going = new Map()
  const run = ({ def: d, cwd, signal }) =>
    new Promise((done) => {
      going.set(d.id, { cwd, end: (code = 0) => done({ code, output: "said" }) })
      signal?.addEventListener("abort", () => done({ code: 1, output: "", stopped: true }))
    })
  return { going, run }
}

test("PEAK-AUTO-01: two projects run side by side, one project one at a time; the same automation is refused while it runs", async () => {
  const home = freshHome()
  const [one, two] = [repo(), repo()]
  const [a, b, c] = [["a", one], ["b", one], ["c", two]].map(([id, dir]) => addAutomation(def(dir, { id }), home))
  const { going, run } = held()
  const runs = [a, b, c].map((d) => startRun(d, { home, env: ON, run }))
  await until(() => going.size === 2)
  assert.deepEqual([...going.keys()].sort(), ["a", "c"])
  assert.deepEqual(listRunning(home).map((r) => [r.id, Boolean(r.started)]).sort(), [["a", true], ["b", false], ["c", true]])
  assert.throws(() => startRun(a, { home, env: ON, run }), (e) => e instanceof AutomationError && /already running/.test(e.message))
  going.get("a").end()
  await until(() => going.has("b"))
  going.get("b").end()
  going.get("c").end()
  await Promise.all(runs)
  assert.equal(listRunning(home).length, 0)
  assert.equal(listQueue(home).length, 3)
})

test("PEAK-AUTO-02: a paused automation is never due, and what it missed doesn't run when it resumes", async () => {
  const home = freshHome()
  const d = addAutomation(def(repo(), { id: "night", created: "2026-12-01T00:00:00.000Z" }), home)
  const run = async () => ({ code: 0, output: "" })
  const at = (day, hour) => () => new Date(2026, 11, day, hour)
  pauseAutomation(d.id, true, home)
  assert.equal(loadAutomations(home).automations[0].paused, true)
  assert.equal((await tick({ home, env: ON, now: at(10, 12), run })).length, 0)
  pauseAutomation(d.id, false, home, at(10, 12)())
  assert.equal((await tick({ home, env: ON, now: at(10, 13), run })).length, 0, "the 9:00 it missed stays missed")
  assert.equal((await tick({ home, env: ON, now: at(11, 10), run })).length, 1)
  assert.throws(() => pauseAutomation("nope", true, home), /no automation/)
})

test("PEAK-AUTO-03: Stop ends a run and its entry says so; a run that couldn't start is on the page too", async () => {
  const home = freshHome()
  const d = addAutomation(def(repo(), { id: "a" }), home)
  const { going, run } = held()
  const running = startRun(d, { home, env: ON, run })
  await until(() => going.has("a"))
  stopRun("a", home)
  assert.equal((await running).verdict, "stopped")
  assert.throws(() => stopRun("a", home), /isn't running/)
  const plain = addAutomation(def(tmp(), { id: "nogit" }), home)
  const entry = await startRun(plain, { home, env: ON, run })
  assert.equal(entry.status, "couldn't run")
  assert.match(entry.report, /git repository/)
  assert.deepEqual(overview(home).queue.map((e) => e.status).sort(), ["couldn't run", "nothing to apply"])
})

test("PEAK-AUTO-04: a run cut short by a crash becomes a failed entry once; one alive in another window is left alone", async () => {
  const home = freshHome()
  const dir = join(home, "automations", "running")
  mkdirSync(dir, { recursive: true })
  const gone = spawn(process.execPath, ["-e", ""], { stdio: "ignore" })
  await new Promise((done) => gone.on("exit", done))
  const mark = (id, pid) => writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, name: id, project: tmp(), mode: "read", occurrence: new Date().toISOString(), pid, started: new Date().toISOString() }))
  mark("dead", gone.pid)
  mark("live", process.pid)
  await recoverRuns(home)
  await recoverRuns(home)
  assert.deepEqual(listQueue(home).map((e) => [e.automation, e.status]), [["dead", "couldn't run"]])
  assert.deepEqual(readdirSync(dir), ["live.json"])
})

test("PEAK-AUTO-05: the queue's limit drops settled entries first; a change that waits for the person stays", async () => {
  const home = freshHome()
  mkdirSync(queueDir(home), { recursive: true })
  const entry = (i, status) => writeFileSync(join(queueDir(home), `e-${i}.json`), JSON.stringify({ id: `e-${i}`, status, at: new Date(2026, 0, 1, 0, i).toISOString() }))
  entry(0, "review")
  for (let i = 1; i <= MAX_QUEUE; i++) entry(i, "nothing to apply")
  const d = addAutomation(def(repo(), { id: "a" }), home)
  await startRun(d, { home, env: ON, run: async () => ({ code: 0, output: "" }) })
  const left = listQueue(home)
  assert.equal(left.length, MAX_QUEUE)
  assert.ok(left.some((e) => e.id === "e-0"), "the oldest entry still waits for its review")
  assert.ok(!left.some((e) => e.id === "e-1"))
})

test("PEAK-AUTO-06: two clicks on Apply make one branch and one commit; a branch of that name already there is never deleted", async () => {
  const home = freshHome()
  const root = repo()
  const d = addAutomation(def(root, { id: "a", mode: "ask" }), home)
  const run = async ({ cwd }) => (put(cwd, "a.js", "a1\n"), { code: 0, output: "" })
  const { id } = await startRun(d, { home, env: ON, run })
  const both = await Promise.allSettled([applyEntry(id, { home }), applyEntry(id, { home })])
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"])
  assert.equal(sh(root, "rev-list", "--count", `HEAD..kriya/auto-${id}`).trim(), "1")
  const next = await startRun(d, { home, env: ON, run })
  sh(root, "branch", `kriya/auto-${next.id}`)
  await assert.rejects(applyEntry(next.id, { home }), AutomationError)
  assert.match(sh(root, "branch", "--list", `kriya/auto-${next.id}`), /kriya\/auto-/)
  assert.equal(listQueue(home).find((e) => e.id === next.id).status, "review", "still there to apply")
})

/* ───────────────────────── Run board ───────────────────────── */

const agent = (session, cwd) => ({ id: `a-${session}`, session: { id: session, header: { cwd } }, options: { model: "balanced" } })

test("PEAK-RB-01: a question is waiting while DSH's waterfall is open, and a cut-short turn says why until the next one", async () => {
  const board = missionBoard({ home: freshHome() })
  const lead = agent("s1", tmp())
  board.created({ agent: lead })
  let answer
  const asked = board.question(lead, () => new Promise((go) => (answer = go)))
  assert.equal(board.view()[0].state, "waiting for you")
  answer("yes")
  assert.equal(await asked, "yes")
  assert.equal(board.view()[0].state, "idle")
  await assert.rejects(board.question(lead, async () => Promise.reject(new Error("closed"))), /closed/)
  assert.equal(board.view()[0].state, "idle", "a question that fails doesn't wait for ever")
  board.event({ id: "s1" }, { type: "turn/end", data: { reason: { kind: "error", error: { message: '500: {"message":"no such model"}' } } } })
  assert.deepEqual([board.view()[0].state, board.view()[0].error], ["failed", "no such model (500)"])
  board.event({ id: "s1" }, { type: "turn/start" })
  assert.equal(board.view()[0].error, null)
  assert.equal(stateOf({ status: "running", error: "old" }), "running")
})

test("PEAK-RB-02: the clock is the latest work's, and stops with it; a session only opened isn't on the board", () => {
  let t = 0
  const board = missionBoard({ now: () => t, home: freshHome() })
  const lead = agent("s1", tmp())
  board.created({ agent: lead })
  assert.equal(board.view()[0].ran, false)
  t = 100_000
  board.status({ agent: lead, status: "running" })
  t = 105_000
  assert.equal(board.view()[0].elapsed, 5000)
  board.status({ agent: lead, status: "idle" })
  t = 900_000
  assert.equal(board.view()[0].elapsed, 5000)
})

test("PEAK-RB-03: a queued task that couldn't start waits with its reason until Try again", () => {
  const queue = taskQueue()
  const { id } = queue.add({ prompt: "one", project: "p" })
  const task = queue.claim(id)
  const back = queue.putBack(task, "DSH refused it")
  assert.equal(queue.next(true), null, "it never starts by itself")
  assert.equal(queue.list()[0].error, "DSH refused it")
  assert.equal(queue.retry(back.id), true)
  assert.equal(queue.next(true).id, back.id)
  assert.equal(queue.retry("nope"), false)
})

/* ───────────────────────── Memory ───────────────────────── */

test("PEAK-MEM-01: an edit keeps the note's place, trust and confirmation, and passes the same checks as a save", () => {
  const home = freshHome()
  const cwd = tmp()
  saveMemory({ cwd, home, content: "Amounts are in paise." })
  saveMemory({ cwd, home, content: "From a web page.", untrusted: true })
  const [web, paise] = listMemory(cwd, home)
  confirmMemory(cwd, paise.n, home)
  editMemory(cwd, paise.n, "Amounts are integers in paise.", home)
  editMemory(cwd, web.n, "Still from a web page.", home)
  const [w, p] = listMemory(cwd, home)
  assert.deepEqual([p.id, p.content, p.confirmed], [paise.id, "Amounts are integers in paise.", true])
  assert.deepEqual([w.id, w.untrusted, w.confirmed], [web.id, true, false], "editing never makes a note trusted")
  assert.throws(() => editMemory(cwd, p.n, "card 4111 1111 1111 1111", home))
  assert.throws(() => editMemory(cwd, p.n, "  ", home))
  assert.equal(listMemory(cwd, home).find((e) => e.id === p.id).content, "Amounts are integers in paise.")
})

test("PEAK-MEM-02: confirming in bulk takes only the notes that were on the page, and never an untrusted one", async () => {
  const home = freshHome()
  const cwd = tmp()
  for (const content of ["First note.", "Second note."]) saveMemory({ cwd, home, content })
  saveMemory({ cwd, home, content: "Read on a page.", untrusted: true })
  const shown = listMemory(cwd, home).filter((e) => e.content !== "Second note.").map((e) => e.id)
  assert.deepEqual(confirmAll(cwd, home, shown).map((e) => e.content), ["First note."])
  assert.deepEqual(listMemory(cwd, home).filter((e) => e.confirmed).map((e) => e.content), ["First note."])
})

test("PEAK-MEM-03: one long note doesn't keep shorter ones after it out of the prompt", () => {
  const home = freshHome()
  const cwd = tmp()
  const long = (c) => `${c} `.repeat(480).trim()
  for (const content of ["Short one.", long("क"), long("b"), long("c")]) saveMemory({ cwd, home, content })
  confirmAll(cwd, home)
  const notes = promptNotes(cwd, home)
  assert.ok(notes.some((e) => e.content === "Short one."), "the short, older note still fits")
  assert.ok(notes.length < 4)
  assert.ok(memorySection(cwd, home).length <= 2100)
  assert.match(memorySection(cwd, home), new RegExp(`confirmed \\(${notes.length}\\)`))
})

test("PEAK-MEM-04: the page's rule buttons act on the rule they show, not on its place in a list that may have moved", async () => {
  const cwd = tmp()
  for (const command of ["npm test", "npm run lint"]) for (let i = 0; i < 2; i++) noteFailure(cwd, command, { kind: "type", excerpt: `TS2322 in ${command}` })
  const [first, second] = listRules(cwd).proposed
  assert.ok(second, "two rules wait")
  const route = memoryRoute({ projects: () => [{ id: "p", title: "p", directory: cwd }] })
  const post = (body) => route(new Request("http://x/api/kriya.memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "p", ...body }) }))
  // Two clicks on the first row: the second must not take the rule that moved up into its place
  assert.equal((await post({ action: "rule-dismiss", rule: first })).status, 200)
  assert.equal((await post({ action: "rule-dismiss", rule: first })).status, 400)
  assert.deepEqual(listRules(cwd).proposed, [second])
  assert.equal((await post({ action: "rule-confirm", rule: second })).status, 200)
  assert.deepEqual(listRules(cwd).confirmed, [second])
})

/* ───────────────────────── Presets and modes ───────────────────────── */

test("PEAK-PRE-01: a qualification the model never answered records nothing and keeps an earlier pass", async () => {
  const home = freshHome()
  writeQualified("m", { qualified: true, ptc: { right: 12, requests: 20 }, standard: { right: 12, requests: 40 } }, home)
  await assert.rejects(qualify({ model: "m", dir: "/x", runTask: async () => ({ answer: "", requests: 1, tools: [], error: "the model server answered 404" }) }), (e) => e instanceof QualifyError && /404/.test(e.message))
  assert.deepEqual(Object.keys(readQualified(home)), ["m"])
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith("presets")), ["presets.json"], "no half-written file")
})

test("PEAK-PRE-02: the counting proxy tells an answer from a refusal and from a server that isn't there", async () => {
  let status = 404
  const server = createServer((req, res) => (req.resume(), res.writeHead(status, { "content-type": "application/json" }).end("{}")))
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  const proxy = await countingProxy(`http://127.0.0.1:${server.address().port}/v1`)
  const chat = () => fetch(`${proxy.url}/chat/completions`, { method: "POST", body: "{}" }).then((r) => r.text())
  try {
    await chat()
    assert.deepEqual([proxy.stats.requests, proxy.stats.answered, proxy.stats.problem], [1, 0, "the model server answered 404"])
    status = 200
    await chat()
    assert.equal(proxy.stats.answered, 1)
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
    await chat()
    assert.match(proxy.stats.problem, /didn't answer/)
  } finally {
    await proxy.close()
  }
})

test("PEAK-PRE-03: `kriya presets` says what starts now, when to pick each and why Turbo is or isn't offered", () => {
  const home = freshHome()
  const off = presetsStatus({ env: {}, home })
  assert.match(off, /off here/)
  assert.match(off, /isn't offered yet: no local model has passed/)
  writeQualified("qwen-local", { qualified: true, ptc: {}, standard: {} }, home)
  const on = presetsStatus({ env: { KRIYA_PRESETS: "on" }, home })
  assert.match(on, /New sessions start with Kriya Standard/)
  assert.match(on, /offered in Standalone for: qwen-local/)
  assert.match(on, /Kriya Turbo +For work that reads a lot/)
})

test("PEAK-MODE-01: complex modes split big work into checked steps; Swarm v2 may order its parts; the six modes' own text is unchanged", () => {
  assert.match(MODE_CATALOG.refactor.guidance, /kriya_plan[\s\S]*never build on a failing check/)
  assert.match(MODE_CATALOG.migrate.guidance, /one breaking change[\s\S]*kriya_milestones/)
  assert.match(MODE_CATALOG.security.guidance, /name the path/)
  assert.match(MODE_CATALOG.frontend.guidance, /loading, empty, error/)
  const lead = {}
  const base = { KRIYA_WORK_MODES: "on", KRIYA_WORK: "swarm" }
  workForMessage(lead, "split it", base)
  assert.equal(workGuidance(lead, base), WORK_MODES.swarm.guidance)
  assert.match(workGuidance(lead, { ...base, KRIYA_SWARM2: "on" }), /names it in after/)
})

/* ───────────────────────── Client halves ───────────────────────── */

const clients = readdirSync(join(ROOT, "plugins")).filter((p) => p !== "edit" && existsSync(join(ROOT, "plugins", p, "client.js")))
const source = (plugin) => readFileSync(join(ROOT, "plugins", plugin, "client.js"), "utf8")
/** A client module's exports, with React as plain objects: `h(type, props, …children)` */
function load(plugin) {
  let made
  const react = { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }), Fragment: "fragment" }
  for (const hook of ["useState", "useEffect", "useRef", "useCallback", "useMemo", "useLayoutEffect", "useReducer", "useSyncExternalStore", "useId"]) react[hook] = () => undefined
  const element = () => ({ dataset: {}, remove() {}, setAttribute() {} })
  const sandbox = { window: { __ModuleLoader__: { load: (mod) => (made = mod.factory((id) => (id === "react" ? react : {}))) } }, document: { createElement: element, head: { appendChild() {}, append() {} } }, console, URLSearchParams, setTimeout, clearTimeout, setInterval, clearInterval }
  sandbox.globalThis = sandbox
  runInContext(source(plugin), createContext(sandbox))
  return made
}
/** What a plugin registers in the app's slots */
function registered(plugin) {
  const out = []
  const slots = { inject: (_, make) => make(), register: (entry, component) => (out.push({ ...entry, component }), () => {}) }
  const anything = new Proxy(() => anything, { get: () => anything })
  const ctx = new Proxy({ slots, effect: (fn) => fn() }, { get: (own, key) => own[key] ?? anything })
  load(plugin).apply(ctx)
  return out
}

test("PEAK-UI-01: the right-hand tabs start afresh for each session, so none shows another session's data", () => {
  for (const plugin of ["overview", "changes", "progress", "agents", "side", "cockpit"]) {
    const tab = registered(plugin).find((e) => e.name === "sidebar.right.pane.tab")
    assert.ok(tab, plugin)
    const [a, b] = ["s1", "s2"].map((sessionId) => tab.component({ sessionId }))
    assert.deepEqual([a.props.key, b.props.key], ["s1", "s2"], plugin)
  }
})

test("PEAK-UI-02: Memory search finds every word in any order, in Indic scripts and whatever the joiners or case", () => {
  const { matches } = load("memory")
  const note = { content: "Refund रिफंड की राशि paise में रखें" }
  for (const q of ["", "रिफंड", "PAISE refund", "राशि रिफंड", "रि\u200dफंड"]) assert.equal(matches(note, q), true, q)
  assert.equal(matches(note, "refund dollars"), false)
})

test("PEAK-UI-03: the graph draws only the arrows that matter and marks the longest chain that still has work", () => {
  const { layers, direct, longest } = load("graph")
  const edges = [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 1, to: 3 }]
  assert.deepEqual(direct(edges).map((e) => `${e.from}>${e.to}`), ["1>2", "2>3"])
  const steps = [
    { n: 1, status: "pass", after: [] },
    { n: 2, status: "pass", after: [1] },
    { n: 3, status: "fail", after: [1] },
    { n: 4, status: "todo", after: [2, 3] },
  ]
  const laid = layers(steps)
  assert.deepEqual([...longest(steps, laid)], [1, 3, 4])
  assert.equal(layers([]).height, 56)
})

test("PEAK-UI-04: Automations' words: schedule, day and outcome", () => {
  const { outcome, when } = load("automations")
  const now = new Date(2026, 11, 22, 12)
  assert.match(when(new Date(2026, 11, 22, 9).toISOString(), now), /^today, /)
  assert.match(when(new Date(2026, 11, 23, 9).toISOString(), now), /^tomorrow, /)
  assert.match(when(new Date(2026, 11, 21, 23).toISOString(), now), /^yesterday, /)
  assert.deepEqual([...outcome({ status: "couldn't run", verdict: "failed" })], ["bad", "Couldn't run"])
  assert.deepEqual([...outcome({ status: "review", verdict: "stopped: budget" })], ["wait", "Waiting for you"])
  assert.deepEqual([...outcome({ status: "nothing to apply", verdict: "finished" })], ["ok", "Finished, no changes"])
})

test("PEAK-UI-05: a plugin styles only its own class names, and every Kriya page's red and green text uses the readable mix", () => {
  const owner = new Map()
  const shared = new Set(["kh-page"])
  for (const plugin of clients.filter((p) => p !== "brand")) {
    const css = [...source(plugin).matchAll(/`([^`]*\{[^`]*)`/g)].map((m) => m[1]).join("\n")
    // A selector's first class on a line that opens a rule is a name this sheet defines
    for (const [, name] of css.matchAll(/^\.(kh-[a-z0-9]+)(?=-| \{|[.:[,])/gm)) {
      if (shared.has(name)) continue
      const by = owner.get(name) ?? owner.set(name, plugin).get(name)
      assert.equal(by, plugin, `.${name}-* is defined by both ${by} and ${plugin}`)
    }
    assert.doesNotMatch(css, /(?<![-\w])color: var\(--dsw-alias-state-(error|success)-primary\)/, `${plugin}: under 4.5:1 on the light canvas`)
  }
})
