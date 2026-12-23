import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"

import { FOREIGN, redact as unsecret, runner } from "../plugins/repo/repo.js"
import { visible } from "./expectations.js"
import { stillWorkingLines } from "./recheck.js"
import { ENV_READ, readState, SOURCE } from "./release.js"
import { redact } from "./runrecord.js"
import { isTest } from "./sentinel.js"

// What changed? (Harness 4.0 H4-12): when something that worked doesn't, what happened in this project since, put in
// order by code: commits, merges, migrations, package versions, environment variables (names only), deploys and the
// first error of a log. Everything is read, nothing is run or changed, and no model has a part in it.
//
// It is an order, never a cause. A source that couldn't be read is named, or its silence would look like "nothing".

export class TimelineError extends Error {}

const DAY = 86_400_000
const MAX_COMMITS = 200
const MAX_LOG = 20 * 1024 * 1024
const MIGRATIONS = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|drizzle)\/.+\.(?:sql|[cm]?[jt]s|py|rb)$/
const LOCKS = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/
const ENV_FILE = /(?:^|\/)\.env(?:\.[\w-]+)*$/
const ERROR = /\b(?:error|exception|fatal|panic|traceback|unhandled|uncaught)\b/i
const NOT_ERROR = /\b(?:0|no|without) (?:errors?|exceptions?)\b|\berrors?["']?\s*[:=]\s*(?:0|null|false|none)\b/i
const STAMP = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/

/** Someone else's words on one line: no secret in them, and nothing that hides */
const said = (text, max = 160) => {
  const line = visible(redact(unsecret(String(text ?? "").replace(/[\r\n]+/g, " ").trim())))
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/** "3d", "12h", "2w" back from now, or a date */
export function sinceTime(text = "7d", now = new Date()) {
  const m = /^(\d{1,4})\s*(h|d|w)$/i.exec(text.trim())
  const at = m ? now.getTime() - Number(m[1]) * { h: DAY / 24, d: DAY, w: 7 * DAY }[m[2].toLowerCase()] : /^\d{4}-\d\d-\d\d/.test(text.trim()) ? Date.parse(text.trim()) : NaN
  if (Number.isNaN(at)) throw new TimelineError(`"${text.slice(0, 60)}" isn't a time Kriya reads: use 12h, 3d, 2w or a date such as 2026-12-01.`)
  return at
}

const some = (list, n = 12) => `${list.slice(0, n).join(", ")}${list.length > n ? ` and ${list.length - n} more` : ""}`

/** What a package-lock.json change installs differently, by name and version */
function packagesOf(before, after) {
  const read = (text) => {
    const { packages = {} } = JSON.parse(text || "{}")
    const found = new Map()
    // The same package at two versions is one entry with both
    for (const [path, p] of Object.entries(packages)) if (path.includes("node_modules/") && p.version) found.set(path.split("node_modules/").at(-1), [...(found.get(path.split("node_modules/").at(-1)) ?? []), p.version])
    return new Map([...found].map(([name, versions]) => [name, [...new Set(versions)].sort().join(" and ")]))
  }
  try {
    const [a, b] = [read(before), read(after)]
    const changes = [...[...b].filter(([n, v]) => a.has(n) && a.get(n) !== v).map(([n, v]) => `${n} ${a.get(n)} → ${v}`), ...[...b].filter(([n]) => !a.has(n)).map(([n, v]) => `${n} ${v} added`), ...[...a].filter(([n]) => !b.has(n)).map(([n, v]) => `${n} ${v} removed`)]
    return changes.length ? some(changes.map((c) => said(c))) : "no version changed"
  } catch {
    return "changed"
  }
}

/** The variable names a diff adds and takes away, from env files and from code that reads them. Values are never kept */
function envOf(diff) {
  const files = new Map()
  const reads = { plus: new Set(), minus: new Set() }
  let path = ""
  for (const line of diff.split("\n")) {
    const header = /^diff --git a\/.* b\/(.+)$/.exec(line)
    if (header) path = header[1]
    if (header || !/^[+-](?!\+\+ |-- )/.test(line)) continue
    const side = line[0] === "+" ? "plus" : "minus"
    if (ENV_FILE.test(path)) {
      const name = /^[+-]\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1]
      if (!name) continue
      if (!files.has(path)) files.set(path, { plus: new Set(), minus: new Set() })
      files.get(path)[side].add(name)
    } else for (const re of ENV_READ) for (const m of line.matchAll(re)) reads[side].add(m[1])
  }
  const only = (a, b) => [...a].filter((n) => !b.has(n)).sort()
  const both = (s) => [...s.plus].filter((n) => s.minus.has(n)).sort()
  const out = [...files].map(([file, s]) => `${said(file)}: ${[only(s.plus, s.minus).length && `${some(only(s.plus, s.minus))} added`, only(s.minus, s.plus).length && `${some(only(s.minus, s.plus))} removed`, both(s).length && `${some(both(s))} given another value`].filter(Boolean).join("; ")}`)
  const [now, no] = [only(reads.plus, reads.minus), only(reads.minus, reads.plus)]
  if (now.length || no.length) out.push(`the code changed here ${[now.length && `now reads ${some(now)}`, no.length && `no longer reads ${some(no)}`].filter(Boolean).join(" and ")}`)
  return out
}

async function fromGit(root, since, run, missing) {
  const git = (...args) => run("git", ["-c", "core.quotepath=off", ...args], root)
  const log = await git("log", `--since=${new Date(since).toISOString()}`, `--max-count=${MAX_COMMITS + 1}`, "--name-status", "--no-renames", "--format=%x1e%H%x1f%cI%x1f%P%x1f%s")
  if (log.code !== 0) {
    missing.push("commits, merges, migrations and package versions: this folder has no git history to read")
    return []
  }
  const all = log.stdout.split("\x1e").slice(1)
  if (all.length > MAX_COMMITS) missing.push(`commits before the last ${MAX_COMMITS}: there are more in this time`)
  const entries = []
  for (const block of all.slice(0, MAX_COMMITS).reverse()) {
    const [head, ...rest] = block.split("\n")
    const [sha, when, parents, subject] = head.split("\x1f")
    const at = new Date(when).toISOString()
    const merge = parents.includes(" ")
    entries.push({ at, kind: merge ? "merge" : "commit", what: `${sha.slice(0, 7)} ${said(subject)}` })
    if (merge) continue // what it brought has entries of its own
    const files = rest.filter(Boolean).map((l) => ({ how: { A: "added", D: "removed" }[l[0]] ?? "changed", path: l.slice(l.indexOf("\t") + 1) }))
    const migrations = files.filter((f) => MIGRATIONS.test(f.path))
    if (migrations.length) entries.push({ at, kind: "migration", what: `${some(migrations.map((f) => `${said(f.path)} ${f.how}`), 6)} (in the code; whether a database has it isn't known from here)` })
    for (const { path, how } of files.filter((f) => LOCKS.test(f.path))) {
      const at1 = async (rev) => (await git("show", `${rev}:${path}`)).stdout
      entries.push({ at, kind: "packages", what: `${said(path)}: ${/\.json$/.test(path) && how === "changed" ? packagesOf(await at1(`${sha}^`), await at1(sha)) : how}` })
    }
    const env = files.filter((f) => ENV_FILE.test(f.path) || (SOURCE.test(f.path) && !isTest(f.path))).map((f) => f.path)
    if (env.length) {
      const diff = await git("show", "--format=", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", sha, "--", ...env.slice(0, 200).map((p) => `:(literal)${p}`))
      if (diff.code !== 0 || env.length > 200) missing.push(`environment variables in ${sha.slice(0, 7)}: the change is too large to read`)
      for (const what of diff.code === 0 ? envOf(diff.stdout) : []) entries.push({ at, kind: "env", what })
    }
  }
  const open = (await git("status", "--porcelain")).stdout.split("\n").filter(Boolean).length
  if (open) missing.push(`when ${open} file${open === 1 ? "" : "s"} not committed yet changed: git doesn't know`)
  const ignored = (await git("ls-files", "--others", "--ignored", "--exclude-standard", "--", ".env*")).stdout.split("\n").filter((f) => ENV_FILE.test(f))
  for (const file of ignored) {
    const at = statSync(join(root, file), { throwIfNoEntry: false })?.mtime.toISOString()
    missing.push(`which variables changed in ${said(file)}: git doesn't keep it${at ? ` (last written ${at.slice(0, 16).replace("T", " ")} UTC)` : ""}`)
  }
  return entries
}

async function fromGitHub(root, run, missing) {
  const r = await run("gh", ["api", "--method", "GET", "repos/{owner}/{repo}/deployments?per_page=50"], root)
  if (r.code !== 0) {
    missing.push(`GitHub's deployments: ${r.missing ? "gh isn't installed" : "gh couldn't read them (not signed in, or this project isn't on GitHub)"}`)
    return []
  }
  try {
    return JSON.parse(r.stdout).map((d) => ({ at: new Date(d.created_at).toISOString(), kind: "deploy", what: `GitHub started a deployment to ${said(d.environment, 60)} of ${said(d.sha, 7).replace("…", "")}` }))
  } catch {
    missing.push("GitHub's deployments: its answer couldn't be read")
    return []
  }
}

/** The first line of a log that says error, from `since` on where its lines have a time */
function fromLog(root, log, since, missing) {
  if (!log) {
    missing.push("the first error: no log was given (--log <file>)")
    return []
  }
  let text
  try {
    const file = isAbsolute(log) ? log : join(root, log)
    const { size } = statSync(file)
    if (size <= MAX_LOG) text = readFileSync(file, "utf8")
    else {
      const [fd, bytes] = [openSync(file, "r"), Buffer.alloc(MAX_LOG)]
      readSync(fd, bytes, 0, MAX_LOG, size - MAX_LOG)
      closeSync(fd)
      text = bytes.toString("utf8")
      missing.push(`the start of ${said(log)}: only its last ${MAX_LOG / 1024 / 1024} MB were read`)
    }
  } catch {
    missing.push(`the first error: ${said(log)} couldn't be read`)
    return []
  }
  for (const line of text.split("\n")) {
    if (!ERROR.test(line) || NOT_ERROR.test(line)) continue
    const at = Date.parse(STAMP.exec(line)?.[0].replace(",", ".") ?? "")
    if (at < since) continue
    return [{ ...(!Number.isNaN(at) && { at: new Date(at).toISOString() }), kind: "first error", what: `${said(log, 80)}: ${said(line, 300)}`, untrusted: true }]
  }
  missing.push(`the first error: no line of ${said(log)} says one`)
  return []
}

/**
 * @param {string} root
 * @param {{ since?: string, log?: string, now?: Date, run?: Function, max?: number }} [options]
 * @returns {Promise<{ since: string, entries: { at?: string, kind: string, what: string }[], left: number, missing: string[] }>} oldest first; what has no time is last
 */
export async function whatChanged(root, { since: asked, log, now = new Date(), run = runner(), max = 80 } = {}) {
  const since = sinceTime(asked, now)
  const missing = []
  const kriyas = readState(root).records.filter((r) => r.kind === "smoke").map((r) => ({ at: r.at, kind: "deploy", what: `Kriya deployed ${r.target} of ${r.commit.slice(0, 7)}${r.host ? ` to ${said(r.host)}` : ""}; its check ${r.ok ? "passed" : "didn't pass"}` }))
  const again = stillWorkingLines(root).map((l) => ({ at: l.at, kind: "re-check", what: `${said(l.host)}, ${l.slot} after its deploy: ${l.state}${l.problems ? `: ${said(l.problems.join("; "))}` : ""}` }))
  const entries = [...(await fromGit(root, since, run, missing)), ...kriyas, ...(await fromGitHub(root, run, missing)), ...again, ...fromLog(root, log, since, missing)]
  missing.push("deploys and variables set at the host itself (Vercel's or another's dashboard): Kriya isn't connected to it, so look there too")
  const timed = entries.filter((e) => e.at && Date.parse(e.at) >= since && Date.parse(e.at) <= now.getTime()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const kept = timed.slice(-max)
  return { since: new Date(since).toISOString(), entries: [...kept, ...entries.filter((e) => !e.at)], left: timed.length - kept.length, missing }
}

export function changedText({ since, entries, left, missing }) {
  const wide = Math.max(0, ...entries.map((e) => e.kind.length))
  const time = (at) => (at ? `${at.slice(0, 16).replace("T", " ")}` : "no time given  ")
  return [
    `What changed since ${time(since)} UTC, oldest first. This is the order things happened in, not why anything broke.`,
    FOREIGN.replace("the repository host", "commits, logs and hosts"),
    ...(left ? [`(${left} earlier ${left === 1 ? "one isn't" : "ones aren't"} shown: ask for a shorter time)`] : []),
    ...(entries.length ? entries.map((e) => `${time(e.at)}  ${e.kind.padEnd(wide)}  ${e.what}`) : ["Nothing was found in the sources Kriya could read."]),
    "",
    "Not known from here:",
    ...missing.map((m) => `- ${m}`),
  ].join("\n")
}
