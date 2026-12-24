import { execFile, spawn as spawnProcess } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"

// Keep awake (Harness 4.x Wave N8, H4-41-D13; Kriya-Tavi docs/kriya-harness/upgrade_4.0/CAMPAIGNS_SPEC.md §7): the
// computer doesn't go to sleep by itself while Kriya works, and may again the moment nothing runs. One helper of the
// system's own is started while something holds it; it is tied to this process, so it ends with Kriya however Kriya
// ends. No setting of the system is changed. The screen may go dark. What a system can't do is said, never hidden.

export const MODES = Object.freeze(["on", "plugged", "off"])
export const FLOOR = 20
const POWER_MS = 60_000

export class AwakeError extends Error {}

export const awakeFile = (home = kriyaHome()) => join(home, "awake.json")

/** The person's choice; a file that can't be read is the default, which only ever holds while something runs */
export function awakeSettings(home = kriyaHome()) {
  let saved = {}
  try {
    saved = JSON.parse(readFileSync(awakeFile(home), "utf8")) ?? {}
  } catch {
    // Never chosen
  }
  return { mode: MODES.includes(saved.mode) ? saved.mode : "on", floor: Number.isInteger(saved.floor) && saved.floor >= 5 && saved.floor <= 90 ? saved.floor : FLOOR }
}

export function saveAwake(patch, home = kriyaHome()) {
  const next = { ...awakeSettings(home), ...patch }
  if (!MODES.includes(next.mode)) throw new AwakeError(`Keep awake is ${MODES.join(", ")}.`)
  if (!Number.isInteger(next.floor) || next.floor < 5 || next.floor > 90) throw new AwakeError("The battery limit is a whole number from 5 to 90.")
  writeAtomic(awakeFile(home), `${JSON.stringify({ mode: next.mode, floor: next.floor }, null, 2)}\n`)
  return next
}

/* ───────────────────────── what each system offers ───────────────────────── */

// ES_CONTINUOUS | ES_SYSTEM_REQUIRED, for the thread that calls it: it ends with the process. Then it waits for its
// input to close, which it does when Kriya is gone. Without a cmdlet that needs a module, for a bare environment
const WINDOWS = `$t = Add-Type -PassThru -Namespace Kriya -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; if ($t::SetThreadExecutionState([uint32]2147483649) -eq 0) { exit 3 }; [Console]::Out.WriteLine('held'); [void][Console]::In.ReadToEnd()`

const HOW = {
  darwin: { command: (pid) => ["/usr/bin/caffeinate", ["-i", "-w", String(pid)]], name: "caffeinate", lid: "A closed lid still puts a Mac to sleep, unless it is plugged in with an external screen and keyboard." },
  linux: { command: () => ["systemd-inhibit", ["--what=idle:sleep", "--mode=block", "--who=Kriya Harness", "--why=Work is running", "cat"]], name: "systemd-inhibit", lid: "What a closed lid does is your desktop's setting." },
  win32: { command: () => ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS]], name: "SetThreadExecutionState", lid: "What a closed lid does is your power plan's setting. On battery, some laptops (Modern Standby) sleep anyway.", says: "held" },
}

/** What keep awake can't do here, in the person's words */
export const limitsText = (platform = process.platform) => (HOW[platform] ? ["The screen may still go dark.", HOW[platform].lid] : ["Kriya doesn't know how to keep this system awake."])

const out = (file, args) => new Promise((done, fail) => execFile(file, args, { encoding: "utf8", timeout: 20_000, windowsHide: true }, (error, stdout) => (error ? fail(error) : done(stdout))))

/**
 * What the computer runs on: { plugged, percent }. `null`: not known here, or there is no battery.
 * @returns {Promise<{ plugged: boolean | null, percent: number | null }>}
 */
export async function power(platform = process.platform, run = out, supplies = "/sys/class/power_supply") {
  const unknown = { plugged: null, percent: null }
  try {
    if (platform === "darwin") {
      const said = await run("/usr/bin/pmset", ["-g", "batt"])
      const percent = /(\d{1,3})%/.exec(said)?.[1]
      return percent === undefined ? unknown : { plugged: /AC Power/.test(said), percent: Number(percent) }
    }
    if (platform === "linux") {
      const read = (name, file) => readFileSync(join(supplies, name, file), "utf8").trim()
      const all = existsSync(supplies) ? readdirSync(supplies) : []
      // A mouse has a battery too: only what powers the computer counts
      const battery = all.find((n) => read(n, "type") === "Battery" && (!existsSync(join(supplies, n, "scope")) || read(n, "scope") !== "Device"))
      if (!battery) return unknown
      return { plugged: read(battery, "status") !== "Discharging", percent: Number(read(battery, "capacity")) }
    }
    if (platform === "win32") {
      const said = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "foreach ($b in ([wmisearcher]'SELECT BatteryStatus,EstimatedChargeRemaining FROM Win32_Battery').Get()) { [Console]::Out.WriteLine([string]$b.BatteryStatus + ' ' + [string]$b.EstimatedChargeRemaining) }"])
      const [, status, percent] = /^(\d+) (\d{1,3})\s*$/m.exec(said) ?? []
      // 1: discharging, 4 and 5: low and critical, both on battery
      return percent === undefined ? unknown : { plugged: !["1", "4", "5"].includes(status), percent: Math.min(100, Number(percent)) }
    }
  } catch {
    // Can't be asked: as if there were none, which the page says
  }
  return unknown
}

/** Whether to hold it now, by the person's choice and the battery; the words are for the page */
export function decide({ mode, floor }, { plugged, percent }) {
  if (mode === "off") return { hold: false, why: "Keep awake is off." }
  if (plugged === false && mode === "plugged") return { hold: false, why: "On battery: it is kept awake only when plugged in." }
  if (plugged === false && percent !== null && percent < floor) return { hold: false, why: `On battery at ${percent} %, under your limit of ${floor} %.` }
  return { hold: true }
}

/* ───────────────────────── holding it ───────────────────────── */

/**
 * Keeps the computer awake while anything holds it. `hold(what)` gives the function that lets go; letting go twice is
 * once. Never throws and never stops the work: when it can't, `state()` says why.
 */
export function keepAwake({ home = kriyaHome(), platform = process.platform, spawn = spawnProcess, pid = process.pid, read = power, every = POWER_MS, log = () => {} } = {}) {
  const how = HOW[platform]
  const holds = new Map()
  let child
  let since
  let why = "Nothing is running."
  let battery = { plugged: null, percent: null }
  let timer
  let turn = Promise.resolve()

  const end = () => {
    const was = child
    child = since = undefined
    if (!was) return
    was.stdin?.end()
    was.kill()
  }
  const begin = () => {
    if (child) return
    const [file, args] = how.command(pid)
    let mine
    try {
      mine = spawn(file, args, { stdio: ["pipe", how.says ? "pipe" : "ignore", "ignore"], windowsHide: true })
    } catch (error) {
      why = `${how.name} couldn't start (${error.code ?? "error"}), so the computer may sleep.`
      return
    }
    child = mine
    const gone = (text) => {
      if (child !== mine) return
      child = since = undefined
      // Tried again every minute: said once
      if (why !== text) log(text)
      why = text
    }
    const held = () => child === mine && (since ??= Date.now())
    mine.stdin?.on("error", () => {})
    mine.on("error", (error) => gone(error.code === "ENOENT" ? `This system has no ${how.name}, so it may sleep while work runs.` : `${how.name} couldn't start (${error.code ?? "error"}), so the computer may sleep.`))
    mine.on("exit", (code) => gone(`${how.name} ended${code ? ` (exit ${code})` : ""}: the system may not allow it here. The computer may sleep.`))
    // Said to be held only once it is: on Windows the helper says so itself
    if (how.says) mine.stdout.on("data", (d) => String(d).includes(how.says) && held())
    else mine.on("spawn", held)
    mine.unref?.()
    for (const stream of [mine.stdin, mine.stdout]) stream?.unref?.()
  }
  const look = () =>
    (turn = turn.then(async () => {
      if (!holds.size) return end()
      if (!how) return void (why = limitsText(platform)[0])
      const settings = awakeSettings(home)
      battery = settings.mode === "off" ? battery : await read(platform)
      // Let go while the battery was being asked
      if (!holds.size) return end()
      const { hold, why: not } = decide(settings, battery)
      if (hold) return begin()
      why = not
      end()
    }))
  // A helper that is still there when Kriya leaves in the ordinary way; `kill -9` is what -w and the closed input are for
  const leave = () => end()
  process.on("exit", leave)

  return {
    hold(what = "work") {
      const key = Symbol(what)
      holds.set(key, what)
      if (holds.size === 1) {
        timer = setInterval(look, every)
        timer.unref?.()
      }
      look()
      return () => {
        if (!holds.delete(key) || holds.size) return
        clearInterval(timer)
        end()
        why = "Nothing is running."
      }
    },
    /** After the person changed the setting */
    look,
    /** For the page: whether the system is held awake now, by what, and if not, why */
    state() {
      const settings = awakeSettings(home)
      const working = [...new Set(holds.values())]
      return { ...settings, held: Boolean(child && since), working, ...(since && { since }), ...(!(child && since) && { why: child ? "Asking the system…" : why }), ...battery, how: how?.name ?? null, limits: limitsText(platform) }
    },
    stop() {
      clearInterval(timer)
      holds.clear()
      end()
      process.off("exit", leave)
    },
  }
}

let here
/** This process's one keeper: campaigns, automations and sessions all hold the same */
export const awakeHere = () => (here ??= keepAwake({ log: (text) => process.stderr.write(`kriya: ${text}\n`) }))
