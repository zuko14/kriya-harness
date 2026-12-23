import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

import { jobsCommand } from "../plugins/long-jobs/index.js"
import { HARD_MAX_MS, identity, jobLog, jobsNotice, lifetime, listJobs, planJob, processes, showJob, startJob, stopJob } from "../src/kept-jobs.js"
import { GUIDANCE, keepsJob } from "../src/long-jobs.js"
import { safeRealpath } from "../src/skill-switches.js"
import { freshHome, ROOT } from "./helpers.js"

// Harness 4.0 H4-15: a job the person keeps running after the window closes, on the real sandbox with a real runner.

const POSIX = { skip: process.platform === "win32" && "kept jobs aren't offered on Windows", timeout: 90_000 }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(what, ok, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (ok()) return
  assert.fail(`waited too long for: ${what}`)
}
const cli = (cwd, args, env = {}) => spawnSync(process.execPath, [join(ROOT, "bin", "kriya.js"), ...args], { cwd, encoding: "utf8", env: { ...process.env, KRIYA_AGENT_SHELL: "", ...env } })
function project(files = {}) {
  const dir = safeRealpath(mkdtempSync(join(tmpdir(), "kriya-kept-")))
  mkdirSync(join(dir, ".git"))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return dir
}
/** The job's processes as this computer sees them, by the project's name in their command line: on Linux the job counts its own pids */
const mine = (dir, what = "") =>
  spawnSync("ps", ["-axww", "-o", "pid=,stat=,args="], { encoding: "utf8", maxBuffer: 1 << 24 })
    .stdout.split("\n")
    .flatMap((l) => (l.includes(basename(dir)) && l.includes(what) && !/^\s*\d+\s+Z/.test(l) ? [Number(l.trim().split(/\s+/)[0])] : []))
const tree = (dir) => `node tree.mjs '${join(ROOT, `.escaped-${basename(dir)}`)}'`
const alive = (pid) => processes().has(pid)
/** A runner with limits the command line doesn't offer */
async function runner(home, dir, more) {
  const job = { ...planJob({ cwd: dir, command: "sleep 60", max: "1m" }, { home }), ...more, startedAt: Date.now() }
  const at = join(home, "jobs", job.id)
  mkdirSync(at, { recursive: true })
  writeFileSync(join(at, "job.json"), JSON.stringify(job))
  spawn(process.execPath, [join(ROOT, "src", "kept-job-runner.js"), at], { detached: true, stdio: "ignore" }).unref()
  await until("the runner", () => existsSync(join(at, "state.json")))
  return job.id
}

// A tree: a child, and one that leaves the group and the session
const SLEEPER = `const sleeper = (name, more) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", basename(process.cwd()) + "-" + name], { stdio: "ignore", ...more })`
const TREE = `import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
import { basename } from "node:path"
${SLEEPER}
sleeper("stay")
sleeper("leave", { detached: true }).unref()
try { writeFileSync(process.argv[2], "x"); console.log("ESCAPED") } catch (error) { console.log("refused outside: " + error.code) }
console.log("secrets: " + Object.keys(process.env).filter((n) => /SECRET|TOKEN|KRIYA_HOME/.test(n)).length)
console.log("step 1/9 loss: 0.5")
setInterval(() => {}, 1000)
`
// One whose parent ends first: nothing links it to the job any more
const ORPHAN = `import { spawn } from "node:child_process"
import { basename } from "node:path"
${SLEEPER}
sleeper("orphan", { detached: true }).unref()
setTimeout(() => process.exit(0), 2500)
`

/** A test that fails half way leaves nothing running */
const endsAll = (t, more = () => {}) => t.after(async () => (more(), await Promise.all(listJobs().map((j) => stopJob(j.id).catch(() => undefined)))))

test("H4-15a: started by a session that is killed, the job goes on, held to its folder; any terminal lists, reads and stops all of it", POSIX, async (t) => {
  const home = freshHome()
  const dir = project({ "tree.mjs": TREE })
  // The session: starts the job, then is killed with its whole group, as a closed window does
  const session = spawn(process.execPath, ["--input-type=module", "-e", `const { startJob } = await import(${JSON.stringify(pathToFileURL(join(ROOT, "src", "kept-jobs.js")).href)}); const j = await startJob({ cwd: process.cwd(), command: ${JSON.stringify(tree(dir))}, max: "1h" }); console.log(j.id); setInterval(() => {}, 1000)`], { cwd: dir, detached: true, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, MY_SECRET: "x", GITHUB_TOKEN: "x" } })
  endsAll(t, () => {
    try {
      process.kill(-session.pid, "SIGKILL")
    } catch {
      // Gone, as it should be
    }
  })
  const id = await new Promise((done) => session.stdout.once("data", (d) => done(String(d).trim())))
  await until("the tree", () => mine(dir, "-leave").length && mine(dir, "-stay").length)
  process.kill(-session.pid, "SIGKILL")
  await until("the session's end", () => !alive(session.pid))
  await wait(1500)

  const job = showJob(id)
  assert.deepEqual([job.running, job.enforcement], [true, "full"])
  for (const what of ["node tree.mjs", "-stay", "-leave"]) assert.ok(mine(dir, what).length, `${what} goes on`)
  const listed = cli(tmpdir(), ["jobs"])
  assert.match(listed.stdout, new RegExp(`${id}  running, for \\d+s, at most 59m`))
  assert.match(jobsNotice(dir), new RegExp(id))
  assert.equal(jobsNotice(project()), undefined, "another project's start doesn't mention it")
  const log = jobLog(id)
  assert.match(log, /refused outside: E(PERM|ACCES|ROFS)/)
  assert.match(log, /secrets: 0/)
  assert.ok(!existsSync(join(ROOT, `.escaped-${basename(dir)}`)))
  assert.match((await jobsCommand(` logs ${id}`)).text, /loss: 0\.5/)

  // From a session's own shell: seen, never stopped
  const refused = cli(dir, ["jobs", "stop", id], { KRIYA_AGENT_SHELL: "1" })
  assert.equal(refused.status, 1)
  assert.match(refused.stdout, /yours alone/)
  assert.ok(mine(dir, "-stay").length)

  const stopped = cli(tmpdir(), ["jobs", "stop", id])
  assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr)
  assert.match(stopped.stdout, /ended: stopped by you/)
  assert.deepEqual(mine(dir), [])
  const { runner: r } = JSON.parse(readFileSync(join(home, "jobs", id, "state.json"), "utf8"))
  await until("the runner's end", () => !alive(r.pid), 3000)
  assert.equal(cli(dir, ["jobs", "forget", id]).status, 0)
  assert.deepEqual(listJobs(), [])
})

test("H4-15h: a job has its own temp folder and can write there, also where the sandbox has a /tmp of its own", POSIX, async (t) => {
  const home = freshHome()
  endsAll(t)
  const id = await runner(home, project({}), { command: 'echo kept > "$TMPDIR/x" && cat "$TMPDIR/x"', maxMs: 60_000 })
  await until("its end", () => !showJob(id).running)
  assert.match(showJob(id).says, /exit code 0/, readFileSync(join(home, "jobs", id, "output.log"), "utf8"))
})

test("H4-15b: a job ends at its time limit and at its disk limit, with all it started", POSIX, async (t) => {
  const home = freshHome()
  endsAll(t)
  const dir = project({ "tree.mjs": TREE, "orphan.mjs": ORPHAN, "fill.mjs": 'import { appendFileSync } from "node:fs"\nsetInterval(() => appendFileSync("big", Buffer.alloc(4 * 1024 * 1024)), 200)\n' })
  const timed = await runner(home, dir, { command: tree(dir), maxMs: 5000 })
  await until("the tree", () => mine(dir, "-leave").length)
  await until("the time limit", () => !showJob(timed).running)
  assert.match(showJob(timed).says, /stopped at its time limit/)
  assert.deepEqual(mine(dir), [])
  const orphaned = await runner(home, dir, { command: `node orphan.mjs; sleep 60 # ${basename(dir)}`, maxMs: 60_000 })
  await until("the orphan", () => mine(dir, "-orphan").length)
  // Its parent ends after 2.5 s
  await wait(4000)
  await stopJob(orphaned)
  assert.deepEqual(mine(dir), [])
  const full = await runner(home, dir, { command: "node fill.mjs", diskBytes: 8 * 1024 * 1024 })
  await until("the disk limit", () => !showJob(full).running)
  assert.match(showJob(full).says, /disk limit \(the folder grew by/)
})

test("H4-15c: if the runner is killed the job ends with it, and it is said to have ended, never to run", POSIX, async (t) => {
  const home = freshHome()
  endsAll(t)
  const dir = project({ "tree.mjs": TREE })
  const { id } = await startJob({ cwd: dir, command: tree(dir), max: "5m" })
  await until("the tree seen by the runner", () => showJob(id).left.some((p) => mine(dir, "-leave").includes(p.pid)))
  const { runner: r } = JSON.parse(readFileSync(join(home, "jobs", id, "state.json"), "utf8"))
  process.kill(r.pid, "SIGKILL")
  await until("its group", () => !mine(dir, "node tree.mjs").length && !mine(dir, "-stay").length, 5000)
  const job = showJob(id)
  assert.equal(job.running, false)
  assert.match(job.says, /its runner is gone/)
  // The one that left the group may outlive the runner (not where the sandbox has its own processes): it is named, and stop ends it
  if (mine(dir, "-leave").length) {
    assert.match(cli(dir, ["jobs"]).stdout, /still there: kriya jobs stop/)
    await stopJob(id)
  }
  assert.deepEqual(mine(dir), [])
})

test("H4-15d: after a restart a pid may be another program's: the job is ended, and that program is never touched", POSIX, async () => {
  const home = freshHome()
  const dir = project()
  const bystander = spawn("sleep", ["60"], { stdio: "ignore" })
  try {
    const { startedAt: _, ...job } = { ...planJob({ cwd: dir, command: "npm run train", max: "6h" }, { home }) }
    mkdirSync(join(home, "jobs", job.id), { recursive: true })
    writeFileSync(join(home, "jobs", job.id, "job.json"), JSON.stringify({ ...job, startedAt: Date.now() - 60_000 }))
    const state = (start) => writeFileSync(join(home, "jobs", job.id, "state.json"), JSON.stringify({ runner: { pid: bystander.pid, start }, procs: [{ pid: bystander.pid, start }], beat: Date.now() - 30_000 }))
    state("Mon Jan  1 00:00:00 2024")
    const seen = showJob(job.id)
    assert.deepEqual([seen.running, seen.left], [false, []])
    assert.match(cli(dir, ["jobs"]).stdout, /ended: its runner is gone \(the computer restarted/)
    assert.match(jobLog(job.id), /\[status: killed, its runner is gone/)
    await assert.rejects(stopJob(job.id), /isn't running/)
    assert.ok(alive(bystander.pid))
    // The same check says "running" only for the very same process
    state(identity(bystander.pid))
    assert.equal(showJob(job.id).running, true)
  } finally {
    bystander.kill("SIGKILL")
  }
})

test("H4-15e: a job that ends by itself keeps its exit code; one that can't be held never starts", POSIX, async () => {
  const home = freshHome()
  const dir = project()
  const { id } = await startJob({ cwd: dir, command: "echo 'API_KEY=Zx9QpLw72mNvBt41'; echo broken >&2; exit 3", max: "1m" })
  await until("its end", () => !showJob(id).running)
  assert.match(showJob(id).says, /failed, exit code 3/)
  assert.match(jobLog(id), /broken[\s\S]*\[status: failed, exit code: 3\]/)
  assert.doesNotMatch(jobLog(id), /Zx9QpLw72mNvBt41/)
  assert.deepEqual(readdirSync(join(home, "jobs")), [id])
})

test("H4-15f: only the person starts one, with an end, in a project, and not on Windows", () => {
  const home = freshHome()
  const dir = project()
  const plan = (more, options) => () => planJob({ cwd: dir, command: "npm run train", max: "6h", ...more }, { home, platform: "darwin", ...options })
  assert.equal(plan()().maxMs, 6 * 3_600_000)
  for (const max of [undefined, "", "0m", "forever", "6"]) assert.throws(plan({ max }), /always has an end/)
  assert.throws(plan({ max: "73h" }), /1m to 72h/)
  assert.equal(lifetime("72h"), HARD_MAX_MS)
  assert.throws(plan({ command: "nohup npm start" }), /nohup/)
  assert.throws(plan({ command: "npm start &" }), /trailing &/)
  assert.throws(plan({ command: "systemd-run npm start" }), /outside the sandbox/)
  assert.throws(plan({ command: "a\nb" }), /one line/)
  assert.throws(plan({ disk: "-1" }), /GB/)
  assert.throws(plan({ cwd: homedir() }), /too wide/)
  assert.throws(plan({}, { platform: "win32" }), /aren't offered on Windows/)
  for (const action of ["start", "stop", "forget"]) {
    const r = cli(dir, ["jobs", action, "--max", "1h", "npm test"], { KRIYA_AGENT_SHELL: "1" })
    assert.equal(r.status, 1)
    assert.match(r.stdout, /yours alone/)
  }
  assert.ok(!existsSync(join(home, "jobs")))
  // Also with the marker of a session's shell taken away
  for (const c of ['KRIYA_AGENT_SHELL= kriya jobs start --max 1h "x"', "npx kriya jobs stop j123456", "node bin/kriya.js jobs forget j123456", "node src/kept-job-runner.js x"]) assert.ok(keepsJob(c), c)
  for (const c of ["kriya jobs", "kriya jobs logs j123456", "npm run jobs start", "echo start"]) assert.ok(!keepsJob(c), c)
  assert.ok(GUIDANCE.length <= 700, String(GUIDANCE.length))
})
