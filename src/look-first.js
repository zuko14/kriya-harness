import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, extname, isAbsolute, join, posix } from "node:path"

import { treeChanges, treeFile, treeFileDiff } from "./checkpoints.js"
import { blastRadius, importGraph, projectPath } from "./recon.js"
import { safeRealpath } from "./skill-switches.js"

// Harness 4.0 H4-04, "Where to look first" (Changes tab under steer, the pull request's body under repo-tools): the
// changed files in the order of facts a reviewer can check: lines the project's own coverage says no test ran, how
// many files depend on one, and changes to sign-in, money, migrations and deletion. Computed by code, no model; the
// same change gives the same order. It orders. It never says a part is fine, and an unread one is called unknown.

const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|rb|php|cs|swift|c|cc|cpp|h|sql|sh)$/i
const COVERABLE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rs|java|kt|rb|php|cs|swift|c|cc|cpp)$/i
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs|e2e)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
/** So many files, reached by imports, make a change one to look at */
export const HIGH_REACH = 5

// shortcut: words, not meaning: a sign-in check called `gatekeeper` isn't seen. Add a project's own words when one asks.
const SENSITIVE = [
  {
    kind: "auth",
    says: "touches sign-in or permissions",
    path: /(^|[/_.-])(auth\w*|login|sign-?in|sign-?up|sessions?|permissions?|rbac|acl|oauth\d?|passwords?|jwt|csrf|rls|policies)(?=[/_.-]|$)/i,
    line: /passw(?:or)?d|\blog_?in|sign_?in|jwt|oauth|csrf|bcrypt|argon2|authenticat|authori[sz]|permission|is_?admin|require_?(?:user|owner|auth)|(?:access|refresh|api)_?(?:token|key)|\bcookies?\b|\b(?:create|alter|drop)\s+policy\b|\b(?:grant|revoke)\s+\w+.*\b(?:on|to|from)\b|row level security|security definer/i,
  },
  {
    kind: "money",
    says: "touches money",
    path: /(^|[/_.-])(payments?|billing|invoices?|checkout|pricing|prices?|ledger|money|refunds?|wallets?|payouts?|charges?|subscriptions?|tax(?:es)?)(?=[/_.-]|$)/i,
    line: /payment|invoice|checkout|refund|billing|\bprice|(?:unit|total|sale)_?price|amount|currency|stripe|razorpay|paise\b|\bcents\b|subtotal|\btax(?:es|_?rate|able)?\b|discount/i,
  },
  { kind: "migration", says: "a database migration", path: /(^|\/)migrations?\/.*\.\w+$|(^|\/)alembic\/versions\//i, line: /\b(?:alter|create|drop)\s+(?:table|type|schema|database)\b/i },
  {
    kind: "deletion",
    says: "deletes data or files",
    added: true,
    line: /\bdrop\s+(?:table|column|schema|database|index|type)\b|\btruncate\s+(?:table\s+)?\w|\bdelete\s+from\b|\brm\s+-\w*[rf]|\brm(?:dir)?(?:Sync)?\(|\bunlink(?:Sync)?\(|\bdelete(?:Many|All)\(|\brmtree\(|\bos\.remove\(|\bRemoveAll\(|\.destroy(?:All)?\(/i,
  },
]

/* ───────────────────────────── the project's own coverage ───────────────────────────── */

const read = (path) => {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}
const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
const REPORTS = {
  "coverage/lcov.info": lcov,
  "lcov.info": lcov,
  "coverage/coverage-final.json": istanbul,
  "coverage/cobertura-coverage.xml": cobertura,
  "coverage.xml": cobertura,
  "coverage.json": coveragePy,
  "coverage.out": goProfile,
  "cover.out": goProfile,
}

// Each gives [file, line, times it ran]
function* lcov(text) {
  let file
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("SF:")) file = line.slice(3)
    const m = /^DA:(\d+),(\d+)/.exec(line)
    if (m && file) yield [file, Number(m[1]), Number(m[2])]
  }
}
function* istanbul(text) {
  for (const [key, file] of Object.entries(JSON.parse(text)))
    for (const [id, at] of Object.entries(file.statementMap ?? {})) yield [file.path ?? key, at.start.line, Number(file.s?.[id] ?? 0)]
}
function* cobertura(text) {
  const sources = [...text.matchAll(/<source>([^<]*)<\/source>/g)].map((m) => m[1].trim())
  for (const [, tag, body] of text.matchAll(/(<class\b[^>]*>)([\s\S]*?)<\/class>/g)) {
    const file = attribute(tag, "filename")
    if (file) for (const [line] of body.matchAll(/<line\b[^>]*>/g)) for (const from of sources.length ? sources : [""]) yield [isAbsolute(file) ? file : posix.join(from.replaceAll("\\", "/"), file), Number(attribute(line, "number")), Number(attribute(line, "hits"))]
  }
}
function* coveragePy(text) {
  for (const [file, seen] of Object.entries(JSON.parse(text).files ?? {})) {
    for (const n of seen.executed_lines ?? []) yield [file, n, 1]
    for (const n of seen.missing_lines ?? []) yield [file, n, 0]
  }
}
function* goProfile(text, folder) {
  const module = /^module\s+(\S+)/m.exec(read(join(folder, "go.mod")) ?? "")?.[1]
  for (const [, file, from, to, times] of text.matchAll(/^(\S+):(\d+)\.\d+,(\d+)\.\d+ \d+ (\d+)$/gm))
    for (let n = Number(from); n <= Number(to); n++) yield [module && file.startsWith(`${module}/`) ? file.slice(module.length + 1) : file, n, Number(times)]
}

/**
 * What the reports newer than each changed file say about it.
 * @returns {{ lines: Map<string, Map<number, number>>, from: string[] }} per file, how often each line ran
 */
function coverageOf(root, files) {
  const wanted = new Set(files)
  const folders = new Set([""])
  for (const file of files) for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) folders.add(dir)
  const lines = new Map()
  const from = []
  const changedAt = new Map(files.map((f) => [f, statSync(join(root, f), { throwIfNoEntry: false })?.mtimeMs ?? Infinity]))
  for (const folder of [...folders].sort())
    for (const [name, parse] of Object.entries(REPORTS)) {
      const path = join(root, folder, name)
      const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs
      if (at === undefined) continue
      const found = new Map()
      try {
        for (const [file, line, times] of parse(read(path) ?? "", join(root, folder))) {
          // A report names a file whole, or from its own folder, or from the project's top
          const names = isAbsolute(file) ? [projectPath(root, existsSync(file) ? safeRealpath(file) : file)] : [posix.join(folder, file.replaceAll("\\", "/")), posix.normalize(file.replaceAll("\\", "/"))]
          const known = names.find((n) => wanted.has(n) && at >= changedAt.get(n))
          if (!known) continue
          if (!found.has(known)) found.set(known, new Map())
          found.get(known).set(line, (found.get(known).get(line) ?? 0) + times)
        }
      } catch {
        // Not the format its name says: it tells nothing
        continue
      }
      if (!found.size) continue
      from.push(posix.join(folder, name))
      for (const [file, seen] of found) {
        if (!lines.has(file)) lines.set(file, new Map())
        for (const [line, times] of seen) lines.get(file).set(line, (lines.get(file).get(line) ?? 0) + times)
      }
    }
  return { lines, from }
}

/* ───────────────────────────── the change ───────────────────────────── */

/** Added and removed lines, with the number each has (or had its place) in the new file */
function changedLines(diff) {
  const out = { added: [], removed: [] }
  let next
  for (const line of diff.split("\n")) {
    const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)
    if (at) next = Number(at[1])
    else if (next === undefined) continue
    else if (line.startsWith("+")) out.added.push({ line: next++, text: line.slice(1) })
    else if (line.startsWith("-")) out.removed.push({ line: Math.max(1, next), text: line.slice(1) })
    else if (line.startsWith(" ")) next++
  }
  return out
}

const plain = (text) => text?.replaceAll("\r\n", "\n")
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The changed files with something a reviewer should see first, in order.
 * @param {string} root the repository's top (or a tracked folder)
 * @param {{ from: string, to: string }} trees
 */
export async function lookFirst(root, { from, to }) {
  let changes
  try {
    changes = await treeChanges(root, from, to)
  } catch (error) {
    // Before the first commit there is no HEAD: everything is new
    if (from !== "HEAD") throw error
    from = EMPTY_TREE
    changes = await treeChanges(root, from, to)
  }
  if (!changes.length) return { files: [], others: 0, coverage: { from: [], unknown: 0 } }
  // The whole diff at once; git lists the files in the same order both times
  const sections = (await treeFileDiff(root, from, to, ".")).split(/^(?=diff --git )/m).filter((s) => s.startsWith("diff --git "))
  const whole = sections.length === changes.length
  const present = []
  for (const f of changes) {
    if (!COVERABLE.test(f.path) || TEST_FILE.test(f.path) || f.status === "deleted" || f.binary) continue
    f.coverable = true
    // Coverage is about the files as they are now: only for a change that is still what's there
    if (plain(read(join(root, f.path))) === plain(await treeFile(root, to, f.path))) present.push(f.path)
  }
  const coverage = coverageOf(root, present)
  const graph = importGraph(root)
  const rows = []
  let unknown = 0
  for (const [i, f] of changes.entries()) {
    const reasons = []
    const code = CODE.test(f.path) && !TEST_FILE.test(f.path)
    const { added, removed } = !code || f.status === "deleted" ? { added: [], removed: [] } : changedLines(whole ? sections[i] : await treeFileDiff(root, from, to, f.path, f.from))
    const ran = coverage.lines.get(f.path)
    if (f.coverable && !ran) unknown++
    const uncovered = ran ? added.filter((l) => ran.get(l.line) === 0).map((l) => l.line) : []
    if (uncovered.length) reasons.push({ kind: "uncovered", says: "no test ran", lines: uncovered })
    for (const { kind, says, path, line, added: only } of SENSITIVE) {
      const lines = [...new Set((only ? added : [...added, ...removed]).filter((l) => line.test(l.text)).map((l) => l.line))].sort((a, b) => a - b)
      // What a migration does is on its path already; its own statements aren't a second reason to call it one
      if (code && path?.test(f.path)) reasons.push({ kind, says, ...(kind !== "migration" && lines.length && { lines }) })
      else if (lines.length && (kind !== "migration" || extname(f.path) === ".sql")) reasons.push({ kind, says, lines })
    }
    if (f.status === "deleted") reasons.push({ kind: "deletion", says: TEST_FILE.test(f.path) ? "a test is deleted" : "the file is deleted" })
    const shared = /(^|\/)(schema|models?)\.\w+$/.test(f.path)
    const reach = code ? blastRadius(graph, [{ rel: f.path, before: shared ? ((await treeFile(root, from, f.path)) ?? "") : "", after: shared ? ((await treeFile(root, to, f.path)) ?? "") : "" }]) : { direct: [], transitive: [] }
    const count = reach.direct.length + reach.transitive.length
    if (count >= HIGH_REACH) reasons.push({ kind: "reach", says: "files depend on it", count })
    rows.push({ path: f.path, status: f.status, reasons, ...(f.coverable && { coverage: ran ? "known" : "unknown" }), rank: [reasons.length, reasons.filter((r) => !["uncovered", "reach"].includes(r.kind)).length, uncovered.length, count] })
  }
  const first = rows.filter((r) => r.reasons.length).sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || b.rank[2] - a.rank[2] || b.rank[3] - a.rank[3] || byName(a.path, b.path))
  return { files: first.map(({ rank: _rank, ...r }) => r), others: rows.length - first.length, coverage: { from: coverage.from, unknown } }
}

/* ───────────────────────────── in words ───────────────────────────── */

function ranges(lines) {
  const out = []
  for (const n of lines) {
    const last = out.at(-1)
    if (last && n === last[1] + 1) last[1] = n
    else out.push([n, n])
  }
  const shown = out.slice(0, 8).map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ")
  return `line${lines.length === 1 ? "" : "s"} ${shown}${out.length > 8 ? " and more" : ""}`
}
/** One file's reasons, in a sentence */
export const reasonText = (file) =>
  file.reasons.map((r) => (r.count ? `${r.count} ${r.says}` : r.kind === "uncovered" ? `${r.says} ${ranges(r.lines)}` : `${r.says}${r.lines ? ` (${ranges(r.lines)})` : ""}`)).join("; ")

const files = (n, more) => `${n} ${more} file${n === 1 ? "" : "s"}`
/** What the map leaves out, said as such */
export function limitsText(map, shown = map.files.length) {
  const left = map.files.length - shown
  return [
    left > 0 && `${left} more file${left === 1 ? "" : "s"} with such facts.`,
    map.others > 0 && `${files(map.others, "more changed")} ${map.others === 1 ? "has" : "have"} none of these facts. That isn't a judgement about ${map.others === 1 ? "it" : "them"}.`,
    map.coverage.from.length > 0 && `Lines no test ran come from ${map.coverage.from.join(", ")}.`,
    map.coverage.unknown > 0 && `Coverage unknown for ${files(map.coverage.unknown, "changed")} (no coverage output that is newer than ${map.coverage.unknown === 1 ? "it names it" : "them names them"}).`,
  ].filter(Boolean)
}
/** The map as a numbered list, or "" when nothing changed. @param {{ max?: number, code?: boolean }} [options] */
export function lookText(map, { max = 10, code = true } = {}) {
  if (!map.files.length && !map.others) return ""
  const name = (path) => (code ? `\`${path.replaceAll("`", "'")}\`` : path)
  const shown = map.files.slice(0, max)
  const list = shown.map((f, i) => `${i + 1}. ${name(f.path)}: ${reasonText(f)}`)
  return [...(list.length ? [list.join("\n")] : ["No changed file has one of the facts Kriya orders by."]), limitsText(map, shown.length).join(" ")].filter(Boolean).join("\n\n")
}
