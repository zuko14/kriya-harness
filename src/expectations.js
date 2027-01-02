import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { kriyaHome, writeAtomic } from "./paths.js"
import { projectRoot } from "./skill-switches.js"
import { assertionReview, weakenedTest } from "./strict.js"
import { testLines } from "./test-files.js"
import { checkFiles, fileAt, gitRoot, readProgress, VerifyError, workTree } from "./verify.js"
import { projectKey } from "./runrecord.js"

// Approve a changed expectation (Harness 4.0 H4-02, HXD-26). "Change the free limit from 100 to 50": the old test says
// 100, so it must change, and a pass that holds only with a changed test isn't counted, since that is also what
// cheating looks like. Only the person can tell the two apart: they see old beside new and approve that exact change.
//
// - What is approved is a hash over the path, the committed text and the new text. One changed byte is another hash.
// - Only the person approves (`kriya verify expectations approve`, the Progress tab). No tool does, and the command is
//   refused in the agent's shell.
// - A test that was deleted, skipped or made weaker, and the check's own settings, can't be approved here at all: they
//   are listed apart. Putting them back, or the person's own commit, settles those.
//
// shortcut: skips and lost assertions are found by pattern, line by line; the person sees the whole change either way.

const HASH = /^[0-9a-f]{12,64}$/
const KEPT = 200
const sha = (data) => createHash("sha256").update(data).digest("hex")
// Git may check a file out with CRLF (Windows) that it keeps with LF: the same text, so the same hash. Nothing else is evened out
const unix = (buffer) => Buffer.from(buffer.toString("latin1").replace(/\r\n/g, "\n"), "latin1")

/** The identity of one file's change. `path` is git's own (from the repository's top, with `/`), the same on every system */
export const changeHash = (path, before, after) => sha(JSON.stringify(["kriya-expectation-1", path, before && sha(unix(before)), sha(unix(after))]))

/* ───────────────── what kind of change it is ───────────────── */

// They decide what "passing" means, so they aren't an expectation
const SETTINGS = /(^|\/)(package\.json|Makefile|makefile|conftest\.py|\.mocharc[^/]*|deno\.jsonc?|go\.mod|[^/]+\.(toml|ini|cfg)|[^/]+\.config\.[^/]+)$/
// Ways to not run a test that the strict loop's patterns leave out
const STOPS = /\bskip\s*:\s*(?!\d|false\b)|\bskip\w*\s*\(|@(?:Disabled|Ignore)\b|\b(?:todo|only)\s*:\s*(?!\d|false\b)|\.(?:only|todo)\b|\bxfail\b|\bimportorskip\b|^\s*return\s*;?\s*$|\bprocess\.exit\(|\b(?:sys\.exit|os\._exit)\(/gm
const count = (text, re) => (text.match(re) ?? []).length

/** The places where two texts differ, in order: { at, old, now } with whole lines; `at` is the first line in the new text */
export function changedPlaces(before, after) {
  const [a, b] = [before.split("\n"), after.split("\n")]
  let from = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  let [enda, endb] = [a.length, b.length]
  while (enda > from && endb > from && a[enda - 1] === b[endb - 1]) [enda, endb] = [enda - 1, endb - 1]
  const [m, n] = [enda - from, endb - from]
  if (!m && !n) return []
  const whole = [{ at: from + 1, old: a.slice(from, enda), now: b.slice(from, endb) }]
  // Two long rewritten stretches: one place, shown whole
  if (m * n > 4_000_000) return whole
  // The longest common lines, from the end
  const best = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) best[i][j] = a[from + i] === b[from + j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1])
  const places = []
  let open
  for (let i = 0, j = 0; i < m || j < n; ) {
    if (i < m && j < n && a[from + i] === b[from + j]) {
      open = undefined
      i++
      j++
      continue
    }
    if (!open) places.push((open = { at: from + j + 1, old: [], now: [] }))
    if (j >= n || (i < m && best[i + 1][j] >= best[i][j + 1])) open.old.push(a[from + i++])
    else open.now.push(b[from + j++])
  }
  return places
}

/** Why this change takes something away from the test, or undefined: judged for the file and for each place, so a new test elsewhere doesn't make up for a lost one */
function lost(before, after, places, path) {
  const whole = weakenedTest(before, after, path)
  if (whole) return whole
  for (const { old, now } of places) {
    const [was, is] = [old.join("\n"), now.join("\n")]
    const why = weakenedTest(was, is, path) ?? (count(is, STOPS) > count(was, STOPS) ? "tests skipped or stopped early" : undefined)
    if (why) return why
  }
  return undefined
}

/** The test a line of the new text stands in: the line that opens it, or undefined above the first one */
function testAt(lines, at, path) {
  for (let i = Math.min(at, lines.length) - 1; i >= 0; i--) if (count(lines[i], testLines(path).case)) return i
  return undefined
}

/**
 * One changed test or check file, read for the person.
 * `kind`: "changed" and "new" can be approved and carry a hash; "apart" can't, and says why.
 * `n`: how many expectations the approval stands for, the tests the change touches (at least one).
 */
function describe(path, before, after, plain) {
  const apart = (why) => ({ path, kind: "apart", why })
  if (after === null) return apart(before === null ? "is gone" : "was deleted")
  if (!plain) return apart("isn't a plain file")
  if (SETTINGS.test(path)) return apart("is the check's own settings, not an expectation")
  if (after.includes(0) || before?.includes(0)) return apart("isn't text")
  const [was, is] = [before && unix(before).toString("utf8"), unix(after).toString("utf8")]
  const hash = changeHash(path, before, after)
  if (before === null) {
    const now = is.split("\n")
    return { path, kind: "new", hash, n: Math.max(1, count(is, testLines(path).case)), places: [{ at: 1, old: [], now }] }
  }
  const places = changedPlaces(was, is)
  if (!places.length) return undefined
  const why = lost(was, is, places, path)
  const lines = is.split("\n")
  const inside = places.map((p) => testAt(lines, p.at, path))
  const shown = places.map((p, i) => ({ ...p, ...(inside[i] !== undefined && inside[i] !== p.at - 1 && { test: lines[inside[i]].trim() }) }))
  if (why) return { ...apart(why), places: shown }
  return { path, kind: "changed", hash, n: new Set(inside).size, places: shown }
}

async function read(cwd, paths, base) {
  const top = await gitRoot(cwd)
  if (!top) return []
  const found = []
  for (const path of paths) {
    const file = join(top, path)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    const original = await fileAt(top, base, path)
    const current = stat?.isFile() ? readFileSync(file) : stat ? Buffer.alloc(0) : null
    const entry = describe(path, original, current, !stat || stat.isFile())
    if (entry) {
      if (entry.places && entry.kind !== "new") {
        const review = assertionReview(path, original?.toString(), current?.toString())
        if (review) entry.syntax = { ...review, disposition: "pending" }
      }
      found.push(entry)
    }
  }
  return found
}

/* ───────────────── what the person approved ───────────────── */

const storeOf = (root) => join(kriyaHome(), "expectations", `${projectKey(root)}.json`)
function approvals(root) {
  try {
    const { approved } = JSON.parse(readFileSync(storeOf(root), "utf8"))
    return Array.isArray(approved) ? approved.filter((a) => typeof a?.hash === "string") : []
  } catch {
    return []
  }
}

// Read the review before the check, without
// running the line-diff algorithm on every verification.
export function assertionDisposition(previous = [], current, { changed, accepted = [], verified = false }) {
  const rows = current.map(row => {
    const prior = previous.find(p => p.file === row.file && p.disposition === "pending")
    const retained = row.parseState === "unknown" && !row.unmatched.length && prior ? { unmatched: prior.unmatched, count: prior.count } : {}
    return { ...row, ...retained, disposition: accepted.some(a => a.path === row.file) ? "approved" : "pending" }
  })
  for (const prior of previous) {
    if (!prior.file || (prior.disposition && prior.disposition !== "pending") || rows.some(row => row.file === prior.file)) continue
    const disposition = !changed ? "pending" : !changed.includes(prior.file) ? "restored" :
      verified && !current.some(row => row.omitted) ? "resolved" : "pending"
    rows.push({ ...prior, disposition })
  }
  return rows
}

export async function reviewAssertions(cwd, paths, base) {
  const tests = paths.filter(path => /\.[cm]?[jt]sx?$/.test(path) && !SETTINGS.test(path))
  if (!tests.length) return []
  const root = await gitRoot(cwd)
  if (!root) return []
  const reviews = []
  for (const path of tests.slice(0, 100)) {
    try {
      const file = join(root, path)
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (stat && (!stat.isFile() || stat.size > 1048576)) throw Error()
      const original = await fileAt(root, base, path)
      const review = assertionReview(path, original?.toString(), stat && readFileSync(file, "utf8"))
      if (review) reviews.push({ ...review, unmatched: review.unmatched.slice(0, 32), count: review.unmatched.length })
    } catch {
      reviews.push({ file: path, parseState: "unknown", unmatched: [] })
    }
  }
  if (tests.length > 100) reviews.push({ parseState: "unknown", omitted: tests.length - 100 })
  return reviews
}

/**
 * Of these changed files, the ones whose change is, byte for byte, one the person approved.
 * @returns {Promise<Array<{ path: string, hash: string, n: number }>>}
 */
export async function approvedChanges(cwd, paths, base) {
  const known = new Set(approvals(projectRoot(cwd)).map((a) => a.hash))
  if (!known.size || !paths.length) return []
  return (await read(cwd, paths, base)).filter((e) => e.hash && known.has(e.hash)).map(({ path, hash, n }) => ({ path, hash, n }))
}

/**
 * What waits for the person: the changed test and check files, when the session's check last said that it passes only
 * with them. Empty once it passed again.
 */
export async function changedExpectations(cwd, sessionId) {
  const root = projectRoot(cwd)
  const { runs } = readProgress(root, sessionId)
  const at = runs.findLastIndex((r) => r.weakened || r.kind === "tests changed")
  if (at < 0 || runs.slice(at + 1).some((r) => r.status === "pass" && !r.red && r.scope !== "targeted")) return []
  const base = runs[at].base ?? "HEAD"
  const known = new Set(approvals(root).map((a) => a.hash))
  const entries = await read(cwd, checkFiles((await workTree(cwd, base))?.changed ?? []), base)
  return entries.map(e => known.has(e.hash) ? { ...e, approved: true, ...(e.syntax && { syntax: { ...e.syntax, disposition: "approved" } }) } : e)
}

/**
 * The person approves changes by their hashes, each one named. All of them must be there now, or none is saved.
 * No tool calls this: the CLI (outside a Kriya session's shell) and the Progress tab do.
 * @returns {Promise<Array<{ path: string, n: number }>>}
 */
export async function approveExpectations(cwd, sessionId, hashes, now = () => new Date()) {
  if (!hashes.length) throw new VerifyError("Which change? kriya verify expectations shows each one with its hash.")
  const waiting = await changedExpectations(cwd, sessionId)
  const chosen = hashes.map((given) => {
    const hash = String(given).toLowerCase()
    const found = HASH.test(hash) ? waiting.filter((e) => e.hash?.startsWith(hash)) : []
    if (found.length !== 1) throw new VerifyError(`No changed test here has the hash ${String(given).slice(0, 64)}. If a file changed since you looked, even by one character, its hash did too: kriya verify expectations shows them as they are now.`)
    return found[0]
  })
  const root = projectRoot(cwd)
  const added = [...new Set(chosen)].filter((e) => !e.approved).map(({ hash, path, n }) => ({ hash, path, n, at: now().toISOString() }))
  mkdirSync(dirname(storeOf(root)), { recursive: true, mode: 0o700 })
  writeAtomic(storeOf(root), `${JSON.stringify({ version: 1, root, approved: [...approvals(root), ...added].slice(-KEPT) }, null, 2)}\n`)
  return chosen.map(({ path, n }) => ({ path, n }))
}

/* ───────────────── showing it ───────────────── */

// The agent wrote these lines: a terminal code or a direction mark in them could hide a change from the person
const HIDING = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
export const visible = (line) => line.replace(/\t/g, "  ").replace(HIDING, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)

const cells = (line, width) => (line === undefined ? [""] : (visible(line).match(new RegExp(`.{1,${width}}`, "gu")) ?? [""]))

/** Old on the left, new on the right, every line whole: a long one goes on below itself, never cut */
export function sideBySide(places, columns = 100) {
  const width = Math.max(20, Math.floor((columns - 7) / 2))
  const row = (left, right, mark = "│") => `  ${left.padEnd(width)} ${mark} ${right}`.trimEnd()
  const out = [row("before", "now")]
  for (const { at, test, old, now } of places) {
    out.push(`  line ${at}${test ? `, in ${visible(test)}` : ""}`)
    for (let i = 0; i < Math.max(old.length, now.length); i++) {
      const [left, right] = [cells(old[i], width), cells(now[i], width)]
      for (let k = 0; k < Math.max(left.length, right.length); k++) out.push(row(left[k] ?? "", right[k] ?? ""))
    }
  }
  return out.join("\n")
}
