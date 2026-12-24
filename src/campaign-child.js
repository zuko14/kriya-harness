import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"

import { endAll, processes } from "./kept-jobs.js"

// One phase's session, held by its own small process: `node campaign-child.js <kriya's arguments>` (H4-41, spec §5).
// The process that runs the campaign holds a channel to it. When that closes, also after `kill -9`, or when it is told
// to, everything the session started ends with it: a phase nobody watches any more never goes on spending.

const GRACE_MS = 12_000
const win = process.platform === "win32"
// Everything the session starts inherits this, whatever group or parent it has later
const mark = `KRIYA_HELD=${randomUUID()}`
const before = new Set()
if (!win) quiet(() => processes().forEach((p) => before.add(`${p.pid} ${p.start}`)))
// Its own group, so what it started can be named as one. Its input, output and errors are this process's own
const child = spawn(process.execPath, process.argv.slice(2), { stdio: "inherit", detached: !win, windowsHide: true, env: { ...process.env, KRIYA_HELD: mark.slice(mark.indexOf("=") + 1) } })

// What the session started, by number and start time: one that left its group is still known when its parent is gone
let known = []
/** Processes newer than the session that carry its mark; what else is in their environment is dropped here */
function marked(table) {
  const pids = [...table.values()].filter((p) => p.pid !== process.pid && !before.has(`${p.pid} ${p.start}`)).map((p) => p.pid)
  if (process.platform === "linux")
    return pids.filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(mark)
      } catch {
        return false
      }
    })
  const out = pids.length ? spawnSync("ps", ["-Eww", "-o", "pid=,command=", "-p", pids.join(",")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout : ""
  return (out ?? "").split("\n").flatMap((line) => (line.includes(` ${mark}`) ? [Number.parseInt(line, 10)] : []))
}
/** The session's process and everything below it, also what left its group; at the end, also what carries its mark */
function tree(ends = false) {
  const table = processes()
  const mine = new Set([child.pid, ...known.filter((p) => table.get(p.pid)?.start === p.start).map((p) => p.pid), ...(ends ? marked(table) : [])])
  for (let grew = true; grew; ) {
    grew = false
    for (const p of table.values()) if (!mine.has(p.pid) && p.pid !== process.pid && (mine.has(p.ppid) || p.pgid === child.pid)) grew = Boolean(mine.add(p.pid))
  }
  return (known = [...mine].flatMap((pid) => table.get(pid) ?? []))
}
// shortcut: macOS hides the mark of its own programs (sleep, zsh), so one of those that leaves the group and its parents
// between two looks isn't seen; a small native helper would be needed to close that
const LOOK_MS = 1000
if (!win) setInterval(() => ending || quiet(tree), LOOK_MS).unref()
function quiet(work) {
  try {
    work()
  } catch {
    // No process list just now: the next look
  }
}

let ending = false
async function end() {
  if (ending) return
  ending = true
  if (win) {
    // Asked nicely there is no way on Windows: the whole tree at once
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("exit", () => process.exit(1))
    return
  }
  // DSH first, alone: it ends its own commands and writes its session down. Then whatever is left
  quiet(tree)
  child.kill("SIGTERM")
  const until = Date.now() + GRACE_MS
  while (child.exitCode === null && child.signalCode === null && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  await endAll(() => tree(true), { group: child.pid, graceMs: 2000 })
  process.exit(1)
}

process.on("disconnect", end)
process.on("message", (m) => m?.end && end())
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, end)
child.on("error", (error) => {
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
})
child.on("exit", async (code) => {
  if (ending) return
  // Something the session left running would hold the copy's files and ports
  if (!win) await endAll(() => tree(true), { group: child.pid, graceMs: 2000 }).catch(() => undefined)
  process.exit(code ?? 1)
})
// Started without a channel there is nobody to end it for
if (!process.connected) end()
