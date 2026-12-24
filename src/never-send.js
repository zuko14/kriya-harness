import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import { MAX_FILE_BYTES, projectFiles } from "./egress.js"
import { gitSync } from "./git.js"
import { kriyaHome, writeAtomic } from "./paths.js"
import { canonicalPath } from "./skill-switches.js"

// Harness 4.0 H4-07: the person's never-send list, files and folders whose content no model and no connector gets.
// Only the person changes it (`kriya sent never`). Three layers, all in or beside plugins/keyguard:
// - a tool call that names such a path is refused;
// - the agent's shell can't open it (macOS's sandbox, Linux's bubblewrap), so no program it runs can print it;
// - its text is taken out of every tool result and every request, whoever returned it, also as base64, base64url or
//   hex (Harness 4.x F4-11).
// shortcut: on Windows, under Landlock and with full access there is no second layer: a program that compresses,
// encrypts or otherwise rewrites the text before printing it gets through there. This catches accidents; the wall is
// the sandbox. Names aren't hidden, only content.

export const NOT_SENT = "[not sent: on your never-send list]"
export const NEVER_NOTE = "That path is on the person's never-send list, so its content goes to no model, whichever tool asks. Work without it, or tell the person what you'd need to know from it."

const foldsCase = process.platform === "darwin" || process.platform === "win32"
const folded = (path) => (foldsCase ? path.toLowerCase() : path)
/** The one spelling of a path: real names where it exists, on a disk that ignores case too */
const real = (path) => {
  try {
    return realpathSync.native(path)
  } catch {
    return canonicalPath(path)
  }
}

/* ───────────────────────────── the list ───────────────────────────── */

const fileOf = (home) => join(home, "egress", "never.json")
/** @returns {string[]} whole paths, sorted. Throws when there is a list that can't be read: it isn't an empty one */
export function readNever(home = kriyaHome()) {
  let text
  try {
    text = readFileSync(fileOf(home), "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw new Error(`Your never-send list can't be read (${error.code}), so nothing is sent: ${fileOf(home)}`)
  }
  try {
    const { paths } = JSON.parse(text)
    if (paths.every((p) => typeof p === "string" && isAbsolute(p))) return paths
  } catch {
    // Said below
  }
  throw new Error(`Your never-send list is damaged, so nothing is sent. Repair it, or delete it and add the paths again: ${fileOf(home)}`)
}
function writeNever(paths, home) {
  mkdirSync(join(home, "egress"), { recursive: true, mode: 0o700 })
  writeAtomic(fileOf(home), `${JSON.stringify({ version: 1, paths: [...new Set(paths)].sort() }, null, 2)}\n`)
}
const given = (path, cwd) => {
  const text = String(path ?? "").trim()
  if (!text) throw new RangeError("Which file or folder?")
  return real(resolve(cwd, /^~[\\/]/.test(text) ? join(homedir(), text.slice(2)) : text))
}
export function addNever(path, cwd = process.cwd(), home = kriyaHome()) {
  const full = given(path, cwd)
  if (dirname(full) === full) throw new RangeError("That's the whole disk. Choose a folder in it.")
  writeNever([...readNever(home), full], home)
  return full
}
export function removeNever(path, cwd = process.cwd(), home = kriyaHome()) {
  const full = given(path, cwd)
  const list = readNever(home)
  if (!list.some((p) => folded(p) === folded(full))) throw new RangeError(`${full} isn't on the list.`)
  writeNever(list.filter((p) => folded(p) !== folded(full)), home)
  return full
}

const within = (path, list) => {
  const p = folded(path)
  return list.some((l) => p === folded(l) || p.startsWith(folded(l.endsWith(sep) ? l : `${l}${sep}`)))
}
/** Whether a path is on the list or in a folder that is */
export const isNever = (path, list) => list.length > 0 && (within(resolve(path), list) || within(real(path), list))

/* ───────────────────────────── the call ───────────────────────────── */

const SHELL = /^(?:bash|pwsh|terminal|terminal_send|run_code|workflow)$/
const PATH_KEY = /path|file|dir|folder|cwd|root|pattern|glob|include|url|uri|source|src|target|image/i
/** A refusal for a tool call that names a path on the list; undefined for any other */
export function neverGuard(exec, cwd, list) {
  if (!list.length) return undefined
  const args = exec?.arguments
  if (!args || typeof args !== "object") return undefined
  const base = typeof args.workdir === "string" ? resolve(cwd, args.workdir) : cwd
  const hits = (word) => {
    // Looking at a \\server\share path on Windows would sign in to that server
    if (!word || word.length > 2000 || word.includes("\0") || (process.platform === "win32" && /^[\\/]{2}/.test(word))) return false
    let path = word
    if (/^file:\/\//i.test(word)) {
      try {
        path = fileURLToPath(word)
      } catch {
        return false
      }
    } else if (/^~[\\/]/.test(word)) path = join(homedir(), word.slice(2))
    // What stands before a wildcard is the folder it looks in
    const star = path.search(/[*?[{]/)
    if (star >= 0) path = path.slice(0, star)
    return Boolean(path) && isNever(isAbsolute(path) ? path : resolve(base, path), list)
  }
  const words = (text) => text.split(/[\s"'`;|&<>()=,]+/).flatMap((w) => [w, ...(/^[A-Za-z]:[\\/]/.test(w) ? [] : w.split(":"))])
  const foreign = /^mcp_/.test(exec.name ?? "")
  const look = (value, key) => {
    if (Array.isArray(value)) return value.some((v) => look(v, key))
    if (value && typeof value === "object") return Object.entries(value).some(([k, v]) => look(v, k))
    if (typeof value !== "string") return false
    // In a command, a bare word (`keep it secret`) is no path; its text would still be taken out
    if (SHELL.test(exec.name ?? "") && !/^(?:workdir|description)$/.test(key)) return words(value).some((w) => /[\\/.]/.test(w) && hits(w))
    if (foreign) return hits(value) || words(value).some((w) => /[\\/]/.test(w) && hits(w))
    return PATH_KEY.test(key) && hits(value)
  }
  return look(args, "") ? NEVER_NOTE : undefined
}

/* ───────────────────────────── the shell's wall ───────────────────────────── */

/**
 * DSH's confined command line with the listed paths closed as well; the same object when there is nothing to close or
 * this system's runner can't.
 * @param {{ argv: string[] }} confined what ctx.sandbox.confine returned
 * @param {{ writes?: boolean }} [only] `writes`: the paths stay readable and can't be changed (footage, H4-42)
 */
export function wallAround(confined, list, { writes = false } = {}) {
  if (!list.length) return confined
  const [runner = "", ...rest] = confined.argv
  const end = rest.indexOf("--")
  if (basename(runner) === "bwrap" && end >= 0) {
    // After DSH's own mounts, so nothing it binds shows them again. What doesn't exist can't be mounted over
    const hide = list.flatMap((path) => {
      const found = statSync(path, { throwIfNoEntry: false })
      // bwrap mounts nothing over a link; what it leads to is on the list too (withTargets, src/video-footage.js)
      if (writes) return !found || lstatSync(path).isSymbolicLink() ? [] : ["--ro-bind", path, path]
      return !found ? [] : found.isDirectory() ? ["--tmpfs", path, "--remount-ro", path] : ["--ro-bind", "/dev/null", path]
    })
    return hide.length ? { ...confined, argv: [runner, ...rest.slice(0, end), ...hide, ...rest.slice(end)] } : confined
  }
  if (basename(runner) === "sandbox-exec" && rest[0] === "-p") {
    const quoted = (path) => `"${path.replace(/[\\"]/g, "\\$&")}"`
    // A folder above it that moves would take it to a path that isn't closed
    const above = new Set()
    for (const path of list) for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) above.add(dir)
    // Seatbelt's last matching rule decides, so these stand after DSH's own
    const closed = `(deny ${writes ? "" : "file-read-data "}file-write* file-link ${list.map((p) => `(subpath ${quoted(p)})`).join(" ")})${above.size ? ` (deny file-write-unlink ${[...above].map((p) => `(literal ${quoted(p)})`).join(" ")})` : ""}`
    return { ...confined, argv: [runner, "-p", `${rest[1]} ${closed}`, ...rest.slice(2)] }
  }
  return confined
}

/* ───────────────────────────── its text ───────────────────────────── */

const GRAM = 12
const RUN = 24
const LINE = 8
const MAX_TEXT = 4 * 1024 * 1024
// A first look before a text is cut out to be looked up: the four characters at a place, as one of 2^18 bits. It never
// misses, and spares nearly every place a slice and two lookups
const BITS = 1 << 18
const four = (text, i) => (((((text.charCodeAt(i) * 31 + text.charCodeAt(i + 1)) | 0) * 31 + text.charCodeAt(i + 2)) | 0) * 31 + text.charCodeAt(i + 3)) & (BITS - 1)
const wordy = (ch) => ch !== undefined && /[\p{L}\p{N}_]/u.test(ch)
const inJson = (text) => JSON.stringify(text).slice(1, -1)

/* ───────────────────────────── its encodings ───────────────────────────── */

// Runs that could be an encoding: base64 or hex, also wrapped over lines (as they are, or inside JSON), and hex in
// groups as od and xxd print it
const BLOBS = [/[A-Za-z0-9+/_=-]{16,}(?:(?:[ \t]*(?:\r?\n|\\r\\n|\\n))+[ \t]*[A-Za-z0-9+/_=-]+)*/g, /(?<![A-Za-z0-9])[0-9A-Fa-f]{2,4}(?:(?:[ \t]+|\r?\n|\\n)[0-9A-Fa-f]{2,4}(?![A-Za-z0-9])){7,}/g]

/** A run without what wraps it, and where each character stood */
function packed(run, from) {
  let text = ""
  const at = []
  for (let i = 0; i < run.length; i++) {
    const c = run[i]
    if (c === "\\" && (run[i + 1] === "n" || run[i + 1] === "r")) i++
    else if (c !== " " && c !== "\t" && c !== "\r" && c !== "\n" && c !== "=") {
      text += c
      at.push(from + i)
    }
  }
  return { text, at }
}

/** Whether a key's worth of letters at a place has five different ones */
function varied(text, at) {
  let found = ""
  for (let k = at; k < at + GRAM && found.length < 5; k++) if (!found.includes(text[k])) found += text[k]
  return found.length === 5
}

/**
 * Where the listed bytes stand in a text as base64 (any of its three alignments, so a part of a file too), base64url
 * or hex. A short file or line is known only as a whole run.
 * @param {Buffer[]} raws the files' bytes
 */
function encodings(raws, shared) {
  const forms = []
  const whole = new Set()
  const unpadded = (b) => b.toString("base64").replace(/=+$/, "")
  for (const raw of raws) {
    for (let skip = 0; skip < 3; skip++) forms.push(unpadded(raw.subarray(skip)))
    forms.push(raw.toString("hex"))
    for (const piece of [raw.toString("utf8"), ...raw.toString("utf8").split("\n")]) {
      const line = piece.replace(/\r$/, "")
      if (line.length < LINE || line.length > 200 || shared.has(line.trim())) continue
      // With and without the line end a command like echo adds
      for (const bytes of [Buffer.from(line), Buffer.from(`${line}\n`)]) whole.add(unpadded(bytes)).add(bytes.toString("hex"))
    }
  }
  // Numbers for keys and places: strings and pairs would cost hundreds of megabytes at the list's 4 MB
  const grams = new Map()
  const seen = new Uint8Array(BITS)
  const hashed = (run, at) => {
    let h = 0
    for (let k = at; k < at + GRAM; k++) h = (Math.imul(h, 31) + run.charCodeAt(k)) | 0
    return h
  }
  const PLACES = 2 ** 25 // beyond any form's length
  forms.forEach((form, id) => {
    for (let at = 0; at + GRAM <= form.length; at += GRAM) {
      // Zeros and runs of spaces encode to the same few letters in every file
      if (!varied(form, at)) continue
      seen[four(form, at)] = 1
      const key = hashed(form, at)
      if (!grams.has(key)) grams.set(key, id * PLACES + at)
    }
  })

  // `run` is a stretch of `at`'s text starting at its `first` character
  const look = (run, at, out, first = 0) => {
    for (let i = 0; i + GRAM <= run.length; i++) {
      if (!seen[four(run, i)]) continue
      const place = grams.get(hashed(run, i))
      if (place === undefined) continue
      const form = forms[Math.floor(place / PLACES)]
      const from = place % PLACES
      if (!form.startsWith(run.slice(i, i + GRAM), from)) continue
      let back = 0
      while (i - back > 0 && from - back > 0 && run[i - back - 1] === form[from - back - 1]) back++
      let on = GRAM
      while (i + on < run.length && from + on < form.length && run[i + on] === form[from + on]) on++
      if (back + on < RUN) continue
      out.push([at[first + i - back], at[first + i + on - 1] + 1])
      i += on - 1
    }
  }
  // As standard base64 whichever alphabet it came in
  const standard = (run) => run.replaceAll("-", "+").replaceAll("_", "/")
  return (text) => {
    const out = []
    // A short file or line, encoded by itself: the whole word
    if (whole.size) for (const m of text.matchAll(/[A-Za-z0-9+/_-]{11,}={0,2}/g)) if (whole.has(standard(m[0].replace(/=+$/, ""))) || whole.has(m[0].toLowerCase())) out.push([m.index, m.index + m[0].length])
    for (const blob of BLOBS)
      for (const m of text.matchAll(blob)) {
        const run = packed(m[0], m.index)
        look(standard(run.text), run.at, out)
        // Hex in either case, wherever a long stretch of it stands: the words around a run are part of it
        for (const part of run.text.matchAll(/[0-9A-Fa-f]{24,}/g)) look(part[0].toLowerCase(), run.at, out, part.index)
      }
    return out
  }
}

/** What takes these texts out: `(text) => text`, the same string when none of them is in it */
export function withholder(docs, elsewhere = () => new Set(), raws = docs.map((d) => Buffer.from(d))) {
  if (!docs.length) return (text) => text
  const lines = new Set(docs.flatMap((d) => d.split("\n").map((l) => l.trim())).filter((l) => l.length >= LINE))
  // A line the project's other files have too isn't this file's to hide
  const shared = elsewhere(lines)
  const short = new Set(docs.flatMap((d) => d.split("\n").map((l) => l.trim())).filter((l) => l && l.length < LINE))
  const starts = new Map()
  for (const line of lines) {
    if (shared.has(line)) continue
    for (const form of new Set([line, inJson(line)])) {
      const key = form.slice(0, LINE)
      if (!starts.has(key)) starts.set(key, [])
      starts.get(key).push(form)
    }
  }
  const grams = new Map()
  // As it is, and as it stands inside JSON, where a line ends in the two characters \\n
  const kinds = docs.flatMap((d) => [[d, "\n", shared], [inJson(d), "\\n", new Set([...shared].map(inJson))]])
  const forms = kinds.map(([doc]) => doc)
  kinds.forEach(([doc, end, others], id) => {
    for (let at = 0; at + GRAM <= doc.length; at += GRAM) {
      const before = doc.lastIndexOf(end, at)
      const to = doc.indexOf(end, at + GRAM - 1)
      const touched = doc.slice(before < 0 ? 0 : before + end.length, to < 0 ? doc.length : to).split(end).map((l) => l.trim()).filter(Boolean)
      if (!touched.length || touched.every((l) => others.has(l))) continue
      const gram = doc.slice(at, at + GRAM)
      if (!grams.has(gram)) grams.set(gram, [])
      if (grams.get(gram).length < 50) grams.get(gram).push([id, at])
    }
  })
  const seen = new Uint8Array(BITS)
  for (const key of [...grams.keys(), ...starts.keys()]) seen[four(key, 0)] = 1
  const encoded = encodings(raws, shared)

  return (text) => {
    if (typeof text !== "string" || text.length < LINE) return text
    const hidden = []
    let until = 0
    for (let i = 0; i + LINE <= text.length; i++) {
      if (!seen[four(text, i)]) continue
      for (const [id, at] of grams.get(text.slice(i, i + GRAM)) ?? []) {
        const doc = forms[id]
        let back = 0
        while (i - back > 0 && at - back > 0 && text[i - back - 1] === doc[at - back - 1]) back++
        let on = GRAM
        while (i + on < text.length && at + on < doc.length && text[i + on] === doc[at + on]) on++
        if (back + on >= RUN) (hidden.push([i - back, i + on]), (until = Math.max(until, i + on)))
      }
      for (const line of starts.get(text.slice(i, i + LINE)) ?? []) if (text.startsWith(line, i) && !(wordy(line[0]) && wordy(text[i - 1])) && !(wordy(line.at(-1)) && wordy(text[i + line.length]))) (hidden.push([i, i + line.length]), (until = Math.max(until, i + line.length)))
      if (until - GRAM > i) i = until - GRAM
    }
    hidden.push(...encoded(text))
    if (!hidden.length) return text
    hidden.sort((a, b) => a[0] - b[0])
    // A line too short to know by itself, beside one that was hidden: the same file went on there
    const rows = []
    for (const m of text.matchAll(/(?:(?!\\r?\\n|\r?\n)[\s\S])+/g)) rows.push([m.index, m.index + m[0].length])
    const isHidden = rows.map(([from, to]) => hidden.some(([a, b]) => a < to && b > from))
    const spread = (i, by) => {
      for (let k = i + by; k >= 0 && k < rows.length && !isHidden[k]; k += by) {
        const row = text.slice(...rows[k])
        const bare = row.replace(/^.*?\d+\s*[:|→\t-]\s?/, "").trim()
        const said = [row.trim(), bare, row.replace(/^\s*[+\->]\s?/, "").trim()].find((t) => short.has(t))
        if (said === undefined) return
        isHidden[k] = true
        const at = rows[k][0] + row.lastIndexOf(said)
        hidden.push([at, at + said.length])
      }
    }
    isHidden.slice().forEach((yes, i) => yes && (spread(i, -1), spread(i, 1)))
    hidden.sort((a, b) => a[0] - b[0])
    let out = ""
    let done = 0
    for (const [from, to] of hidden) {
      if (to <= done) continue
      if (from > done || !out.endsWith(NOT_SENT)) out += text.slice(done, from) + NOT_SENT
      done = to
    }
    return out + text.slice(done)
  }
}

/** Every text a path on the list held in a commit, a branch or a stash of the repository */
function pastTexts(root, list) {
  const git = (args, input) => gitSync(args, { cwd: root, env: { LC_ALL: "C" }, input, timeout: 10_000, encoding: "buffer" })
  const inside = list.map((p) => relative(root, p).replaceAll("\\", "/")).filter((p) => p && !p.startsWith("..") && !isAbsolute(p))
  if (!inside.length || !existsSync(join(root, ".git"))) return []
  const log = git(["--literal-pathspecs", "log", "--all", "--format=", "--raw", "--no-abbrev", "--no-renames", "-m", "--", ...inside])
  const blobs = [...new Set([...String(log.stdout ?? "").matchAll(/^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) /gm)].flatMap((m) => [m[1], m[2]]))].filter((b) => !/^0+$/.test(b)).slice(0, 500)
  if (!blobs.length) return []
  const out = git(["cat-file", "--batch"], `${blobs.join("\n")}\n`).stdout ?? Buffer.alloc(0)
  const texts = []
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(10, at)
    const head = /^\S+ (\w+)(?: (\d+))?/.exec(out.toString("latin1", at, end < 0 ? out.length : end))
    if (end < 0 || !head?.[2]) break
    texts.push(out.subarray(end + 1, end + 1 + Number(head[2])))
    at = end + 1 + Number(head[2]) + 1
  }
  return texts
}

/** Said where the list is shown: more text than MAX_TEXT isn't looked for in what is sent, only refused and walled off */
export function tooMuch(home = kriyaHome()) {
  const sizes = readNever(home).flatMap((path) => {
    const st = statSync(path, { throwIfNoEntry: false })
    return !st ? [] : st.isFile() ? [st.size] : [...projectFiles(path)].map((f) => f.size)
  })
  return sizes.reduce((a, b) => a + b, 0) > MAX_TEXT ? "Together these are over 4 MB, more than Kriya recognises by text: tools refuse them all and the shell's wall holds, but on Windows and with full access a program the agent starts could still show part of them." : ""
}

/**
 * The listed files' text and what takes it out, in the shape plugins/keyguard's projectGuard uses. A text once seen
 * stays known while this process runs: it can still be in the conversation, or have been moved.
 */
export function neverSource({ home = kriyaHome() } = {}) {
  const roots = new Set()
  let listed = ""
  let list = []
  let stamps = new Map()
  let docs = new Set()
  // The same files byte for byte, for their encodings: a Windows line end encodes differently
  let raws = []
  let looked = new Set()
  let size = 0
  let hide = (text) => text
  let version = 0

  const take = (data) => {
    if (!data.length || data.includes(0) || size + data.length > MAX_TEXT) return false
    const text = data.toString("utf8").replaceAll("\r\n", "\n")
    if (docs.has(text)) return false
    docs.add(text)
    raws.push(data)
    size += data.length
    return true
  }
  const elsewhere = (lines) => {
    const found = new Set()
    for (const root of roots)
      for (const f of projectFiles(root)) {
        if (f.size > MAX_FILE_BYTES || isNever(f.path, list)) continue
        try {
          for (const line of readFileSync(f.path, "utf8").split("\n")) if (lines.has(line.trim())) found.add(line.trim())
        } catch {
          // Unreadable: it shares nothing
        }
      }
    return found
  }

  return {
    add(root) {
      if (root) roots.add(real(root))
    },
    refresh() {
      const now = readNever(home)
      if (now.join("\0") !== listed) {
        // Another list is another start: what was taken off it is hidden no longer
        ;[listed, list, stamps, docs, raws, looked, size] = [now.join("\0"), now, new Map(), new Set(), [], new Set(), 0]
        hide = (text) => text
        version++
      }
      if (!list.length) return
      let changed = false
      for (const path of list) {
        const st = statSync(path, { throwIfNoEntry: false })
        for (const f of !st ? [] : st.isFile() ? [{ path, size: st.size, stamp: `${st.mtimeMs}:${st.size}` }] : projectFiles(path)) {
          if (stamps.get(f.path) === f.stamp) continue
          try {
            changed = take(readFileSync(f.path)) || changed
            stamps.set(f.path, f.stamp)
          } catch {
            // Unreadable now, and so to the agent. On Windows that may last a moment, so it's tried again
          }
        }
      }
      for (const root of roots) {
        if (looked.has(root)) continue
        looked.add(root)
        for (const text of pastTexts(root, list)) changed = take(text) || changed
      }
      if (changed) {
        hide = withholder([...docs], elsewhere, raws)
        version++
      }
    },
    hide: (text) => hide(text),
    /** A tool's result: also what stands after the name of a listed file, however short */
    results(text, cwd) {
      if (!list.length || typeof text !== "string" || !text) return text
      const base = real(cwd ?? process.cwd())
      const named = (path) => {
        const p = path.trim().replace(/^"|"$/g, "")
        return p.length > 0 && p.length < 1000 && within(isAbsolute(p) ? resolve(p) : resolve(base, p), list)
      }
      let inside = ""
      const out = text.split("\n").map((line) => {
        const diff = /^diff --git a\/(.+) b\/(.+?)\r?$/.exec(line)
        if (diff) inside = named(diff[1]) || named(diff[2]) ? "diff" : ""
        else if (/^commit [0-9a-f]{40}/.test(line)) inside = ""
        else if (inside === "diff") return /^(?:index |--- |\+\+\+ |@@ |new file|deleted file)/.test(line) ? line.replace(/^(@@ [^@]* @@).+$/, "$1") : line.trim() ? NOT_SENT : line
        else if (inside === "matches" && /^\s*(?:Line\s+)?\d+\s*[:-]/.test(line)) return line.replace(/^(\s*(?:Line\s+)?\d+\s*[:-]\s?).*$/, `$1${NOT_SENT}`)
        else {
          inside = /[\\/.\w]/.test(line) && line.length < 1000 && named(line) ? "matches" : ""
          // `path:12:text`, `path-12-text` and `path:text`; a drive letter's colon isn't the end of a path
          const m = /^((?:[A-Za-z]:)?[^:]+?)(:\d+:|-\d+-|:)(.+)$/.exec(line)
          if (m && named(m[1])) return `${m[1]}${m[2]}${NOT_SENT}`
        }
        return line
      })
      return hide(out.join("\n"))
    },
    get version() {
      return version
    },
    get size() {
      return list.length
    },
    get list() {
      return list
    },
  }
}
