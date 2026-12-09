// Windows x64 (EQ-11): Kriya's AppContainer runner (appcontainer.cs) and the WinRT helpers (text.ps1,
// faces.ps1), built and checked on the person's own PC. The runner is compiled by Windows' own C# compiler and
// is used for nothing until this PC's self-test has proved it: no network, no file outside its grants, and its
// job kills what it started (ES-05: an open process is never called confined). Tests drive every function here
// with a fake system; only a real PC runs them for real (docs: EQ-11, status.md's Windows section).

import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { networkInterfaces } from "node:os"
import { basename, dirname, join, win32 } from "node:path"

import { editHome } from "../host/paths.js"
import { kriyaHome } from "../../paths.js"
import { childEnv } from "../runtime/setup.js"

const HERE = import.meta.dirname
export const RUNNER_SOURCE = join(HERE, "appcontainer.cs")
const hashes = new Map()
// A helper's version is its source's hash; read once per process (the Host restarts when its code changes)
const hash12 = (file) => hashes.get(file) ?? hashes.set(file, createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12)).get(file)
const systemRoot = (env) => env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows"

/** Where Kriya builds its helpers: the same folder as the Swift ones on a Mac. */
export const helperDir = (home = kriyaHome()) => join(editHome(home), "bin")
/** Windows' own C# compiler (.NET Framework 4.8 ships with Windows 10 and 11). */
export const cscPath = (env = process.env) => join(systemRoot(env), "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
/** Windows PowerShell 5.1, in every Windows 10 and 11: the WinRT helpers run in it. */
export const powershellPath = (env = process.env) => join(systemRoot(env), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
export const runnerPath = (binDir) => join(binDir, `appcontainer-runner-${hash12(RUNNER_SOURCE)}.exe`)
export const stampPath = (binDir) => `${runnerPath(binDir)}.verified.json`

/**
 * The runner, only once this PC's self-test proved it for this exact source; else null.
 * @returns {{ path: string, chrome: boolean, loopback: boolean } | null} chrome: Chrome ran inside it
 */
export function verifiedRunner(binDir = helperDir(), { exists = existsSync, read = (path) => readFileSync(path, "utf8") } = {}) {
  const path = runnerPath(binDir)
  if (!exists(path) || !exists(stampPath(binDir))) return null
  try {
    const stamp = JSON.parse(read(stampPath(binDir)))
    if (stamp.runner !== basename(path) || stamp.isolated !== true) return null
    return { path, chrome: stamp.chrome === true, loopback: stamp.loopback === true, ...(stamp.chromeError ? { chromeError: stamp.chromeError } : {}) }
  } catch {
    return null
  }
}

/** The runtime's Chrome for this PC, if installed: the self-test runs it inside the runner. */
export function runtimeChrome(runtime, platform = "win32-x64", exists = existsSync) {
  const chrome = runtime?.manifest?.platforms?.[platform]?.artifacts?.find((artifact) => artifact.id === "chrome-headless-shell")
  const path = chrome ? join(runtime.dir, chrome.id, chrome.entry) : null
  return path && exists(path) ? path : null
}

/** Compiles the runner once per source. @returns {Promise<{ path?: string, missing?: string }>} */
export async function buildRunner(binDir, run, { env = process.env, exists = existsSync } = {}) {
  const path = runnerPath(binDir)
  if (exists(path)) return { path }
  const csc = cscPath(env)
  if (!exists(csc)) return { missing: "Windows' C# compiler (.NET Framework 4.8, part of Windows 10 and 11) isn't where Windows keeps it, so Kriya can't build its sandbox for FFmpeg and Chrome." }
  mkdirSync(binDir, { recursive: true })
  const part = `${path}.${process.pid}.part.exe`
  try {
    await run(csc, ["/nologo", "/optimize+", "/target:exe", "/platform:x64", `/out:${part}`, RUNNER_SOURCE], { timeoutMs: 180_000 })
    renameSync(part, path)
  } catch (error) {
    rmSync(part, { force: true })
    return { missing: `Windows' C# compiler couldn't build Kriya's sandbox: ${String(error.message).slice(0, 300)}` }
  }
  return { path }
}

/** The runner's arguments: the folders it may read and write, the network (none or loopback), then the command. */
export const runnerArgs = ({ read, write }, network) => [...read.flatMap((p) => ["--read", p]), ...write.flatMap((p) => ["--write", p]), "--network", network, "--"]

/**
 * The probe's lines against what each step must do. Every expectation must hold, or nothing is called confined.
 * @param {string} text the probe's output ("<step>\tok" or "<step>\tdenied\t<why>")
 * @param {Record<string, boolean>} expect true: must succeed; false: must be refused
 */
export function judgeProbe(text, expect) {
  const seen = new Map()
  let pid = null
  for (const line of String(text).split(/\r?\n/)) {
    const [step, verdict, why = ""] = line.split("\t")
    if (step === "pid") pid = Number(verdict)
    else if (step && verdict) seen.set(step, { ok: verdict === "ok", why })
  }
  const wrong = []
  for (const [step, want] of Object.entries(expect)) {
    const got = seen.get(step)
    if (!got) wrong.push(`${step}: no answer`)
    else if (got.ok !== want) wrong.push(`${step}: ${got.ok ? "allowed" : `refused (${got.why})`}, but it must be ${want ? "allowed" : "refused"}`)
  }
  return { pid, seen, wrong }
}

// Runs one process to its end (or the limit) and keeps what it printed
function collect(spawn, command, args, { env, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    let out = ""
    let err = ""
    const limit = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (err += chunk))
    child.on("error", (error) => {
      clearTimeout(limit)
      done({ code: null, out, err: `${err}${error.message}` })
    })
    child.on("close", (code) => {
      clearTimeout(limit)
      done({ code, out, err })
    })
  })
}

// A listener outside the container; the probe must not reach it
function listener(host) {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.destroy())
    server.on("error", fail)
    server.listen(0, host, () => done(server))
  })
}

const lanAddress = () => Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address ?? null

/**
 * This PC's self-test of the runner: what a confined program may and may not do, then Chrome inside it when
 * the Media Runtime has one. Writes the stamp verifiedRunner reads; `isolated` is true only when every
 * isolation step held. Loopback inside one container and Chrome are recorded, and needed only by the motion layer.
 * @param {{ binDir: string, runner: string, chrome?: string | null, env?: object, spawn?: typeof spawn, alive?: (pid: number) => boolean, wait?: (ms: number) => Promise<void> }} input
 */
export async function selfTest({ binDir, runner, chrome = null, env = childEnv(), spawn: start = spawn, alive = isAlive, wait = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  const root = join(dirname(binDir), "selftest", randomBytes(6).toString("hex"))
  const inside = join(root, "in")
  const out = join(root, "out")
  const outside = join(root, "outside")
  for (const dir of [inside, out, outside]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(inside, "a.txt"), "kriya")
  writeFileSync(join(outside, "secret.txt"), "kriya")
  const servers = []
  const failures = []
  let loopback = false
  let chromeRan = false
  let chromeError = null
  try {
    servers.push(await listener("127.0.0.1"))
    const lan = lanAddress()
    if (lan) servers.push(await listener(lan))
    const [local, other] = servers.map((s) => `${s.address().address}:${s.address().port}`)
    const expect = {
      [`read:${join(inside, "a.txt")}`]: true,
      [`read:${join(outside, "secret.txt")}`]: false,
      [`write:${join(out, "w.txt")}`]: true,
      [`write:${join(inside, "w.txt")}`]: false,
      [`write:${join(outside, "w.txt")}`]: false,
      [`connect:${local}`]: false,
      ...(other ? { [`connect:${other}`]: false } : {}),
    }
    const probe = await collect(start, runner, [...runnerArgs({ read: [inside, binDir], write: [out] }, "none"), runner, "--probe", ...Object.keys(expect), "loopback"], { env, timeoutMs: 60_000 })
    const judged = judgeProbe(probe.out, expect)
    if (probe.code !== 0) failures.push(`the probe stopped with code ${probe.code}: ${probe.err.trim().slice(0, 300)}`)
    failures.push(...judged.wrong)
    loopback = judged.seen.get("loopback")?.ok === true

    // The job: kill the runner and what it started must die with it
    const sleeper = start(runner, [...runnerArgs({ read: [binDir], write: [] }, "none"), runner, "--probe", "sleep:30"], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    const pid = await new Promise((done) => {
      let text = ""
      const stop = setTimeout(() => done(null), 20_000)
      sleeper.stdout.on("data", (chunk) => {
        text += chunk
        const found = /^pid\t(\d+)/m.exec(text)
        if (found) {
          clearTimeout(stop)
          done(Number(found[1]))
        }
      })
    })
    sleeper.kill()
    await wait(1500)
    if (!pid) failures.push("the job check's child never started")
    else if (alive(pid)) failures.push(`the job didn't end the confined child (pid ${pid}) when its runner was killed`)

    if (chrome && !failures.length) {
      const work = join(root, "chrome")
      mkdirSync(join(work, "tmp"), { recursive: true })
      const ran = await collect(start, runner, [...runnerArgs({ read: [dirname(chrome)], write: [work] }, "loopback"), chrome, "--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${join(work, "profile")}`, "--dump-dom", "data:text/html,<p>kriya-confined</p>"], { env: confinedChromeEnv(work, env), timeoutMs: 90_000 })
      chromeRan = ran.out.includes("kriya-confined")
      if (!chromeRan) chromeError = [ran.code === null ? "no-exit" : `code ${ran.code}`, ran.err.trim()].filter(Boolean).join(": ").slice(0, 300) || "no output"
    }
  } catch (error) {
    failures.push(error.message)
  } finally {
    for (const server of servers) server.close()
    rmSync(root, { recursive: true, force: true })
  }
  const stamp = { runner: basename(runner), isolated: failures.length === 0, loopback, chrome: chromeRan, ...(chromeError ? { chromeError } : {}), failures, at: new Date().toISOString() }
  writeFileSync(stampPath(binDir), JSON.stringify(stamp, null, 2))
  return stamp
}

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

/** Builds the runner if it isn't built, and tests it if this source was never tested here (or `force`). */
export async function prepareRunner({ home = kriyaHome(), run, chrome = null, force = false, log = () => {}, exists = existsSync, test = selfTest } = {}) {
  const binDir = helperDir(home)
  const built = await buildRunner(binDir, run, { exists })
  if (built.missing) {
    log(built.missing)
    return { missing: built.missing }
  }
  if (!force && verifiedRunner(binDir, { exists })) return { ...verifiedRunner(binDir, { exists }), fresh: false }
  if (!force && exists(stampPath(binDir))) {
    // Tested here before and refused: the stamp says why; doctor --force tries again
    const stamp = JSON.parse(readFileSync(stampPath(binDir), "utf8"))
    if (stamp.runner === basename(built.path)) return { missing: `Kriya's Windows sandbox failed its check on this PC: ${stamp.failures.join("; ")}`, stamp }
  }
  const stamp = await test({ binDir, runner: built.path, chrome })
  if (!stamp.isolated) {
    log(`windows sandbox check failed: ${stamp.failures.join("; ")}`)
    return { missing: `Kriya's Windows sandbox failed its check on this PC: ${stamp.failures.join("; ")}`, stamp }
  }
  return { ...verifiedRunner(binDir, { exists }), fresh: true, stamp }
}

/**
 * The environment of a confined Chrome: Windows' own variables, and its profile, app data and temp folders
 * inside the tile's work folder, so the only place it writes is the one it was given.
 */
export function confinedChromeEnv(work, env = process.env) {
  const base = childEnv(undefined, env, "win32")
  const tmp = join(work, "tmp")
  for (const dir of [tmp, join(work, "local"), join(work, "roaming")]) mkdirSync(dir, { recursive: true })
  return { ...base, HOME: work, TMPDIR: tmp, TEMP: tmp, TMP: tmp, USERPROFILE: work, LOCALAPPDATA: join(work, "local"), APPDATA: join(work, "roaming") }
}

/** An executable on PATH, after links (WinGet puts links in its own folder): the real file, or null. */
export function whichExe(name, env = process.env, exists = existsSync, real = realpathSync) {
  const file = /\.exe$/i.test(name) ? name : `${name}.exe`
  for (const dir of String(env.PATH ?? env.Path ?? "").split(";").filter(Boolean)) {
    const candidate = win32.join(dir, file)
    if (exists(candidate)) return real(candidate)
  }
  return null
}

const WINDOWS_PATH = /^[A-Za-z]:\\/

/**
 * What a confined FFmpeg or FFprobe needs: its own folder and its inputs to read (each input file by itself,
 * never its folder: footage sits beside the person's other files), and each output's folder to write.
 * FFprobe only reads. A numbered pattern (%06d.png) is its folder.
 * @returns {{ read: string[], write: string[] }}
 */
export function mediaGrants(tool, exe, args, { readList = (path) => readFileSync(path, "utf8") } = {}) {
  const read = new Set([win32.dirname(exe)])
  const write = new Set()
  // whisper-cli: its model (-m) and the audio (-f), read; it writes nothing but its lines on stdout
  if (tool === "whisper-cli") {
    args.forEach((arg, i) => ["-m", "-f"].includes(args[i - 1]) && WINDOWS_PATH.test(arg) && read.add(arg))
    return { read: [...read], write: [] }
  }
  const spot = (path) => (path.includes("%") ? win32.dirname(path) : path)
  let format = null
  args.forEach((arg, i) => {
    if (args[i - 1] === "-f") format = arg
    // A filter's own file (lut3d's .cube: a colour match, a LUT effect, an HDR tone-map): that file alone
    if (["-vf", "-af", "-filter_complex"].includes(args[i - 1])) for (const file of filterFiles(arg)) if (WINDOWS_PATH.test(file)) read.add(file)
    // A filtergraph too long for Windows' command line, read from Kriya's own file (-/filter_complex): that file,
    // and what its graph opens, read the same way; never taken for an output
    if (args[i - 1] === "-/filter_complex") {
      if (WINDOWS_PATH.test(arg)) read.add(arg)
      for (const file of filterFiles(readList(arg))) if (WINDOWS_PATH.test(file)) read.add(file)
      return
    }
    if (!WINDOWS_PATH.test(arg)) return
    if (tool === "ffprobe" || args[i - 1] === "-i") {
      read.add(spot(arg))
      // A concat list (Kriya's own, of segments beside it): each file it names, never its folder
      if (args[i - 1] === "-i" && format === "concat") for (const file of concatFiles(arg, readList)) read.add(file)
    } else write.add(win32.dirname(arg))
    if (args[i - 1] === "-i") format = null
  })
  return { read: [...read], write: [...write] }
}

// FFmpeg's av_get_token, which both its parsers use: leading space skipped, `\x` is x, '…' as it is,
// up to a stop outside quotes, trailing space dropped. Read the way FFmpeg reads it, or text in a caption
// could pass for a filter here and be granted what FFmpeg never opens
function token(text, from, stops) {
  let [out, keep, i] = ["", 0, from]
  while (i < text.length && /\s/.test(text[i])) i++
  for (; i < text.length && !stops.includes(text[i]); i++) {
    if (text[i] === "'") {
      const close = text.indexOf("'", i + 1)
      const end = close < 0 ? text.length : close
      out += text.slice(i + 1, end)
      keep = out.length
      i = end
    } else {
      if (text[i] === "\\" && i + 1 < text.length) i++
      else if (/\s/.test(text[i])) {
        out += text[i]
        continue
      }
      out += text[i]
      keep = out.length
    }
  }
  return [out.slice(0, keep), i]
}

// Past a filter's [labels], each read as FFmpeg's parse_link_name reads it (av_get_token up to "]");
// a label never closed ends the graph, which FFmpeg refuses, so nothing after it is granted
function labels(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++
  while (text[i] === "[") {
    const [, end] = token(text, i + 1, "]")
    i = end < text.length ? end + 1 : text.length
    while (i < text.length && /\s/.test(text[i])) i++
  }
  return i
}

/** The files a filtergraph's lut3d filters read (`lut3d=file=...`), unescaped as FFmpeg does, filter by filter. */
export function filterFiles(graph) {
  const [text, files] = [String(graph), []]
  for (let i = 0; i < text.length; ) {
    const start = i
    const [description, end] = token(text, labels(text, i), "[],;")
    i = labels(text, end)
    if (text[i] === "," || text[i] === ";") i++
    if (i === start) i++
    const at = description.indexOf("=")
    if (at < 0 || description.slice(0, at).trim() !== "lut3d") continue
    const options = description.slice(at + 1)
    for (let j = 0; j <= options.length; ) {
      const [option, next] = token(options, j, ":")
      if (option.startsWith("file=")) files.push(option.slice(5))
      j = next + 1
    }
  }
  return files
}

// Kriya writes `file '<name>'` lines naming files beside the list; anything else in it is granted nothing
function concatFiles(list, readList) {
  let text
  try {
    text = readList(list)
  } catch {
    return []
  }
  const folder = win32.dirname(list)
  return [...text.matchAll(/^file '([^'\\/:]+)'\s*$/gm)].map((m) => win32.join(folder, m[1])).filter((file) => win32.dirname(file) === folder)
}

/* ─────────────────────────────── the WinRT helpers ─────────────────────────────── */

/**
 * A PowerShell helper (text.ps1, faces.ps1) and what this PC can do with it, asked once per script version
 * with `-Check` and kept: `{ path, args, check }` to call it with, or `{ missing }`.
 */
export async function powershellHelper(script, binDir, run, { env = process.env, exists = existsSync, missing } = {}) {
  const shell = powershellPath(env)
  if (!exists(shell)) return { missing: "Windows PowerShell isn't where Windows keeps it." }
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script]
  const stamp = join(binDir, `${basename(script)}-${hash12(script)}.json`)
  let check
  try {
    check = JSON.parse(readFileSync(stamp, "utf8"))
  } catch {
    try {
      check = JSON.parse(await run(shell, [...args, "-Check"], { timeoutMs: 120_000 }))
    } catch (error) {
      return { missing: `${missing} (${String(error.message).slice(0, 200)})` }
    }
    mkdirSync(binDir, { recursive: true })
    writeFileSync(stamp, JSON.stringify(check))
  }
  return { path: shell, args, check }
}
