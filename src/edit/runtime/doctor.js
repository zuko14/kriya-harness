// `kriya edit doctor`: what this computer has for editing, each with a plain fix.
// Exit code 0 only when every check passes, as `kriya doctor`.

import { accessSync, constants, existsSync, statfsSync, statSync } from "node:fs"
import { cpus, totalmem } from "node:os"
import { dirname, join, parse } from "node:path"

import { syncedFolder } from "../../doctor.js"
import { kriyaHome } from "../../paths.js"
import { recogniser, VC_RUNTIME } from "../index/layers/words.js"
import { activeRuntime, platformId, runChild, venvPython } from "./setup.js"

// src/modes.js EDIT_PLATFORMS says the same; both are on by default (EDIT_DEFAULT_PLATFORMS; Windows x64 since owner, 2026-12-09)
export const SUPPORTED = ["darwin-arm64", "win32-x64", "darwin-x64"]
// EX-09 measured about 4.8 GB for everything on a Mac
const MIN_FREE = 5e9
// Used until a runtime is installed; after that its manifest decides. EDD-06 (c): the person installs FFmpeg
const FIXES = {
  darwin: { ffmpeg: "brew install ffmpeg", uv: "brew install uv" },
  // No uv on Windows: its speech is whisper.cpp (EQ-23), no Python environment
  win32: { ffmpeg: "winget install Gyan.FFmpeg, then open a new terminal" },
  linux: { ffmpeg: "install your distribution's ffmpeg package", uv: "install uv: https://docs.astral.sh/uv/getting-started/installation/" },
}
export const systemFor = (platform) => {
  const fix = FIXES[platform.split("-")[0]] ?? FIXES.linux
  return [{ id: "ffmpeg", minVersion: "6.0", fix: fix.ffmpeg }, ...(fix.uv ? [{ id: "uv", minVersion: "0.13.0", fix: fix.uv }] : [])]
}
// On Windows, FFmpeg and Chrome run only inside Kriya's AppContainer runner, built and proved here (EQ-11)
const windowsSandbox = ({ runtime, platform, ...options }) => import("../engine/windows.js").then((windows) => windows.prepareRunner({ ...options, chrome: windows.runtimeChrome(runtime, platform) }))
// Apple's, then NVIDIA's, Intel's and AMD's. A Windows build lists all of these whatever the GPU, so
// off a Mac each one is tried on one frame, and only an encoder that worked is reported
export const HARDWARE_ENCODERS = ["h264_videotoolbox", "hevc_videotoolbox", "h264_nvenc", "hevc_nvenc", "h264_qsv", "hevc_qsv", "h264_amf", "hevc_amf"]
/** One black frame through `encoder` to nowhere: it succeeds only when the GPU and its driver are really there. */
export const encoderProbeArgs = (encoder) => ["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.04", "-frames:v", "1", "-c:v", encoder, "-f", "null", "-"]

const older = (version, minimum) => {
  if (!/^\d/.test(version)) return false // a development build names no number to compare
  const [a, b] = [version, minimum].map((v) => v.split(".").map((part) => Number.parseInt(part, 10) || 0))
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  return false
}

const attempt = async (run, command, args) => {
  try {
    return await run(command, args)
  } catch {
    return null
  }
}

const versionOf = (output) => /version (\S+)/.exec(output ?? "")?.[1] ?? null

// shortcut: 16 GB, a hardware encoder and 8 threads are judgements, not measurements; EX runs on a slower laptop (SPIKES §3) should settle them
export const hardwareTier = ({ memory, metal, encoders = [], threads = 0 }) => (memory >= 16 * 2 ** 30 && (metal || encoders.length > 0 || threads >= 8) ? "standard" : "core")

function nearestFolder(path) {
  let dir = path
  while (!existsSync(dir)) dir = dirname(dir)
  return dir
}

const freeBytes = (dir) => {
  const folder = nearestFolder(dir)
  let stats
  try {
    stats = statfsSync(folder)
  } catch {
    stats = statfsSync(parse(folder).root) // the drive (C:\) when Windows refuses the folder
  }
  return Number(stats.bavail) * Number(stats.bsize)
}

// NTFS has no execute bit Node can read (X_OK only checks the file is there), so on Windows: a file, present
export const executable = (path, platform = process.platform) => {
  if (platform === "win32") return existsSync(path) && statSync(path).isFile()
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** @returns {Promise<{ ok: boolean, ffmpeg: string | null, encoders: string[], metal: boolean, tier: string, runtime: string | null }>} */
export async function checkRuntime({ home = kriyaHome(), platform = platformId(), run = runChild(home), free = freeBytes, memory = totalmem(), cpu = cpus()[0]?.model ?? "unknown", threads = cpus().length, cwd = process.cwd(), sandbox = windowsSandbox, system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32"), say = (line) => process.stdout.write(`${line}\n`) } = {}) {
  let ok = true
  const check = (pass, label, fix) => {
    ok &&= pass
    say(`${pass ? "ok  " : "FAIL"}  ${label}${pass || !fix ? "" : ` — ${fix}`}`)
  }

  check(SUPPORTED.includes(platform), `computer: ${platform}`, "macOS (Apple silicon or Intel) and Windows x64 come first; this one isn't supported yet")
  const os = platform.split("-")[0]

  const runtime = activeRuntime(home)
  const spec = runtime?.manifest.platforms[platform]
  const system = spec?.system ?? systemFor(platform)
  const need = (id) => system.find((tool) => tool.id === id)

  const ffmpeg = versionOf(await attempt(run, "ffmpeg", ["-version"]))
  const ffprobe = versionOf(await attempt(run, "ffprobe", ["-version"]))
  const { minVersion, fix } = need("ffmpeg")
  if (!ffmpeg) check(false, "FFmpeg", fix)
  else if (older(ffmpeg, minVersion)) check(false, `FFmpeg ${ffmpeg} is older than ${minVersion}`, fix)
  else if (ffprobe !== ffmpeg) check(false, `ffprobe ${ffprobe ?? "is missing and"} doesn't match FFmpeg ${ffmpeg}`, fix)
  else check(true, `FFmpeg ${ffmpeg}`)

  const list = ffmpeg ? ((await attempt(run, "ffmpeg", ["-hide_banner", "-encoders"])) ?? "") : ""
  const listed = HARDWARE_ENCODERS.filter((name) => new RegExp(`\\b${name}\\b`).test(list))
  const encoders = []
  for (const name of listed) if (os === "darwin" || (await attempt(run, "ffmpeg", encoderProbeArgs(name))) !== null) encoders.push(name)
  if (encoders.length) check(true, `hardware encoders: ${encoders.join(", ")}`)
  else if (ffmpeg) say("note  no hardware encoder in this FFmpeg, so drafts render on the CPU")

  // Homebrew's plain ffmpeg has neither (EF-37): captions go through tiles, and HDR through a LUT
  const filters = ffmpeg ? await attempt(run, "ffmpeg", ["-hide_banner", "-filters"]) : null
  if (filters && !/\bdrawtext\b/.test(filters)) say("note  this FFmpeg has no drawtext, so captions render as tiles (ED8), not burned in directly")

  const needUv = need("uv")
  if (needUv) {
    const uv = /^uv (\S+)/.exec((await attempt(run, "uv", ["--version"])) ?? "")?.[1]
    check(!!uv && !older(uv, needUv.minVersion), uv ? `uv ${uv}` : "uv", needUv.fix)
  }

  const display = platform.startsWith("darwin") ? await attempt(run, "system_profiler", ["SPDisplaysDataType"]) : null
  const metal = /Metal/.test(display ?? "")
  if (metal) check(true, "Metal")
  else if (os === "darwin") say("note  no Metal GPU found; heavy layers stay off")

  const tier = hardwareTier({ memory, metal, encoders, threads })
  say(`ok    machine: ${cpu}, ${threads} threads, ${Math.round(memory / 2 ** 30)} GB memory`)
  say(`ok    hardware tier: ${tier}`)

  const available = free(home)
  check(available >= MIN_FREE, `disk: ${(available / 1e9).toFixed(0)} GB free`, `the runtime and its cache need about ${(MIN_FREE / 1e9).toFixed(0)} GB`)

  // Without the Media Runtime, the Studio still edits on this computer's FFmpeg (fresh npm installs, or no Kriya)
  const local = Boolean(ffmpeg) && ffprobe === ffmpeg && !older(ffmpeg, minVersion)
  if (!runtime || !spec) {
    check(false, "Media Runtime", "run kriya edit setup (no Kriya account needed: a signed manifest ships with Kriya Harness)")
    if (local) say(`ok    editing on this FFmpeg ${ffmpeg}: import, cutting, captions, grading and export work now; speech-to-text (words in the transcript, dictation) needs the Media Runtime`)
  }
  else {
    check(true, `Media Runtime ${runtime.version}`)
    for (const artifact of spec.artifacts) check(executable(join(runtime.dir, artifact.id, artifact.entry), os), `${artifact.id} ${artifact.version}`, "run kriya edit setup")
    if (spec.python) {
      const { id, check: module } = spec.python
      const imported = await attempt(run, venvPython(join(runtime.dir, "python"), os), ["-c", `import ${module}`])
      check(imported !== null, `${id}: ${module}`, "run kriya edit setup")
    }
    // Windows: whisper.cpp on the Visual C++ runtime already on the PC (EQ-23); Kriya ships none of Microsoft's DLLs
    else if (os === "win32") {
      const speech = recogniser(runtime, platform, { system32 })
      if (speech.missing) say(`note  ${speech.missing}`)
      else check(true, `speech-to-text: whisper.cpp, on Microsoft's Visual C++ runtime (${VC_RUNTIME.join(", ")})`)
    }
    else say("note  this Media Runtime has no speech-to-text for this computer yet")
  }

  // Windows: rebuilt if its source changed, and proved again on every doctor run
  let confined = os !== "win32"
  if (os === "win32") {
    const proved = await sandbox({ home, run, runtime, platform, force: true })
    confined = Boolean(proved.path)
    check(confined, confined ? "Windows sandbox for FFmpeg: no network, only its own files, closed with Kriya" : "Windows sandbox", proved.missing)
    if (confined) say(proved.chrome ? `ok    Windows sandbox for Chrome (motion)${proved.loopback ? "" : ", without loopback"}` : `note  Chrome didn't run inside the Windows sandbox here${proved.chromeError ? ` (${proved.chromeError})` : ""}, so the motion layer stays off`)
  }

  const synced = syncedFolder(cwd)
  if (synced) say(`note  ${synced}`)
  // editing: "full" with the runtime, "local" on this FFmpeg alone, "none" without a usable FFmpeg (on Windows,
  // or without a proved sandbox: tool.js refuses to run FFmpeg open there)
  return { ok, ffmpeg, encoders, metal, tier, runtime: runtime?.version ?? null, editing: !local || !confined ? "none" : runtime && spec ? "full" : "local" }
}
