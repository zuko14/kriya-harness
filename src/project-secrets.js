import { readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, parse, resolve } from "node:path"

import { canonicalPath } from "./skill-switches.js"

// A project's own secrets (.env and files like it) never reach a model provider (owner, 2026-12-22). Agents read
// such files to learn which variables exist, and the values went along. Here the values are found by code and
// replaced by their names, in every tool result and once more in every request (plugins/keyguard). The commands an
// agent runs still see the real files: `node --env-file=.env app.js` works as before.
//
// Four ways a value is recognised:
// - where it is written as an assignment to its own name (`PORT=3000`), whatever it is: that is the file itself;
// - alone, anywhere: only one that looks like a secret, since `production` or `3000` in other files isn't one;
// - inside base64 or hex (`base64 .env`, `xxd .env`): each run is decoded and read by the two rules above;
// - in pieces: its start beside its own name, or a random-looking piece of 12 characters or more that is a word of its own.
//
// shortcut: compressed, encrypted, reversed or otherwise rewritten values, and shorter or readable pieces, aren't
// recognised; a wall for that would be a sandbox that refuses reading the file.

export const HIDDEN = "[hidden by Kriya: "
export const NOTE = `Kriya hides the values of secret files from the model. The program still gets the real ones when it loads the file itself (for example \`node --env-file=.env\` or \`source .env\`). A hidden value can't be written back: leave its line as it is, or append to the file with the shell.`
const hiddenAs = (name) => `${HIDDEN}${name}]`
const MARK = /(\[hidden by Kriya: [^\]\n]*\])/

const TEMPLATE = /\.(?:example|sample|template|dist|defaults?|schema)(?:\.|$)/i
const SECRET_NAME = /^(?:\.env(?:\..+)?|.+\.env|\.envrc|\.dev\.vars(?:\..+)?|\.npmrc|\.yarnrc(?:\.yml)?|\.netrc|_netrc|\.pgpass|\.pypirc|\.htpasswd|\.git-credentials|credentials(?:\.(?:json|ya?ml|toml|ini))?|secrets?\.(?:json|ya?ml|toml|ini|env)|.*service[-_]?account.*\.json|client_secret.*\.json|.+\.tfvars(?:\.json)?|.+\.(?:pem|key|p8)|id_(?:rsa|dsa|ecdsa|ed25519))$/i
/** Whether a file of this name keeps secrets; a template of one (.env.example) doesn't */
export const secretFile = (path) => {
  const name = basename(String(path).replaceAll("\\", "/"))
  return SECRET_NAME.test(name) && !TEMPLATE.test(name) && !/\.pub$/i.test(name)
}

const SKIP = new Set(["node_modules", ".git", ".hg", "dist", "build", "out", ".next", ".venv", "venv", "target", "vendor", "__pycache__", ".cache", "coverage", "Pods", ".gradle"])
const MAX_DIRS = 4000
const MAX_DEPTH = 6
const MAX_BYTES = 256 * 1024
const WALK_MS = 15_000

/** The secret files below a folder; what a repository installs or builds isn't looked through */
export function findSecretFiles(root) {
  const found = []
  // The home folder or the disk itself isn't a project: only what lies directly in it
  const at = canonicalPath(root)
  const deep = at === canonicalPath(homedir()) || at === parse(at).root ? 0 : MAX_DEPTH
  let queue = [[root, 0]]
  for (let seen = 0; queue.length && seen < MAX_DIRS; ) {
    const next = []
    for (const [dir, depth] of queue) {
      if (seen++ >= MAX_DIRS) break
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (depth < deep && !SKIP.has(e.name)) next.push([join(dir, e.name), depth + 1])
        } else if (secretFile(e.name)) found.push(join(dir, e.name))
      }
    }
    queue = next
  }
  return found
}

const ASSIGN = /^[ \t]*(?:export[ \t]+|set[ \t]+)?["']?((?:\/\/[\w./:-]+:)?[A-Za-z_][\w.-]*)["']?[ \t]*[=:][ \t]*(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|`([^`]*)`|([^\r\n]*?))[ \t]*,?[ \t]*(?:[ \t]#[^\r\n]*)?$/gm

/** The names and values a secret file holds: assignments (dotenv, ini, YAML, TOML, tfvars, JSON), netrc, key blocks */
export function parseSecrets(text, path = "") {
  const pairs = []
  // A value of several lines counts line by line too: a tool that numbers lines, or `head`, takes it apart
  const add = (name, value) => {
    if (!value) return
    pairs.push({ name, value })
    if (/\n|\\n/.test(value)) for (const line of value.split(/\\n|\r?\n/)) if (line.trim()) pairs.push({ name, value: line.trim(), line: true })
  }
  const file = basename(path)
  if (/PRIVATE KEY-----|\.(?:pem|key|p8)$|^id_/i.test(`${text.slice(0, 200)}\n${file}`)) {
    for (const line of text.split(/\r?\n/)) if (/^[A-Za-z0-9+/=]{24,}$/.test(line.trim())) add(file || "private key", line.trim())
  }
  if (/\.json$/i.test(file)) {
    const walk = (value, name) => {
      if (typeof value === "string") add(name, value)
      else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, Array.isArray(value) ? name : k)
    }
    try {
      walk(JSON.parse(text), file)
      return pairs
    } catch {
      // Not JSON after all: read by line
    }
  }
  if (/netrc$/i.test(file)) for (const m of text.matchAll(/\b(login|password|account)\s+(\S+)/g)) add(m[1], m[2])
  // host:port:db:user:password, and user:hash
  if (/^\.(?:pgpass|htpasswd)$/i.test(file)) for (const line of text.split(/\r?\n/)) if (line && !line.startsWith("#")) add(file, line.slice(line.lastIndexOf(":") + 1))
  for (const m of text.matchAll(ASSIGN)) {
    const value = m[2] ?? m[3] ?? m[4] ?? m[5] ?? ""
    add(m[1], value)
    if (/\\[nrt"\\]/.test(m[2] ?? "")) add(m[1], m[2].replace(/\\n/g, "\n").replace(/\\(["\\])/g, "$1"))
  }
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"']*:([^\s/@"']+)@/gi)) add("password in a URL", m[1])
  return pairs
}

const SECRET_WORD = /key|token|secret|pass(?:word|wd|phrase)?|pwd|auth|credential|private|dsn|salt|signature|webhook|cookie/i
const COMMON = /^(?:true|false|null|none|yes|no|on|off|\d{1,7}|production|development|staging|preview|test(?:ing)?|local(?:host)?|debug|info|warn(?:ing)?|error|postgres(?:ql)?|mysql|root|admin|user(?:name)?|password|secret|changeme|change[-_ ]?me|example|default|public|private|your[-_ ].*|xxx+|\*+|<.*>)$/i
/** Whether a value is a secret wherever it stands, and not only beside its name */
export function standsAlone(name, value) {
  if (value.length < 6 || value.length > 20_000 || COMMON.test(value)) return false
  if (/:\/\/[^\s:/@]*:[^\s/@]+@/.test(value)) return true
  const plain = /^(?:https?|wss?):\/\/|^[./~]|^\$\{?\w|\s/.test(value) || /^[A-Za-z]+(?:[/_-][A-Za-z]+)*$/.test(value)
  if (SECRET_WORD.test(name)) return !/^(?:https?|wss?):\/\/[^/\s]+\/?$|^\$\{?\w/.test(value)
  return !plain && value.length >= 16 && /\d/.test(value) && /[A-Za-z]/.test(value)
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const json = (text) => JSON.stringify(text).slice(1, -1)

// Base64 or hex, with the lines a command wrapped it into: a break (also as JSON escapes it), then an indent or a line number
const BREAK = String.raw`(?:\r?\n|(?:\\+r)?\\+n)(?:[ \t]*\d{1,6}[:|→\t][ \t]*|[ \t]*)`
const BREAKS = new RegExp(`(${BREAK})`)
const RUN = new RegExp(`[\\w+/-]{16,}={0,2}(?:${BREAK}[\\w+/-]+={0,2}(?![^\\s"'\`\\\\]))*`, "g")
// Rows of a hex dump: an offset and what follows it (xxd, hexdump, od, Format-Hex), or bytes alone (od -An)
const BYTES = "(?:[0-9a-f]{2}){1,4}"
const ROW = String.raw`^[ \t]*(?:\d{1,6}[:|→\t][ \t]*)?(?:0[0-9a-f]{5,15}(?:[: \t].*)?|(?:${BYTES}[ \t]+){5,}${BYTES}[ \t]*)$`
const DUMP = new RegExp(String.raw`${ROW}(?:\r?\n${ROW})*(?:\r?\n[ \t]*${BYTES}(?:[ \t]+${BYTES}){0,5}[ \t]*$)?`, "gim")
// A row's bytes: at most 16 before its text column, or all of them for a wider dump
const ROW_BYTES = [16, ""].map((most) => new RegExp(String.raw`^[ \t]*(?:\d{1,6}[:|→\t][ \t]*)?(?:0[0-9a-f]{5,15}(?:[: \t]|$))?((?:[ \t]*[0-9a-f]{2}){1,${most}})`, "i"))

/** Everything a dump's rows can stand for: their bytes, and with each pair turned round (hexdump's own 2-byte words) */
const undump = (rows) =>
  ROW_BYTES.flatMap((re) => {
    const bytes = Buffer.from(rows.split(/\r?\n/).map((row) => (re.exec(row)?.[1] ?? "").replace(/[ \t]/g, "")).join(""), "hex")
    return [bytes, Buffer.from(bytes.subarray(0, bytes.length & ~1)).swap16()]
  })
/** Everything a run can stand for, wherever it was cut: base64 (either alphabet) from each of 4 places, hex from 2 */
const decode = (run) => [...[0, 1, 2, 3].map((k) => Buffer.from(run.slice(k), "base64")), ...(/^[0-9a-f]+$/i.test(run) ? [0, 1].map((k) => Buffer.from(run.slice(k), "hex")) : [])]

/** A run's wrapped blocks: lines of one length, then the shorter last one when the sum is right; other lines are their own */
function blocksOf(run) {
  const parts = run.split(BREAKS)
  const blocks = []
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]
    const b = blocks.at(-1)
    const joined = b && !b.ended ? b.joined + line : undefined
    const last = joined && line.length < b.width && (b.lines > 1 || b.width % 4 === 0) && (joined.length % 4 === 0 || (joined.length % 2 === 0 && /^[0-9a-f]+$/i.test(joined)))
    if (joined && (line.length === b.width || last)) Object.assign(b, { joined, raw: b.raw + parts[i - 1] + line, lines: b.lines + 1, ended: last })
    else blocks.push({ before: parts[i - 1] ?? "", raw: line, joined: line, width: line.length, lines: 1, ended: line.endsWith("=") })
  }
  return blocks
}

const PIECE = /(\\[nrt])?([\w+/-]{12,})/g
/** Letters and digits in turn, as in a key and not in a name (`my-project-2`); `eyJ` opens every JWT, whoever's it is */
const random = (word) => !word.startsWith("eyJ") && word.split(/[_+/-]+/).some((w) => (w.match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length >= 3)

/** What replaces the values: `(text) => text`, the same string when nothing was hidden */
export function hider(pairs) {
  const alone = new Map()
  const beside = new Map()
  const whole = []
  for (const { name, value, line } of pairs) {
    if (!beside.has(name)) beside.set(name, new Set())
    beside.get(name).add(value)
    if (!standsAlone(name, value) && !(line && value.length >= 6 && !COMMON.test(value))) continue
    if (/^[\w+/=.-]{16,}$/.test(value)) whole.push([value, name])
    const forms = [value, encodeURIComponent(value.toWellFormed()), ...(value.length >= 12 ? [Buffer.from(value).toString("base64")] : [])]
    // In a request a text is JSON, and a tool call's arguments are JSON inside JSON
    for (const form of forms) for (const f of [form, json(form), json(json(form))]) if (!alone.has(f)) alone.set(f, name)
  }
  if (!beside.size) return (text) => text
  // Longest first: a value that holds another is replaced whole
  const words = [...alone.keys()].sort((a, b) => b.length - a.length)
  const anywhere = words.length ? new RegExp(words.map((w) => (w.length < 12 ? `(?:(?<![A-Za-z0-9_])|(?<=\\\\[nrt]))${escape(w)}(?![A-Za-z0-9_])` : escape(w))).join("|"), "g") : null
  const at = (name) => `((?:(?<![\\w-])|(?<=\\\\[nrt]))${escape(name)}(?:\\\\*["'])?[ \\t]*[=:][ \\t]*(?:\\\\*["'\`])?)`
  const assigned = [...beside].map(([name, values]) => {
    const forms = [...new Set([...values].flatMap((v) => [v, json(v), json(json(v))]))].sort((a, b) => b.length - a.length)
    return [name, new RegExp(`${at(name)}(?:${forms.map(escape).join("|")})(?!\\w)`, "g")]
  })
  const keys = whole.map(([value]) => value).join("\n")
  // The start of a value beside its own name (`cut -c1-40 .env`): a piece even when it looks like a word
  const starts = whole.map(([value, name]) => [value, name, new RegExp(`${at(name)}((?:[\\w+/=-]|\\.(?=\\w)){6,})`, "g")])
  const pieces = (text) => {
    for (const [value, name, re] of starts) if (text.includes(name)) text = text.replace(re, (word, head, piece) => (value.startsWith(piece) ? `${head}${hiddenAs(`part of ${name}`)}` : word))
    return text.replace(PIECE, (word, escaped = "", piece) => (random(piece) && keys.includes(piece) ? `${escaped}${hiddenAs(`part of ${whole.find(([value]) => value.includes(piece))[1]}`)}` : word))
  }
  const plain = (text) => {
    let out = anywhere ? text.replace(anywhere, (word) => hiddenAs(alone.get(word))) : text
    for (const [name, re] of assigned) if (out.includes(name)) out = out.replace(re, (_all, head) => `${head}${hiddenAs(name)}`)
    return pieces(out)
  }
  /** `raw`, or what stands for it when one of its decoded forms holds a value */
  const judged = (raw, forms) => {
    for (const bytes of forms) {
      // UTF-16 read as bytes has a zero in each pair. Most runs are names and hashes: no readable text, nothing to look for
      const text = bytes.toString("utf8").replaceAll("\0", "")
      if (!/[ -~]{6}/.test(text)) continue
      const names = [...new Set([...plain(text).matchAll(/\[hidden by Kriya: ([^\]\n]*)\]/g)].map((m) => m[1]))]
      if (names.length) return hiddenAs(`${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}, encoded`)
    }
    return raw
  }
  const encoded = (text) => text.replace(DUMP, (rows) => judged(rows, undump(rows))).replace(RUN, (run) => blocksOf(run).map((b) => b.before + (b.joined.length < 16 ? b.raw : judged(b.raw, decode(b.joined)))).join(""))
  const clean = (text) => plain(encoded(text))
  // What is hidden already stays as it is, so a text cleaned twice is the same (a value can be another one's name)
  return (text) => {
    if (typeof text !== "string" || !text) return text
    return text.includes(HIDDEN) ? text.split(MARK).map((part, i) => (i % 2 ? part : clean(part))).join("") : clean(text)
  }
}

/** The paths in a tool call that name a secret file, wherever they are */
export function namedFiles(args, cwd) {
  const words = JSON.stringify(args ?? "").split(/\\[nrt]|[\s"'`;|&<>()=,\\]+/)
  // Again without cutting at backslashes (a Windows path), and whole between quotes (a path with a space)
  hideDeep(args, (text) => (words.push(...text.split(/[\s"'`;|&<>()=,]+/), ...text.split(/["'`\r\n]+/)), text))
  // Looking at a \\server\share path on Windows would sign in to that server
  const local = (w) => !(process.platform === "win32" && /^[\\/]{2}/.test(w))
  const paths = words.filter((w) => w && secretFile(w) && local(w)).map((w) => (/^~[\\/]/.test(w) ? join(homedir(), w.slice(2)) : isAbsolute(w) ? w : resolve(cwd ?? process.cwd(), w)))
  return [...new Set(paths)]
}

/**
 * The secrets of every project this process works in. A folder is looked through again every 15 seconds, and a file
 * again whenever it changed; a file a tool call names is added at once, also outside the project. `passed`: values this
 * process was given by name (src/ready.js), hidden from the start.
 */
export function projectSecrets({ now = Date.now, passed = [] } = {}) {
  const roots = new Map()
  const files = new Map()
  let hide = hider(passed)
  let version = 0
  const read = (path) => {
    let stamp
    try {
      const st = statSync(path)
      stamp = st.isFile() && st.size <= MAX_BYTES ? `${st.mtimeMs}:${st.size}` : undefined
    } catch {
      // Gone: what it held stays hidden, since it can still be in the conversation
    }
    const known = files.get(path)
    if (stamp === undefined || known?.stamp === stamp) return false
    try {
      // Added to what it held before, for the same reason
      const pairs = [...(known?.pairs ?? []), ...parseSecrets(readFileSync(path, "utf8"), path)]
      files.set(path, { stamp, pairs: [...new Map(pairs.map((p) => [`${p.name}\0${p.value}`, p])).values()] })
      return true
    } catch {
      return false
    }
  }
  const refresh = (named = []) => {
    let changed = false
    for (const [root, at] of roots) {
      if (now() - at < WALK_MS) continue
      roots.set(root, now())
      for (const path of findSecretFiles(root)) if (!files.has(path)) changed = read(path) || changed
    }
    for (const path of [...files.keys(), ...named]) changed = read(path) || changed
    if (changed) {
      hide = hider([...passed, ...[...files.values()].flatMap((f) => f.pairs)])
      version++
    }
  }
  return {
    add(root) {
      if (root && !roots.has(root)) roots.set(root, Number.NEGATIVE_INFINITY)
    },
    refresh,
    hide: (text) => hide(text),
    get version() {
      return version
    },
    get size() {
      return files.size + passed.length
    },
  }
}

/** Any value with every string in it hidden; the same object when nothing changed */
export function hideDeep(value, hide) {
  if (typeof value === "string") return hide(value)
  if (Array.isArray(value)) {
    const next = value.map((v) => hideDeep(v, hide))
    return next.some((v, i) => v !== value[i]) ? next : value
  }
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value
  let next
  for (const [k, v] of Object.entries(value)) {
    const clean = hideDeep(v, hide)
    if (clean !== v) (next ??= { ...value })[k] = clean
  }
  return next ?? value
}
