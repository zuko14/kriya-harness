// Running FFmpeg and friends: `spawn` with an argument array, never a shell, in a
// built environment. Every way a tool can fail ends as one typed failure.

import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join, win32 } from "node:path"

import { childEnv } from "../runtime/setup.js"
import { mediaGrants, runnerArgs, verifiedRunner, whichExe } from "./windows.js"

const TAIL = 4000

// ES-03: FFmpeg and FFprobe get no network at all where the OS can say so: macOS's sandbox-exec, and
// (TP11) Linux's bubblewrap with a network namespace of its own. On Linux a media tool never runs without
// it. On Windows (EQ-11) it runs inside Kriya's AppContainer runner, with no network capability and only its
// inputs to read and its outputs' folders to write, once the runner passed its self-test on that PC; before
// that, never (matching Linux without bubblewrap)
const SANDBOX_EXEC = "/usr/bin/sandbox-exec"
const NO_NETWORK = "(version 1)(allow default)(deny network*)"
const BWRAP_PATHS = ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]
// whisper.cpp's CLI (Windows speech, EQ-23) too: it reads only its model and our audio, and has no use for a network
const CONFINED = new Set(["ffmpeg", "ffprobe", "whisper-cli"])

/**
 * The command line that actually runs: a media tool wrapped in the no-network profile.
 * @returns {[string, string[]]} throws no_confinement for a media tool on Linux without bubblewrap
 */
export function confined(command, args, { platform = process.platform, exists = existsSync, runner = verifiedRunner, which = whichExe } = {}) {
  const name = (platform === "win32" ? win32.basename(command) : basename(command)).replace(/\.exe$/i, "")
  if (!CONFINED.has(name)) return [command, args]
  if (platform === "darwin") return exists(SANDBOX_EXEC) ? [SANDBOX_EXEC, ["-p", NO_NETWORK, command, ...args]] : [command, args]
  if (platform === "linux") {
    const bwrap = BWRAP_PATHS.find((path) => exists(path))
    if (!bwrap) throw new EngineFailure("environment", "no_confinement", `${name} runs without network inside bubblewrap on Linux, and it isn't installed. Install the bubblewrap package (bwrap).`)
    // The files where they are (FFmpeg reads the person's footage and writes the cache), the network gone
    return [bwrap, ["--die-with-parent", "--unshare-net", "--bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", command, ...args]]
  }
  if (platform === "win32") {
    const proved = runner()
    if (!proved) throw new EngineFailure("environment", "no_confinement", `${name} runs with no network inside Kriya's sandbox on Windows, and the sandbox hasn't passed its check on this PC yet. Run kriya edit doctor.`)
    // The runner starts only an absolute path, after links: the real file of the FFmpeg on PATH
    const exe = /^[A-Za-z]:\\/.test(command) || isAbsolute(command) ? command : which(name)
    if (!exe) throw new EngineFailure("environment", "missing_tool", `${command} isn't installed.`)
    return [proved.path, [...runnerArgs(mediaGrants(name, exe, args), "none"), exe, ...args]]
  }
  return [command, args]
}

export class EngineFailure extends Error {
  /**
   * @param {"input" | "environment" | "render" | "plan"} kind EDIT_LOOP §11's class
   * @param {string} reason
   * @param {string} message plain enough to show the person
   */
  constructor(kind, reason, message) {
    super(message)
    this.kind = kind
    this.reason = reason
  }
}

const PATTERNS = [
  [/No space left on device/i, "environment", "low_disk", "The disk filled up."],
  [/No such filter|Unknown encoder|Encoder .* not found|Filter not found/i, "environment", "missing_feature", "This FFmpeg can't do that."],
  [/Invalid data found|moov atom not found|does not contain any stream|End of file|No such file or directory|Could not find codec/i, "input", "unreadable", "This file can't be read."],
]

function classify(tail, code, signal, command) {
  if (/^sandbox-exec: execvp\(\) of '[^']*' failed/m.test(tail)) return new EngineFailure("environment", "missing_tool", `${command} isn't installed.`)
  if (signal) return new EngineFailure("render", "crash", `The tool crashed (${signal}).`)
  for (const [pattern, kind, reason, message] of PATTERNS) if (pattern.test(tail)) return new EngineFailure(kind, reason, message)
  return new EngineFailure("render", "failed", `The tool stopped with code ${code}: ${tail.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`)
}

// Windows caps a whole command line at 32,767 characters, and a long programme's filtergraph (a six-minute talk's
// master: ~40,000) passes that alone. Past this much, FFmpeg reads the graph from a file of Kriya's own
// (-/filter_complex, FFmpeg 7+), granted to the sandbox by itself and read for its lut3d files (mediaGrants)
const WINDOWS_ARGS = 24_000
export function graphScript(command, args, platform = process.platform) {
  const at = args.indexOf("-filter_complex")
  if (platform !== "win32" || command !== "ffmpeg" || at < 0 || args.reduce((n, a) => n + a.length + 3, 0) <= WINDOWS_ARGS) return null
  const dir = mkdtempSync(join(tmpdir(), "kriya-graph-"))
  const file = join(dir, "graph.txt")
  writeFileSync(file, args[at + 1])
  return { dir, args: [...args.slice(0, at), "-/filter_complex", file, ...args.slice(at + 2)] }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs?: number, stallMs?: number, signal?: AbortSignal, onStdout?: (chunk: Buffer) => void, env?: object, cwd?: string }} [options]
 *   stallMs: a tool that prints nothing for this long is hung
 * @returns {Promise<string>} stdout, unless onStdout takes it
 */
export function runTool(command, args, { timeoutMs = 0, stallMs = 0, signal, onStdout, env = childEnv(), cwd } = {}) {
  return new Promise((done, fail) => {
    if (signal?.aborted) return fail(signal.reason)
    const script = graphScript(command, args)
    if (script) args = script.args
    let file, argv
    try {
      ;[file, argv] = confined(command, args)
    } catch (error) {
      // no_confinement: the graph file isn't left behind in the temporary folder
      if (script) rmSync(script.dir, { recursive: true, force: true })
      throw error
    }
    const child = spawn(file, argv, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...(cwd ? { cwd } : {}) })
    let out = ""
    let tail = ""
    let stopped = null
    let stall
    const stop = (failure) => {
      stopped ??= failure
      child.kill("SIGKILL")
    }
    const watch = () => {
      clearTimeout(stall)
      if (stallMs) stall = setTimeout(() => stop(new EngineFailure("render", "hang", "The tool stopped making progress.")), stallMs)
    }
    const limit = timeoutMs ? setTimeout(() => stop(new EngineFailure("render", "timeout", "The tool took too long.")), timeoutMs) : null
    const cancel = () => stop(signal.reason)
    signal?.addEventListener("abort", cancel, { once: true })
    watch()
    child.stdout.on("data", (chunk) => {
      watch()
      if (onStdout) onStdout(chunk)
      else out += chunk
    })
    child.stderr.on("data", (chunk) => {
      watch()
      tail = (tail + chunk).slice(-TAIL)
    })
    const finish = () => {
      if (script) rmSync(script.dir, { recursive: true, force: true })
      clearTimeout(limit)
      clearTimeout(stall)
      signal?.removeEventListener("abort", cancel)
    }
    child.on("error", (error) => {
      finish()
      fail(error.code === "ENOENT" ? new EngineFailure("environment", "missing_tool", `${command} isn't installed.`) : error)
    })
    // A stopped tool is done when it exits: a child it started may still hold its pipes
    // open, and "close" would wait for that child (a cancel took the whole rest of its run)
    child.on("exit", () => {
      if (!stopped) return
      child.stdout.destroy()
      child.stderr.destroy()
    })
    child.on("close", (code, killed) => {
      finish()
      if (stopped) fail(stopped)
      else if (code === 0) done(out)
      else fail(classify(tail, code, killed, command))
    })
  })
}
