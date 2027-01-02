import { execFile, spawn } from "node:child_process"
import { closeSync, constants, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, extname, join, relative, resolve, sep, toNamespacedPath } from "node:path"
import { Readable } from "node:stream"

import { chromeInstalled } from "./browser.js"
import { canonicalPath as real, safeRealpath } from "./skill-switches.js"
import { findOnPath, probe, SAFE_ENV, TOOLS } from "./toolchain.js"
import { VideoError } from "./video-store.js"

// Footage (Harness 4.x, H4-42; Kriya-Tavi docs/kriya-harness/upgrade_4.0/VIDEO_SPACE_SPEC.md D10 to D12). It is read and
// never written: Kriya itself only creates files, under free names. What a Video session's commands may not write to is
// decided here (`footageOf`), held by the sandbox (plugins/video), refused by name (`harms`) and looked at afterwards
// (`stamp`, `changedSince`).

const TYPES = Object.freeze({
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska", avi: "video/x-msvideo", mts: "video/mp2t", m2ts: "video/mp2t", mxf: "application/mxf", mpg: "video/mpeg", mpeg: "video/mpeg", wmv: "video/x-ms-wmv", "3gp": "video/3gpp", braw: "video/x-braw", r3d: "video/x-r3d",
  wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/ogg", aif: "audio/aiff", aiff: "audio/aiff",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff",
})
const extOf = (name) => extname(name).slice(1).toLowerCase()
export const typeOf = (name) => (Object.hasOwn(TYPES, extOf(name)) ? TYPES[extOf(name)] : undefined)
export const kindOf = (name) => {
  const type = typeOf(name)
  return type && (type === "application/mxf" ? "video" : type.split("/")[0])
}

export const FOOTAGE = "footage"
/** Folders for what is made, never footage: the session is told to use work/ and renders/ (src/video-session.js) */
export const MADE = Object.freeze(["renders", "render", "exports", "export", "output", "out", "work", "tmp", "kriya-media"])
const SKIP = new Set(["node_modules", "dist", "build", "target", "venv"])
const MAX_FILES = 400
const MAX_SEEN = 20_000
const DEPTH = 5

/** What is at a path; undefined for nothing, a link that leads nowhere or in a circle, or what this person may not look at */
const there = (path) => {
  try {
    return statSync(path)
  } catch {
    return undefined
  }
}

/**
 * The project's media: `footage` (anything outside a folder for made things) and `made`. Names are relative, with "/".
 * `more`: there was too much to read it all.
 */
export function scan(folder) {
  const footage = []
  const made = []
  let seen = 0
  let more = false
  const walk = (dir, depth, isMade) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (++seen > MAX_SEEN || footage.length + made.length >= MAX_FILES) return void (more = true)
      if (e.name.startsWith(".")) continue
      const path = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && depth < DEPTH) walk(path, depth + 1, isMade || (depth === 0 && MADE.includes(e.name.toLowerCase())))
        continue
      }
      const kind = kindOf(e.name)
      // A link to a file on another disk is how many people keep footage; a broken one is nothing
      const st = kind && there(path)
      if (st?.isFile()) (isMade ? made : footage).push({ file: relative(folder, path).split(sep).join("/"), kind, size: st.size, at: st.mtimeMs })
    }
  }
  walk(folder, 0, false)
  made.sort((a, b) => b.at - a.at)
  return { footage, made, more }
}

/** A file the project has, by its name in `scan`: the list decides, never the path as asked */
export function mediaPath(folder, file) {
  const { footage, made } = scan(folder)
  const found = [...footage, ...made].find((m) => m.file === file)
  if (!found) throw new VideoError("That file isn't in this project.")
  return { path: join(folder, ...file.split("/")), type: typeOf(file), size: found.size }
}

/** The file for the page's player: whole, or the part it asks for */
export function mediaResponse({ path, type, size }, range) {
  const headers = { "content-type": type, "accept-ranges": "bytes", "cache-control": "no-store", "x-content-type-options": "nosniff" }
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? "")
  let [start, end, status] = [0, size - 1, 200]
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
    status = 206
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } })
    headers["content-range"] = `bytes ${start}-${end}/${size}`
  }
  headers["content-length"] = String(size ? end - start + 1 : 0)
  return new Response(size ? Readable.toWeb(createReadStream(path, { start, end })) : null, { status, headers })
}

/* ───────────────────────── what a file is ───────────────────────── */

const PROBE_MS = 8000
const known = new Map()
let running = 0
const queue = []
const next = () => {
  while (running < 4 && queue.length) {
    running++
    queue.shift()().finally(() => (running--, next()))
  }
}

const rate = (text) => {
  const [n, d = 1] = String(text ?? "").split("/").map(Number)
  const fps = n / d
  return Number.isFinite(fps) && fps > 0 && fps < 1000 ? Math.round(fps * 1000) / 1000 : undefined
}

/** ffprobe's answer in the page's words; what it doesn't say is left out */
export function readProbe(json) {
  const streams = Array.isArray(json?.streams) ? json.streams : []
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic)
  const a = streams.find((s) => s.codec_type === "audio")
  const seconds = Number(json?.format?.duration ?? v?.duration ?? a?.duration)
  const turned = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0)) % 180 === 90
  const [width, height] = turned ? [v?.height, v?.width] : [v?.width, v?.height]
  const text = (x) => (typeof x === "string" ? x.slice(0, 40) : undefined)
  return Object.fromEntries(Object.entries({
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined, width, height, fps: rate(v?.avg_frame_rate) ?? rate(v?.r_frame_rate), codec: text(v?.codec_name), colour: text(v?.color_transfer),
    audio: text(a?.codec_name), channels: Number.isInteger(a?.channels) ? a.channels : undefined, hz: Number(a?.sample_rate) || undefined,
  }).filter(([, x]) => x !== undefined))
}

/** Only what a program needs to run, and nothing of Kriya's */
const safeEnv = (env) => Object.fromEntries(SAFE_ENV.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]))

/**
 * What a file is, asked once per version of it. "ready" with `info`, "none" (no ffprobe) or "unread" (it couldn't say).
 * Only the file itself is opened: a playlist called .mp4 can't make ffprobe call an address.
 */
export function about(path, { env = process.env, run = execFile } = {}) {
  const st = there(path)
  if (!st) return Promise.resolve({ state: "unread" })
  const key = `${path}|${st.size}|${st.mtimeMs}`
  if (known.has(key)) return known.get(key)
  const tool = findOnPath(["ffprobe"], env.PATH ?? env.Path)
  if (!tool) return Promise.resolve({ state: "none" })
  const answer = new Promise((done) => {
    queue.push(
      () =>
        new Promise((free) => {
          const said = (error, stdout) => {
            free()
            let info
            try {
              info = error ? undefined : readProbe(JSON.parse(stdout))
            } catch {
              // Not JSON: it couldn't say
            }
            const out = info && Object.keys(info).length ? { state: "ready", info } : { state: "unread" }
            if (out.state !== "ready" && known.get(key) === answer) known.delete(key)
            answer.now = out
            done(out)
          }
          try {
            run(tool.path, ["-v", "error", "-protocol_whitelist", "file", "-print_format", "json", "-show_format", "-show_streams", path], { cwd: tmpdir(), env: safeEnv(env), timeout: PROBE_MS, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, said)
          } catch (error) {
            // Windows: Node throws at once for a .cmd shim or a damaged .exe, before there is an `answer` to put it in
            queueMicrotask(() => said(error))
          }
        })
    )
    queueMicrotask(next)
  })
  known.set(key, answer)
  if (known.size > 2000) known.delete(known.keys().next().value)
  return answer
}

/** The project as the page shows it: every file, with what is known of it by now, and how many are still being read */
export async function look(folder, { env = process.env, waitMs = 1500 } = {}) {
  const found = scan(folder)
  const all = [...found.footage, ...found.made].filter((m) => m.kind !== "image")
  const asked = all.map((m) => ({ m, answer: about(join(folder, ...m.file.split("/")), { env }) }))
  await Promise.race([Promise.all(asked.map((x) => x.answer)), new Promise((r) => setTimeout(r, waitMs))])
  let reading = 0
  for (const { m, answer } of asked) {
    const now = answer.now ?? (await Promise.race([answer, undefined]))
    if (now) Object.assign(m, now.state === "ready" ? now.info : { unread: now.state })
    else reading++
  }
  return { ...found, reading }
}

/* ───────────────────────── a file the person drops ───────────────────────── */

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
/** A name that is a name on every system; undefined for what isn't media */
export function cleanName(name) {
  const last = String(name ?? "").split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^[.\s]+|[.\s]+$/g, "")
  const ext = extname(last)
  const stem = last.slice(0, -ext.length || undefined).slice(0, 120)
  return stem && kindOf(last) ? `${RESERVED.test(last) ? "_" : ""}${stem}${ext}` : undefined
}

export const MAX_UPLOAD = 32 * 1024 ** 3
const RESERVE = 512 * 1024 ** 2
function available(dir) {
  const { bavail, bsize } = statfsSync(dir)
  const bytes = bavail * bsize - RESERVE
  if (!Number.isFinite(bytes) || bytes <= 0) throw new VideoError("This disk doesn't have room for that file.")
  return bytes
}

/** Whether a file may come. Asked before it is sent too: DSH drops the answer to a stream that is refused unread */
export function mayReceive(folder, name, size) {
  const safe = cleanName(name)
  if (!safe) throw new VideoError("That isn't a video, sound or picture file Kriya knows.")
  if (size === 0) throw new VideoError("That file is empty.")
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > MAX_UPLOAD))
    throw new VideoError("Invalid size or insufficient room. Upload at most 32 GiB.")
  const dir = join(folder, FOOTAGE)
  mkdirSync(dir, { recursive: true })
  if (lstatSync(dir).isSymbolicLink() && !safeRealpath(dir).startsWith(safeRealpath(folder) + sep)) throw new VideoError("footage/ is a link to another place. Copy the file there yourself.")
  const limit = Math.min(MAX_UPLOAD, available(dir))
  if (size > limit) throw new VideoError("This disk doesn't have room for that file.")
  return { safe, dir, limit }
}

/** Copies what arrives into footage/ under a free name. Nothing that is there is replaced; a copy that breaks off is taken away */
export async function receive(folder, name, body, { size } = {}) {
  const { safe, dir, limit } = mayReceive(folder, name, size)
  const ext = extname(safe)
  let fd
  let path
  for (let n = 1; fd === undefined; n++) {
    path = join(dir, n === 1 ? safe : `${safe.slice(0, -ext.length)} ${n}${ext}`)
    try {
      fd = openSync(path, "wx", 0o644)
    } catch (error) {
      if (error.code !== "EEXIST" || n > 999) throw error
    }
  }
  let whole = false
  let got = 0
  try {
    for await (const chunk of body ?? []) {
      if (!(chunk instanceof Uint8Array)) throw new VideoError("Expected media bytes.")
      got += chunk.byteLength
      if (size !== undefined && got > size) throw new VideoError("The file exceeded its declared size.")
      if (got > limit || chunk.byteLength > available(dir)) throw new VideoError("Upload limit reached or insufficient room.")
      for (let at = 0; at < chunk.length; ) {
        const written = writeSync(fd, chunk, at)
        if (!written) throw new VideoError("The disk stopped accepting media.")
        at += written
      }
    }
    if (size !== undefined && got !== size) throw new VideoError("The file didn't arrive whole, so it was taken away again.")
    if (!got) throw new VideoError("That file is empty.")
    whole = true
  } finally {
    try {
      closeSync(fd)
    } finally {
      if (!whole) rmSync(path, { force: true })
    }
  }
  return { file: `${FOOTAGE}/${basename(path)}`, size: got }
}

/** The same for a file on this computer, by its path (`kriya video footage --add`) */
export function takeIn(folder, from) {
  const safe = cleanName(basename(from))
  if (!safe || !statSync(from, { throwIfNoEntry: false })?.isFile()) throw new VideoError(`${from} isn't a video, sound or picture file Kriya knows.`)
  mkdirSync(join(folder, FOOTAGE), { recursive: true })
  const ext = extname(safe)
  for (let n = 1; ; n++) {
    const file = n === 1 ? safe : `${safe.slice(0, -ext.length)} ${n}${ext}`
    try {
      copyFileSync(from, join(folder, FOOTAGE, file), constants.COPYFILE_EXCL)
      return { file: `${FOOTAGE}/${file}` }
    } catch (error) {
      if (error.code !== "EEXIST" || n > 999) throw error
    }
  }
}

/* ───────────────────────── tools ───────────────────────── */

const HINTS = {
  ffmpeg: { darwin: "brew install ffmpeg", win32: "winget install Gyan.FFmpeg", linux: "sudo apt install ffmpeg" },
  whisper: { darwin: "brew install whisper-cpp", win32: "pipx install openai-whisper", linux: "pipx install openai-whisper" },
  manim: { darwin: "pipx install manim", win32: "pipx install manim", linux: "pipx install manim" },
  motion: { darwin: "npm init @motion-canvas@latest", win32: "npm init @motion-canvas@latest", linux: "npm init @motion-canvas@latest" },
}
const FOR = {
  ffmpeg: ["FFmpeg", "cuts, joins and renders"], ffprobe: ["ffprobe", "reads length, size and sound"], whisper: ["Whisper", "turns speech into text"], chrome: ["Chrome", "renders graphics made with HTML"],
  node: ["Node", "runs graphics made with code"], motion: ["Motion Canvas", "animations written as code"], manim: ["Manim", "diagrams and maths in motion"],
}
// Known to Video alone: in no coding domain, so `kriya doctor` doesn't look for them
const OURS = { ...TOOLS, ffprobe: { bins: ["ffprobe"], version: TOOLS.ffmpeg.version }, whisper: { bins: ["whisper-cli", "whisper", "whisper-cpp", "mlx_whisper", "whisper-ctranslate2"] }, manim: { bins: ["manim"] } }
export const NEEDED = Object.freeze(["ffmpeg", "ffprobe", "whisper", "chrome"])

const motionIn = (folder) => {
  try {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))
    return { ...dependencies, ...devDependencies }["@motion-canvas/core"]
  } catch {
    return undefined
  }
}

let looked
/** What is on this computer, in one line each; asked again after a minute, or at once with `fresh` */
export async function readiness({ folder, env = process.env, platform = process.platform, look = probe, chrome = chromeInstalled, fresh = false, now = Date.now } = {}) {
  if (fresh || !looked || now() - looked.at > 60_000) looked = { at: now(), tools: await look(["ffmpeg", "ffprobe", "whisper", "node", "manim"], { env, tools: OURS }) }
  const { tools } = looked
  const system = platform === "darwin" || platform === "win32" ? platform : "linux"
  return Object.keys(FOR).map((id) => {
    const motion = id === "motion" && folder ? motionIn(folder) : undefined
    const state = id === "chrome" ? (chrome() ? "ready" : "missing") : id === "motion" ? (motion ? "ready" : "missing") : (tools[id]?.state ?? "missing")
    const hint = HINTS[id === "ffprobe" ? "ffmpeg" : id]?.[system]
    const version = id === "motion" ? String(motion ?? "").replace(/^[^\d]*/, "") : tools[id]?.version
    return { id, name: FOR[id][0], what: FOR[id][1], needed: NEEDED.includes(id), state, ...(version && { version }), ...(state !== "ready" && (hint ? { hint } : { get: id === "chrome" ? "google.com/chrome" : "nodejs.org" })) }
  })
}

/* ───────────────────────── what may not be written ───────────────────────── */

const FOLDS = process.platform === "darwin" || process.platform === "win32"
const fold = (path) => (FOLDS ? path.toLowerCase() : path)

// A link and what it leads to: writing through either changes the original
const withTargets = (paths) => [...new Set(paths.flatMap((p) => [p, real(p)]))]
const inFootage = (f) => f.file.startsWith(`${FOOTAGE}/`)
const pathIn = (root, file) => join(root, ...file.split("/"))

/** Media in the project outside footage/ and outside the folders for made things: originals too, as of now */
export const strays = (folder) => withTargets(scan(real(folder)).footage.filter((f) => !inFootage(f)).map((f) => pathIn(real(folder), f.file)))

/** footage/ as a whole, also what is dropped into it later, and what its links lead to */
export function footageDir(folder) {
  const root = real(folder)
  const dir = join(root, FOOTAGE)
  if (!existsSync(dir)) return []
  return withTargets([dir, ...scan(root).footage.filter(inFootage).map((f) => pathIn(root, f.file)).filter((p) => lstatSync(p).isSymbolicLink())])
}

/** The original `path` would touch: itself, or one it is above (for what takes away whole folders) */
export function hits(path, originals, { above = false } = {}) {
  const at = fold(resolve(path))
  const also = fold(real(path))
  return originals.find((o) => [at, also].some((p) => p === fold(o) || p.startsWith(fold(o) + sep) || (above && fold(o).startsWith(p.endsWith(sep) ? p : p + sep))))
}

/** Words of a command line, quotes taken off; operators stand alone, "&" too: the shell's "meanwhile", PowerShell's "run this". Good enough to name a target, not a shell */
function wordsOf(command) {
  const out = []
  const re = /\s*(?:(\d?>>?\|?|&>>?|&&|&(?=\s|$)|\|\||[;|\n])|((?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\;|&<>]|&(?![&>\s]|$))+)|(<+&?|&|\\))/gy
  for (let m; (m = re.exec(command)); ) out.push(m[1] ? { op: m[1] } : { word: (m[2] ?? "").replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, d, s, e) => (d !== undefined ? d.replace(/\\(["\\$`])/g, "$1") : (s ?? e))) })
  return out
}

const TAKES_AWAY = /^(?:rm|rmdir|unlink|shred|truncate|mv|del|erase|rd|move|ren|remove-item|move-item|rename-item|clear-content|set-content|add-content|out-file|tee|tee-object|trash|mogrify|exiftool)$/i
const TO_LAST = /^(?:cp|install|ditto|rsync|copy|copy-item|robocopy|xcopy|ln|sox)$/i
const WRAPS = /^(?:sudo|nice|time|nohup|env|command|exec|xargs|then|do|else)$/

/**
 * The original a command names as something to change, or undefined. For a clear answer before it runs, and for systems
 * whose sandbox can't close one file; the sandbox itself doesn't read commands (`wallAround`).
 */
export function harms(command, originals, cwd) {
  if (!originals.length) return undefined
  let at = cwd
  const path = (word) => resolve(at, /^~(?=$|[\\/])/.test(word) ? homedir() + word.slice(1) : word)
  const touches = (word, above) => {
    if (!word) return undefined
    if (!/[*?[]/.test(word)) return hits(path(word), originals, { above })
    // A pattern inside a folder that is closed as a whole
    const within = hits(path(word.slice(0, word.search(/[*?[]/)).replace(/[^\\/]*$/, "") || "."), originals)
    if (within) return within
    // The shell fills a pattern in: does it take in an original?
    const re = new RegExp(`^${fold(path(word)).replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*\*?/g, "[^/\\\\]*").replace(/\?/g, "[^/\\\\]").replace(/\[(?!\^)/g, "[")}`)
    try {
      return originals.find((o) => re.test(fold(o)))
    } catch {
      return undefined
    }
  }
  let part = []
  const judge = () => {
    const words = part.map((w) => w.word)
    part = []
    while (words.length && (WRAPS.test(words[0]) || /^\w+=/.test(words[0]))) words.shift()
    const program = basename(words[0] ?? "").replace(/\.exe$/i, "")
    const args = words.slice(1)
    if (program === "cd" || program === "pushd" || /^set-location$/i.test(program)) {
      if (args[0]) at = path(args[0])
      return undefined
    }
    const plain = args.filter((a) => !/^-/.test(a))
    if (TAKES_AWAY.test(program)) return plain.map((a) => touches(a, true)).find(Boolean)
    if (program === "find" && args.some((a) => /^-(?:delete|exec|execdir|ok)$/.test(a))) return args.includes("-delete") || args.some((a) => TAKES_AWAY.test(basename(a))) ? plain.map((a) => touches(a, true)).find(Boolean) : undefined
    if (TO_LAST.test(program)) return touches(plain.at(-1))
    if (/^(?:ba|z|da)?sh$/.test(program) && args.some((a) => /^-\w*c$/.test(a))) return harms(plain[0], originals, at)
    // cmd /c "…", powershell -Command …: all that follows is the command
    const from = /^(?:cmd|powershell|pwsh)$/i.test(program) ? args.findIndex((a) => /^(?:\/c|-c|-command)$/i.test(a)) : -1
    if (from !== -1) return harms(args.slice(from + 1).join(" "), originals, at)
    if (program === "dd") return touches(args.find((a) => a.startsWith("of="))?.slice(3))
    if (/^(?:sed|perl)$/.test(program) && args.some((a) => /^-\w*i/.test(a))) return plain.map((a) => touches(a)).find(Boolean)
    // ffmpeg writes every file it isn't told to read
    if (/^(?:ffmpeg|avconv)$/.test(program)) return args.filter((a, i) => args[i - 1] !== "-i" && !a.startsWith("-")).map((a) => (/[*?[]/.test(a) ? undefined : touches(a))).find(Boolean)
    return undefined
  }
  // PowerShell's "\\" is part of a path, not a way to escape
  const words = wordsOf(sep === "/" ? String(command ?? "") : String(command ?? "").replaceAll("\\", "/"))
  for (let i = 0; i < words.length; i++) {
    const { op } = words[i]
    if (op === undefined) part.push(words[i])
    else if (op.includes(">")) {
      const found = touches(words[++i]?.word)
      if (found) return found
    } else {
      const found = judge()
      if (found) return found
    }
  }
  return judge()
}

/** Size and time of every original now, to see afterwards whether a command changed one */
export function stamp(originals) {
  const out = new Map()
  const add = (path) => {
    const st = statSync(path, { throwIfNoEntry: false })
    if (st?.isDirectory()) for (const f of scan(path).footage) out.set(join(path, ...f.file.split("/")), `${f.size}:${f.at}`)
    else if (st) out.set(path, `${st.size}:${st.mtimeMs}`)
  }
  originals.forEach(add)
  return out
}
/** The originals that are gone or not what they were; new files in footage/ are no harm */
export function changedSince(before) {
  return [...before].filter(([path, was]) => {
    const st = statSync(path, { throwIfNoEntry: false })
    return !st || `${st.size}:${st.mtimeMs}` !== was
  }).map(([path]) => path)
}

export const inside = (folder, path) => relative(real(folder), path).split(sep).join("/") || basename(dirname(path))

// Private, local decoding. Limit demuxers too: a renamed playlist must not
// turn a single approved file into a list of other files to open.
export const mediaInput = (path) => [
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,matroska,webm,avi,mxf,mpegts,mpeg,wav,mp3,flac,ogg,aac",
  "-i",
  toNamespacedPath(resolve(path)),
]
export function mediaTool(name, args, { signal, limit = 128 * 1024 * 1024, consume, input, env = process.env } = {}) {
  const tool = findOnPath([name], env.PATH ?? env.Path)
  if (!tool) return Promise.reject(Error("Missing " + name))
  return new Promise((resolve, reject) => {
    const child = spawn(tool.path, args, { cwd: tmpdir(), env: safeEnv(env), signal, timeout: 900000, windowsHide: true })
    const parts = []
    let log = "",
      size = 0
    child.on("error", reject)
    child.stdin.on("error", () => {})
    child.stdin.end(input)
    child.stderr.on("data", (chunk) => {
      log = (log + chunk).slice(-65536)
    })
    child.stdout.on("data", (chunk) => {
      if (consume) return consume(chunk)
      size += chunk.length
      if (size > limit) {
        child.kill()
        reject(Error("Media output limit"))
        return
      }
      parts.push(chunk)
    })
    child.on("close", (code) => (code === 0 ? resolve({ data: Buffer.concat(parts), log }) : reject(Error("Media decode failed"))))
  })
}

export async function probeFrames(path, { stream = 0, ...options } = {}) {
  const probe = async (args) => {
    const { data, log } = await mediaTool("ffprobe", ["-v", "error", ...args, ...mediaInput(path)], options)
    if (log.trim()) throw Error("Unreadable stream")
    return data
  }
  const { streams } = JSON.parse(await probe(["-show_streams", "-of", "json"]))
  const v = streams.filter((s) => s.codec_type === "video" && !s.disposition?.attached_pic)[stream]
  if (!v) throw Error("Missing video")
  const timeBase = v.time_base.split("/").map(Number)
  if (timeBase.length !== 2 || !timeBase.every((n) => Number.isSafeInteger(n) && n > 0)) throw Error("Invalid time base")
  const data = await probe([
    "-select_streams",
    String(v.index),
    "-show_frames",
    "-show_entries",
    "frame=pts,duration,pkt_duration",
    "-of",
    "compact=p=0",
  ])
  const pts = []
  let duration
  for (const line of data.toString().split("\n")) {
    if (!line.startsWith("pts=")) continue
    const n = Number(line.split("|", 1)[0].slice(4))
    if (!Number.isSafeInteger(n) || n <= pts.at(-1)) throw Error("Ambiguous presentation time")
    pts.push(n)
    duration = Number(/(?:^|\|)(?:pkt_)?duration=(\d+)/.exec(line)?.[1])
  }
  const end = pts.at(-1) + duration
  if (!pts.length || !Number.isSafeInteger(end) || duration <= 0) throw Error("Missing frame duration")
  const rotation = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0)
  const turned = Math.abs(rotation) % 180 === 90
  const aspect = (v.sample_aspect_ratio || "1:1").split(":").map(Number)
  return {
    pts,
    end,
    stream: v.index,
    timeBase,
    rotation,
    displaySize: turned ? [v.height, v.width] : [v.width, v.height],
    pixelAspect: turned ? aspect.reverse() : aspect,
    audio: streams
      .filter((s) => s.codec_type === "audio")
      .map(({ index, start_pts, time_base, channels, sample_rate }) => ({ index, start_pts, time_base, channels, sample_rate })),
  }
}

// One decoder pass even for a long take. Backpressure bounds memory while a
// completed shard and its contact sheet are verified and published.
export async function* sampledFrames(path, stream, select, { signal, env = process.env } = {}) {
  const tool = findOnPath(["ffmpeg"], env.PATH ?? env.Path)
  if (!tool) throw Error("Missing decoder")
  const child = spawn(
    tool.path,
    [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      ...mediaInput(path),
      "-map",
      "0:" + stream,
      "-vf",
      "select=" + select + ",scale=160:-2",
      "-fps_mode",
      "passthrough",
      "-f",
      "image2pipe",
      "-c:v",
      "mjpeg",
      "-q:v",
      "3",
      "-threads",
      "1",
      "-",
    ],
    { cwd: tmpdir(), env: safeEnv(env), signal, timeout: 900000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  )
  const done = new Promise((resolve) => {
    child.on("error", () => resolve(false))
    child.on("close", (code) => resolve(code === 0))
  })
  let buffer = Buffer.alloc(0)
  const end = Buffer.from([255, 217])
  try {
    for await (const chunk of child.stdout) {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > 2097152) throw Error("Oversize frame")
      let i
      while ((i = buffer.indexOf(end)) >= 0) {
        if (buffer.readUInt16BE(0) !== 0xffd8) throw Error("Invalid frame")
        yield buffer.subarray(0, i + 2)
        buffer = buffer.subarray(i + 2)
      }
    }
    if (!(await done) || buffer.length) throw Error("Incomplete decode")
  } finally {
    if (child.exitCode === null) child.kill()
  }
}
