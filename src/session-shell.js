import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { basename } from "node:path"

// Whether a `kriya` command was typed by the person or started by a session's agent (Harness 4.0, HXR-161).
// The launcher marks a session's shell with KRIYA_AGENT_SHELL=1, but a command can blank a variable for what it starts.
// It can't change its parent processes, so those are looked at too.
// shortcut: a command that gets rid of the marker inside a script AND leaves its parents behind (a double fork) isn't
// seen; in Ask and Auto the sandbox keeps ~/.kriya closed to it anyway. Full access has no such wall.

// DSH's own process, and the runner of a job the person keeps (src/kept-job-runner.js). Only node running them: a shell
// whose command line merely mentions the path is the person's
const SESSION = /@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js|[\\/]kept-job-runner\.js/
const isSession = ({ exe, args }) => /^node/i.test(exe) && SESSION.test(args)

/** pid → { parent, exe, args }, or undefined when there is no such process; throws when nothing can be looked at */
function lookup(platform) {
  if (platform === "linux")
    return (pid) => {
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
        const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")
        // The name in brackets may hold spaces and brackets
        return { parent: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]), exe: basename(argv[0]), args: argv.join(" ") }
      } catch {
        return undefined
      }
    }
  const rows =
    platform === "win32"
      ? [JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", timeout: 15_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }))].flat().map((p) => [p.ProcessId, p.ParentProcessId, p.Name ?? "", p.CommandLine ?? ""])
      : // ucomm: the program's file name as the system has it, whatever the process calls itself
        execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,ucomm=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
          .split("\n")
          .map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)?.slice(1))
          .filter(Boolean)
  const table = new Map(rows.map(([pid, parent, exe, args]) => [Number(pid), { parent: Number(parent), exe, args }]))
  return (pid) => table.get(pid)
}

/**
 * Whether this process descends from a Kriya session or a kept job. When nothing can be looked at: yes on macOS and Linux,
 * where only a sandbox prevents it; no on Windows, where PowerShell may be closed to the person too (the marker still counts).
 */
export function insideSession({ pid = process.pid, platform = process.platform, look } = {}) {
  try {
    const find = look ?? lookup(platform)
    let at = find(pid)
    if (!at) return platform !== "win32"
    // Bounded: on Windows a parent's number may be another process's by now, even a child's
    for (let i = 0; at && i < 100; i++, at = find(at.parent)) if (isSession(at)) return true
    return false
  } catch {
    return platform !== "win32"
  }
}

/** Whether a shell command takes the session's marker away from what it starts */
export const hidesSession = (command) => /\bKRIYA_AGENT_SHELL\s*=(?![=~]|\s*["']?1\b)|\bunset\b[^;&|\n]*\bKRIYA_AGENT_SHELL\b|(?:-u\s*|--unset[=\s]\s*)["']?KRIYA_AGENT_SHELL\b|\bRemove-Item\b[^;|\n]*\bKRIYA_AGENT_SHELL\b/i.test(String(command ?? ""))
export const HIDDEN_SESSION = "KRIYA_AGENT_SHELL marks this shell as a session's, and it stays set: what it holds back is the person's to do. Tell them the command to run in their own terminal."
