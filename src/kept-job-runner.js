import { execFile, spawn } from "node:child_process"
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, statfsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { endAll, FREE_FLOOR, fromDsh, identity, processes } from "./kept-jobs.js"
import { writeAtomic } from "./paths.js"

// The runner of one kept job (src/kept-jobs.js), its own process: `node kept-job-runner.js <the job's folder>`.
// It confines the command, starts it, and ends all of it: when asked, at the time limit, at the disk limit, or with the
// computer. If this process itself is killed, the pipe it holds closes and the job's shell ends its whole group.

const dir = process.argv[2]
const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8"))
const log = join(dir, "output.log")
const state = { runner: { pid: process.pid, start: identity(process.pid) }, procs: [] }
const save = (more) => writeAtomic(join(dir, "state.json"), JSON.stringify(Object.assign(state, { beat: Date.now() }, more)))

// Reads nothing: the pipe only ever closes. $1 is the command, never part of this text. Linux's sandbox has a /tmp of its
// own, where the job's temp folder isn't there yet
const GUARD = `mkdir -p "$TMPDIR"
exec 3<&0 0</dev/null
( read -r _ <&3; kill -KILL 0 ) &
exec 3<&-
bash -c "$1"; code=$?
kill -TERM $! 2>/dev/null
exit $code`

const kb = (path) => new Promise((done) => execFile("du", ["-sk", path], { maxBuffer: 64 * 1024 * 1024 }, (_error, out) => done(Number(/^\d+/.exec(String(out).trimEnd().split("\n").at(-1))?.[0] ?? 0))))

async function main() {
  const { Context } = await fromDsh("@deepseek-ai/cordis")
  const { default: Sandbox } = await fromDsh("@deepseek-ai/dsh-sandbox-local")
  const root = new Context()
  await root.plugin(Sandbox, {})
  const temp = mkdtempSync(join(tmpdir(), "kriya-job-"))
  const confined = await root.sandbox.confine(["bash", "-c", GUARD, "kriya-job", job.command], { mode: "workspace-write", workspaceRoot: job.root })
  // A session may go on with less and a person beside it; a job nobody watches may not
  if (confined.enforcement !== "full") throw Object.assign(new Error("This computer's sandbox can't fully hold a command, so nothing is kept running."), { refused: true })

  const used = async () => (await Promise.all([job.root, temp, log].map(kb))).reduce((a, b) => a + b, 0) * 1024
  const { KRIYA_HOME: _, ...env } = process.env
  const out = openSync(log, "a", 0o600)
  const before = await used()
  const child = spawn(confined.argv[0], confined.argv.slice(1), { cwd: job.cwd, detached: true, stdio: ["pipe", out, out], env: { ...env, TMPDIR: temp, KRIYA_AGENT_SHELL: "1" } })
  child.stdin.on("error", () => {})

  const known = new Map()
  /** What the job started and is still there: its group, its children's children, and those seen earlier that left both */
  const tree = () => {
    const table = processes()
    // One seen before counts only while it is the same process: a pid that is another program's now isn't the job's
    const mine = new Set([child.pid, ...[...known].filter(([pid, start]) => identity(pid, table) === start).map(([pid]) => pid)])
    for (let grew = true; grew; ) {
      grew = false
      for (const p of table.values()) if (!mine.has(p.pid) && (mine.has(p.ppid) || p.pgid === child.pid)) grew = Boolean(mine.add(p.pid))
    }
    const still = [...mine].map((pid) => ({ pid, start: identity(pid, table) })).filter((p) => p.start)
    known.clear()
    for (const p of still) known.set(p.pid, p.start)
    return still
  }

  let over = false
  const finish = async (end) => {
    if (over) return
    over = true
    clearInterval(timer)
    const left = await endAll(tree, { group: child.pid })
    rmSync(temp, { recursive: true, force: true })
    save({ procs: left, end: { ...end, at: Date.now() } })
    process.exit(0)
  }
  child.on("error", (error) => finish({ why: "broken", detail: error.message }))
  child.on("exit", (code, signal) => finish({ why: "done", code, signal }))
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => finish({ why: "system" }))

  // shortcut: something that leaves the job's group and its parents within one second is only seen if it was there at a
  // look; the sandbox still holds it to the folder. A cgroup would close that on Linux; macOS has no equal.
  let measured = Date.now()
  let measuring = false
  const look = () => {
    if (existsSync(join(dir, "stop"))) return finish({ why: "stopped" })
    if (Date.now() >= job.startedAt + job.maxMs) return finish({ why: "time" })
    const disk = statfsSync(job.root)
    if (disk.bavail * disk.bsize < FREE_FLOOR) return finish({ why: "disk", detail: "less than 1 GB was free" })
    if (!measuring && Date.now() >= measured) {
      measuring = true
      const from = Date.now()
      used().then((now) => {
        measuring = false
        // Never more than a twentieth of the time spent measuring
        measured = Date.now() + Math.max(5000, 20 * (Date.now() - from))
        if (now - before > job.diskBytes) finish({ why: "disk", detail: `the folder grew by ${((now - before) / 1024 ** 3).toFixed(1)} GB` })
      })
    }
    save({ procs: tree() })
  }
  const timer = setInterval(() => {
    try {
      look()
    } catch (error) {
      finish({ why: "broken", detail: String(error.message).slice(0, 200) })
    }
  }, 1000)
  save({ enforcement: confined.enforcement, procs: tree() })
}

main().catch((error) => {
  save({ end: { why: "refused", detail: String(error?.message ?? error).slice(0, 400), at: Date.now() } })
  process.exit(1)
})
