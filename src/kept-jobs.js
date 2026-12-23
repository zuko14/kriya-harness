import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statfsSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { tooBroad } from "./checkpoints.js"
import { redactLine, redactText } from "./critic.js"
import { detaches, digest, launches, span, tally } from "./long-jobs.js"
import { DSH_BIN, kriyaHome, writeAtomic } from "./paths.js"
import { insideSession } from "./session-shell.js"
import { projectRoot, safeRealpath } from "./skill-switches.js"

// Kept jobs (Harness 4.0 H4-15, HXD-29): a command the person, and only the person, keeps running after Kriya closes.
//
// DSH's own jobs live in its process and end with it, by design. A kept job has its own small runner
// (src/kept-job-runner.js), detached from the terminal and from every session. It uses two documented DSH seams and
// nothing else of DSH's: the sandbox contract (`confine(argv, policy)`, the caller spawns what it gets) and
// `scrubbedParentEnv`. The job is held to the project's folder and the temp folder, has a time it ends at, always, and
// a limit on how much the folder may grow. Its record is in ~/.kriya/jobs, which neither the job nor a tool can write.
//
// "Running" is only said of a runner that is there now, the same process: a pid alone may be another program's by now.

export class KeptJobError extends Error {}

export const HARD_MAX_MS = 72 * 3_600_000
export const FREE_FLOOR = 1024 ** 3
const MIN_MS = 60_000
const DISK_GB = 10
const START_MS = 120_000
const LOG_READ = 1024 * 1024
const WINDOWS = "Kept jobs aren't offered on Windows yet: if the runner died, nothing there would end the job at its limit. Run it in a session (it ends with it), or in your own terminal."

const jobsDir = (home) => join(home, "jobs")
const at = (id, home, name = "") => {
  if (!/^j[0-9a-f]{6}$/.test(String(id))) throw new KeptJobError(`There is no job ${id}; kriya jobs lists them.`)
  return join(jobsDir(home), id, name)
}
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

/** A module of the pinned DSH, from its own dependencies */
export const fromDsh = async (name) => import(pathToFileURL(createRequire(DSH_BIN).resolve(name)).href)

/* ───────────────── processes ───────────────── */

/** Every process now: { pid, ppid, pgid, start }. Ended ones nobody collected yet are left out */
export function processes() {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC0" } })
  return new Map(
    out.split("\n").flatMap((line) => {
      const [, pid, ppid, pgid, stat, start] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? []
      return pid && !stat.startsWith("Z") ? [[Number(pid), { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), start }]] : []
    })
  )
}

/** What makes a pid this process and no later one. Linux counts from the boot: its clock time moves when the clock is set */
export function identity(pid, table = processes()) {
  const found = table.get(pid)
  if (!found || process.platform !== "linux") return found?.start
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // The name in brackets may hold spaces and brackets; the start is the 20th field after it
    return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]}`
  } catch {
    return undefined
  }
}
const isStill = ({ pid, start } = {}, table) => Boolean(pid && start) && identity(pid, table) === start

/* ───────────────── starting ───────────────── */

/** 90m, 6h or 1h30m, in ms */
export function lifetime(text) {
  const [, h, m] = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?$/.exec(String(text ?? "").trim()) ?? []
  const ms = (Number(h ?? 0) * 60 + Number(m ?? 0)) * 60_000
  if (!ms) throw new KeptJobError("Say how long it may run at most: --max 30m, --max 6h. A kept job always has an end.")
  if (ms < MIN_MS || ms > HARD_MAX_MS) throw new KeptJobError(`--max is from 1m to ${HARD_MAX_MS / 3_600_000}h.`)
  return ms
}

/** What the job is, checked; nothing is started */
export function planJob({ cwd, command, max, disk }, { home = kriyaHome(), platform = process.platform } = {}) {
  if (platform === "win32") throw new KeptJobError(WINDOWS)
  const text = String(command ?? "").trim()
  if (!text || text.length > 2000 || /[\r\n]/.test(text)) throw new KeptJobError('Give the command, one line in quotes: kriya jobs start --max 6h "npm run train".')
  if (detaches(text)) throw new KeptJobError("Without nohup, setsid, disown or a trailing &: they would take the job out of Kriya's reach. It is kept running as it is.")
  if (launches(text)) throw new KeptJobError("That has the system start something outside the sandbox, where Kriya can't end it.")
  const maxMs = lifetime(max)
  const gb = Number(disk ?? DISK_GB)
  if (!(gb > 0 && gb <= 1000)) throw new KeptJobError("--disk is how many GB the folder may grow, up to 1000.")
  const root = projectRoot(cwd)
  const kriya = safeRealpath(home)
  if (tooBroad(root) || kriya === root || kriya.startsWith(`${root}${sep}`)) throw new KeptJobError(`${root} is too wide a folder for a job nobody watches. Start it in a project.`)
  const free = statfsSync(root)
  if (free.bavail * free.bsize < FREE_FLOOR * 2) throw new KeptJobError("Less than 2 GB is free on this disk.")
  return { version: 1, id: `j${randomBytes(3).toString("hex")}`, command: text, cwd: safeRealpath(cwd), root, maxMs, diskBytes: Math.round(gb * 1024 ** 3) }
}

/** Starts a kept job and waits until its runner says it runs, or why it doesn't. Only the person's own command calls this */
export async function startJob(given, { home = kriyaHome(), platform } = {}) {
  const job = planJob(given, { home, platform })
  if (insideSession()) throw new KeptJobError("From inside a Kriya session, starting a job that outlives it is yours alone: run this in your own terminal.")
  const { scrubbedParentEnv } = await fromDsh("@deepseek-ai/dsh-subprocess")
  const dir = at(job.id, home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeAtomic(join(dir, "job.json"), JSON.stringify({ ...job, startedAt: Date.now() }))
  // Without the shell's secrets and Kriya's own settings; not even the runner has them
  const env = Object.fromEntries(Object.entries(scrubbedParentEnv()).filter(([name]) => !name.startsWith("KRIYA_")))
  const runner = spawn(process.execPath, [fileURLToPath(new URL("./kept-job-runner.js", import.meta.url)), dir], { cwd: "/", detached: true, stdio: "ignore", env })
  let gone = false
  runner.on("error", () => (gone = true))
  runner.on("exit", () => (gone = true))
  runner.unref()
  for (const until = Date.now() + START_MS; Date.now() < until && !gone; ) {
    if (readJson(join(dir, "state.json"))) break
    await new Promise((r) => setTimeout(r, 100))
  }
  const state = readJson(join(dir, "state.json"))
  if (!state || state.end?.why === "refused") {
    if (!state) writeFileSync(join(dir, "stop"), "")
    else rmSync(dir, { recursive: true, force: true })
    throw new KeptJobError(state?.end.detail ?? "The runner didn't start.")
  }
  return showJob(job.id, home)
}

/* ───────────────── what is there ───────────────── */

const WHY = {
  done: (e) => (e.code === 0 ? "finished, exit code 0" : `failed, ${e.code === null ? `ended by ${e.signal}` : `exit code ${e.code}`}`),
  time: () => "stopped at its time limit",
  disk: (e) => `stopped at its disk limit (${e.detail})`,
  stopped: () => "stopped by you",
  system: () => "stopped with the computer or its login session",
  refused: (e) => e.detail,
  broken: (e) => `stopped: its runner failed (${e.detail})`,
}

/** One job as it is right now. `running` is only true of the runner process itself, seen now */
export function showJob(id, home = kriyaHome(), table = processes()) {
  const job = readJson(at(id, home, "job.json"))
  if (!job) throw new KeptJobError(`There is no job ${id}; kriya jobs lists them.`)
  const state = readJson(at(id, home, "state.json"))
  const base = { ...job, log: at(id, home, "output.log"), endsAt: job.startedAt + job.maxMs, enforcement: state?.enforcement }
  // What the job had started that is still the same process
  const left = (state?.procs ?? []).filter((p) => isStill(p, table))
  if (state?.end) return { ...base, running: false, endedAt: state.end.at, end: state.end, left, says: `ended: ${WHY[state.end.why](state.end)}` }
  if (state && isStill(state.runner, table)) return { ...base, running: true, left, says: existsSync(at(id, home, "stop")) ? "stopping" : "running" }
  const seen = state?.beat
  return { ...base, running: false, endedAt: seen, end: { why: "lost" }, left, says: seen ? `ended: its runner is gone (the computer restarted, or it was killed). Last seen ${new Date(seen).toLocaleString()}; how the job ended isn't known` : "ended: it never started" }
}

/** Every kept job, newest first; `root`: only this project's */
export function listJobs({ home = kriyaHome(), root } = {}) {
  if (!existsSync(jobsDir(home))) return []
  const table = process.platform === "win32" ? new Map() : processes()
  return readdirSync(jobsDir(home))
    .filter((id) => existsSync(join(jobsDir(home), id, "job.json")))
    .map((id) => showJob(id, home, table))
    .filter((j) => !root || j.root === root)
    .sort((a, b) => b.startedAt - a.startedAt)
}

export function jobLine(j, now = Date.now()) {
  const times = j.running ? `for ${span(now - j.startedAt)}, at most ${span(j.endsAt - now)} more` : j.endedAt ? `after ${span(j.endedAt - j.startedAt)}` : ""
  return `${j.id}  ${j.says}${times && `, ${times}`}: ${redactLine(j.command).slice(0, 120)}${!j.running && j.left.length ? `\n         ${j.left.length} of its processes ${j.left.length === 1 ? "is" : "are"} still there: kriya jobs stop ${j.id}` : ""}`
}

/** What a job printed, summed up the way a session's long commands are, secrets taken out */
export function jobLog(id, home = kriyaHome()) {
  const j = showJob(id, home)
  let text = ""
  let whole = true
  try {
    const fd = openSync(j.log, "r")
    try {
      const { size } = fstatSync(fd)
      const from = Math.max(0, size - LOG_READ)
      whole = from === 0
      const buffer = Buffer.alloc(size - from)
      text = redactText(buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, from)))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  const t = tally()
  t.push(text, { now: j.endedAt ?? Date.now(), lossy: !whole })
  const { end } = j
  return digest(t, { id: j.id, label: redactLine(j.command), status: j.running ? "running" : end.why === "done" ? "completed" : "killed", detail: j.running ? undefined : end.why === "done" ? `exit code: ${end.code ?? end.signal}` : j.says.replace(/^ended: /, ""), startedAt: j.startedAt, ...(!j.running && { finishedAt: j.endedAt ?? j.startedAt }) }, { text })
}

/* ───────────────── ending ───────────────── */

/** Kills these processes, each only while it is still the same one. @returns the ones left */
export async function endAll(targets, { group, graceMs = 5000 } = {}) {
  let left = targets()
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    if (!left.length) break
    for (const pid of [...(group ? [-group] : []), ...left.map((p) => p.pid)])
      try {
        process.kill(pid, signal)
      } catch {
        // Gone already
      }
    for (const until = Date.now() + graceMs; left.length && Date.now() < until; left = targets()) await new Promise((r) => setTimeout(r, 100))
  }
  return left
}

/** Stops a job, from any session or terminal, and waits until its whole tree is gone */
export async function stopJob(id, home = kriyaHome()) {
  let j = showJob(id, home)
  if (j.running) {
    writeFileSync(at(id, home, "stop"), "", { mode: 0o600 })
    for (const until = Date.now() + 20_000; j.running && Date.now() < until; j = showJob(id, home)) await new Promise((r) => setTimeout(r, 200))
    if (j.running) throw new KeptJobError(`${id} was asked to stop and hasn't yet. Look again: kriya jobs.`)
  } else if (!j.left.length) throw new KeptJobError(`${id} isn't running. ${j.says}.`)
  // Its runner is gone and something it started isn't
  const left = await endAll(() => showJob(id, home).left)
  if (left.length) throw new KeptJobError(`${id}: these processes would not end: ${left.map((p) => p.pid).join(", ")}.`)
  return showJob(id, home)
}

/** Clears an ended job's record and log */
export function forgetJob(id, home = kriyaHome()) {
  const j = showJob(id, home)
  if (j.running || j.left.length) throw new KeptJobError(`${id} still has processes: kriya jobs stop ${id} first.`)
  rmSync(at(id, home), { recursive: true, force: true })
}

/** One line at the start of Kriya: this project's jobs that run, or ended in the last day */
export function jobsNotice(root, home = kriyaHome(), now = Date.now()) {
  const jobs = listJobs({ home, root }).filter((j) => j.running || now - (j.endedAt ?? j.startedAt) < 24 * 3_600_000)
  return jobs.length ? `jobs you kept running here (kriya jobs):\n${jobs.slice(0, 5).map((j) => `  ${jobLine(j, now)}`).join("\n")}` : undefined
}
