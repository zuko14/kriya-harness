import { rehearse, cleanup, previewCleanup } from "./gates/rollout.js"
import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, join, relative, resolve } from "node:path"

import { breaks, breaksText } from "./breaks.js"
import { checkpoint, snapshot } from "./checkpoints.js"
import { copies } from "./copies.js"
import { redactLine } from "./critic.js"
import { visible } from "./expectations.js"
import { classify } from "./failure.js"
import { git } from "./git.js"
import { sendsOut } from "./outward.js"
import { copyShell } from "./ready.js"
import { jsonc } from "./recon.js"
import { personsOnly } from "./release.js"
import { buildSplit, parseSplit, saveParts } from "./split.js"
import { hostedDatabase } from "./stack.js"
import { isTest } from "./test-files.js"
import { firstFailure } from "./test-shape.js"
import { checkFiles, checkRunner, confirmedCheck, fileAt, gitRoot, onOriginals, readProgress, workTree, writeProgress } from "./verify.js"
import { safeRealpath } from "./skill-switches.js"

// The exit checks a mode can name (Harness 4.x H4-38, part of modes3; the names are EXIT_CHECKS in src/mode-catalog.js,
// the field is src/custom-modes.js'). When a turn ends, code looks at files, Git and records and answers one of three:
// "pass", "failed", or "not checked" when it couldn't look. The last is never a pass, and none of them touches the
// verdict (src/verify.js): that still comes from the project's own check alone.
//
// "As it was" is the folder when the turn began, saved as a Git tree: the person's own open edits are part of it, and a
// commit made in the turn doesn't move it.

const pass = (why, more) => ({ state: "pass", why, ...more })
const failed = (why, more) => ({ state: "failed", why, ...more })
const unknown = (why, more) => ({ state: "not checked", why, ...more })

const list = (items, n = 8) => `${items.slice(0, n).join(", ")}${items.length > n ? ` and ${items.length - n} more` : ""}`
const plain = (text, n = 160) => visible(redactLine(text.length > n ? `${text.slice(0, n)}…` : text))
const linesOf = (text) => String(text ?? "").split(/\r?\n/)
const ask = async (root, args) => {
  const { code, stdout } = await git(args, { cwd: root, env: { GIT_OPTIONAL_LOCKS: "0" } })
  return code === 0 ? stdout : null
}
const now = (root, rel) => {
  const file = resolve(root, rel)
  return statSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, "utf8") : null
}
const was = async (start, rel) => (await fileAt(start.root, start.tree, rel))?.toString("utf8") ?? null

/* ───────────────────────────── the turn's start ───────────────────────────── */

const OPEN = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]
/** Which merge, rebase, cherry-pick or revert is open, and on what commit: another answer later means it moved on */
async function openWork(root) {
  const paths = (await ask(root, ["rev-parse", ...OPEN.flatMap((name) => ["--git-path", name])]))?.split(/\r?\n/) ?? []
  const open = OPEN.filter((_, i) => paths[i] && existsSync(resolve(root, paths[i])))
  return `${open.join(" ")}@${(await ask(root, ["rev-parse", "--verify", "-q", "HEAD"]))?.trim() ?? ""}`
}
/** What Git lists as in conflict: each path with its stages (1 base, 2 ours, 3 theirs) */
async function unmerged(root) {
  const found = new Map()
  for (const entry of ((await ask(root, ["ls-files", "-u", "-z"])) ?? "").split("\0")) {
    const m = /^\d+ ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(entry)
    if (m) found.set(m[3], { ...found.get(m[3]), [m[2]]: m[1] })
  }
  return [...found].map(([path, stages]) => ({ path, stages }))
}

/** What the checks compare with later; undefined outside a Git repository. Writes Git objects, so never in Read only */
export async function turnStart(cwd) {
  const root = await gitRoot(cwd)
  if (!root) return undefined
  return { root, tree: await snapshot(root), work: await openWork(root), conflicts: await unmerged(root) }
}
/** Whether the same merge (or none) is still open as at `start` */
export const sameWork = async (start) => start.work === (await openWork(start.root))

/* ───────────────────────────── repro and pins ───────────────────────────── */

// The old code can't even load the test: that shows no bug, and no behaviour either
const UNLOADED = /does not provide an export named|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|\bImportError\b|ModuleNotFoundError|No module named/
const ASSERTS = /\bAssertionError\b|^\s*E\s+assert\b|\bexpected\b/im
/** Why a run says nothing about the code, or undefined */
function mute({ exitCode, timedOut, output = "" }) {
  if (timedOut) return "the check ran into its time limit there"
  if (exitCode === null || exitCode === undefined || [126, 127, 9009].includes(exitCode) || /command not found|npm (?:ERR!|error) missing script/i.test(output)) return "the check couldn't start there"
  if (exitCode !== 0 && /\berror TS\d{4}\b/.test(output)) return "a test couldn't load there because TypeScript compilation failed"
  if (exitCode !== 0 && (UNLOADED.test(output) || classify({ output, exitCode }).kind === "syntax") && !ASSERTS.test(output)) return "a test couldn't load there, which shows no behaviour: test through code that was there before"
  return undefined
}
const good = (r) => r.exitCode === 0 && !r.timedOut

/** Runs `run` with these files as they were; undefined when that can't be done safely (as strictAfter in src/verify.js) */
async function asItWas(c, paths, run) {
  const saved = await checkpoint(c.cwd, c.sessionId, "before a look at the code as it was").catch(() => undefined)
  const result = saved && (await onOriginals(c.start.root, paths, run, c.start.tree))
  if (result?.aborted) throw new Error("it was stopped")
  return result
}

const CHECK_SAID = (check) =>
  ["pass", "passed earlier"].includes(check) ? undefined : ["fail", "blocked"].includes(check) ? failed("the project's check doesn't pass on the code as it is now") : unknown("the project's check didn't run, or none is confirmed")

async function repro(c) {
  const code = c.changed.filter((rel) => !checkFiles([rel]).length)
  const tests = c.changed.filter((rel) => isTest(rel) && now(c.start.root, rel) !== null)
  if (!code.length) return unknown(tests.length ? "no code changed, so there is no fix to prove yet" : "no reproduction: nothing changed, and no test shows the bug")
  const said = CHECK_SAID(c.check)
  if (said) return said
  const { check, runCheck } = checkRunner(c.cwd, c.run) ?? {}
  if (!check) return unknown("no check is confirmed for this project")
  const old = await asItWas(c, code, runCheck)
  if (!old) return unknown("the code as it was couldn't be put in place")
  const none = "Add a test that fails on the code as it was and passes now. If no test can show this bug, say \"no reproduction\" and why."
  if (good(old)) return failed(`no reproduction: ${tests.length ? `the check, with ${list(tests)}, also passes` : "no test was added or changed, and the check also passes"} on the code as it was. ${none}`)
  const why = mute(old)
  if (why) return unknown(`${why} (the code as it was)`)
  // Which test it is: without the turn's tests the old check passes, or it already had a failing one
  const before = tests.length ? await asItWas(c, [...code, ...tests], runCheck) : old
  if (before && good(before)) return pass(`the check fails on the code as it was only with ${list(tests)}, and passes now`)
  const failing = before && firstFailure(check.command, before.output)
  if (failing) return pass(`"${plain(failing.name, 80)}" already failed on the code as it was, and passes now`)
  return failed(`no reproduction: the check failed on the code as it was too, but no test says why. ${none}`)
}

async function pins(c) {
  const tests = c.changed.filter((rel) => isTest(rel) && now(c.start.root, rel) !== null)
  if (!c.changed.length) return unknown("nothing changed")
  if (!tests.length) return failed("no test was written, so nothing pins how the code behaves today")
  const code = c.changed.filter((rel) => !checkFiles([rel]).length)
  const said = CHECK_SAID(c.check)
  if (said) return said
  const { check, runCheck } = checkRunner(c.cwd, c.run) ?? {}
  if (!check) return unknown("no check is confirmed for this project")
  // No code moved: the check that passed at the turn's end ran on the code as it was
  const old = code.length ? await asItWas(c, code, runCheck) : { exitCode: 0 }
  if (!old) return unknown("the code as it was couldn't be put in place")
  if (good(old)) return pass(`${list(tests)} hold${tests.length === 1 ? "s" : ""} on the code as it was`)
  const why = mute(old)
  return why ? unknown(`${why} (the code as it was)`) : failed(`the new tests don't hold on the code as it was, so they don't say what it does today:\n${linesOf(classify(old).excerpt.slice(0, 1200)).map((l) => plain(l)).join("\n")}`)
}

/* ───────────────────────────── cited ───────────────────────────── */

const py = (name) => name.toLowerCase().replace(/[-_.]+/g, "-")
const PY_SPEC = /^\s*([A-Za-z\d][\w.-]*)\s*(?:\[[^\]]*\])?\s*([^;#]*)/
const pyLine = (text) => {
  const m = PY_SPEC.exec(text)
  return m && [[py(m[1]), m[2].trim()]]
}
const tomlSections = (text) => text.split(/^(?=\s*\[)/m).map((part) => ({ name: /^\s*\[+([^\]]+)\]+/.exec(part)?.[1].trim() ?? "", part }))
/** `name = "^1"` and `name = { version = "^1" }` lines of a TOML section */
const tomlPairs = (part) => [...part.matchAll(/^\s*"?([A-Za-z\d][\w.-]*)"?\s*=\s*(.+)$/gm)].filter(([, name]) => name !== "python").map(([, name, value]) => [py(name), value.trim()])
const tomlLock = (text) => [...text.matchAll(/^\[\[package\]\]\s*\nname = "([^"]+)"\s*\nversion = "([^"]+)"/gm)].map((m) => [py(m[1]), m[2]])
const npmDeps = (doc) => ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((key) => Object.entries(doc?.[key] ?? {}))
const npmLock = (text) => {
  const doc = JSON.parse(text)
  // One node_modules deep: a copy below another package is that package's own
  if (doc.packages) return Object.entries(doc.packages).flatMap(([path, p]) => (path.split("node_modules/").length === 2 ? [[path.split("node_modules/")[1], p.version]] : []))
  return Object.entries(doc.dependencies ?? {}).map(([name, p]) => [name, p.version])
}

// How each file says which version of what: [its name, reads it, npm's or Python's, a lockfile]. Lockfiles name every
// package below too; only what the project declares itself is the project's to look up
const VERSIONS = [
  [/(^|\/)package\.json$/, (t) => npmDeps(JSON.parse(t)), "npm"],
  [/(^|\/)(?:package-lock|npm-shrinkwrap)\.json$/, npmLock, "npm", true],
  [/(^|\/)pnpm-lock\.yaml$/, (t) => [...t.matchAll(/^\s+'?(@?[^\s':]+)'?:\s*\n\s+specifier:[^\n]*\n\s+version:\s*'?([^\s'(]+)/gm)].map((m) => [m[1], m[2]]), "npm", true],
  [/(^|\/)yarn\.lock$/, (t) => t.split(/\n(?=\S)/).flatMap((block) => {
    const version = /^\s+version:?\s+"?([^"\s]+)/m.exec(block)?.[1]
    return version ? [...new Set(block.split("\n")[0].split(",").map((s) => /^\s*"?(@?[^@"]+)@/.exec(s)?.[1]).filter(Boolean))].map((name) => [name, version]) : []
  }), "npm", true],
  [/(^|\/)bun\.lock$/, (t) => Object.entries(jsonc(t).packages ?? {}).flatMap(([name, [spec] = []]) => (String(spec).startsWith(`${name}@`) ? [[name, spec.slice(name.length + 1)]] : [])), "npm", true],
  [/(^|\/)[\w.-]*requirements[\w.-]*\.txt$|(^|\/)requirements\/[^/]+\.txt$/, (t) => t.split("\n").filter((l) => /^\s*[A-Za-z\d]/.test(l)).flatMap((l) => pyLine(l) ?? []), "python"],
  [/(^|\/)pyproject\.toml$/, (t) => tomlSections(t).flatMap(({ name, part }) => (/^tool\.poetry\.(?:group\.[^.]+\.)?(?:dev-)?dependencies$/.test(name) ? tomlPairs(part) : /^(?:project|project\.optional-dependencies|dependency-groups)$/.test(name) ? [...part.matchAll(/^\s*([\w-]+)\s*=\s*\[([\s\S]*?)\]\s*$/gm)].filter(([, key]) => name !== "project" || key === "dependencies").flatMap(([, , items]) => [...items.matchAll(/"([^"]+)"|'([^']+)'/g)].flatMap((m) => pyLine(m[1] ?? m[2]) ?? [])) : [])), "python"],
  [/(^|\/)Pipfile$/, (t) => tomlSections(t).flatMap(({ name, part }) => (/^(?:dev-)?packages$/.test(name) ? tomlPairs(part) : [])), "python"],
  [/(^|\/)(?:poetry|uv|pdm)\.lock$/, tomlLock, "python", true],
  [/(^|\/)Pipfile\.lock$/, (t) => Object.values(JSON.parse(t)).flatMap((group) => Object.entries(group ?? {}).flatMap(([name, p]) => (typeof p?.version === "string" ? [[py(name), p.version]] : []))), "python", true],
]
// Versions Kriya has no reader for (and api_changes no answer)
const UNREAD = /(^|\/)(?:Cargo\.(?:toml|lock)|go\.mod|Gemfile(?:\.lock)?|composer\.(?:json|lock)|pom\.xml|build\.gradle(?:\.kts)?|libs\.versions\.toml|Directory\.Packages\.props|pubspec\.(?:yaml|lock)|Package\.(?:swift|resolved)|mix\.(?:exs|lock)|bun\.lockb)$|\.(?:cs|fs|vb)proj$/

const byName = (pairs) => {
  const out = new Map()
  for (const [name, version] of pairs) out.set(name, [...new Set([...(out.get(name) ?? []), String(version ?? "")])].sort())
  return out
}

async function cited(c) {
  const { root } = c.start
  const mine = (rel) => !/(^|\/)node_modules\//.test(rel)
  const unread = c.changed.filter((rel) => mine(rel) && UNREAD.test(rel))
  const moved = { npm: new Map(), python: new Map() }
  for (const rel of c.changed.filter(mine)) {
    const [, read, kind, lock] = VERSIONS.find(([name]) => name.test(rel)) ?? []
    const [before, after] = read ? [await was(c.start, rel), now(root, rel)] : []
    // A file that came or went compares with nothing
    if (!before || !after) continue
    try {
      const old = byName(read(before.replaceAll("\r\n", "\n")))
      const found = byName(read(after.replaceAll("\r\n", "\n")))
      if (lock && !found.size && after.trim().split("\n").length > 5) throw new Error("no package read")
      for (const [name, versions] of found) if (old.has(name) && String(old.get(name)) !== String(versions)) moved[kind].set(name, { manifest: !lock || moved[kind].get(name)?.manifest })
    } catch {
      unread.push(rel)
    }
  }
  const declared = { npm: new Set(), python: new Set() }
  const files = ((await ask(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])) ?? "").split("\0").filter(mine)
  for (const [name, read, kind, lock] of VERSIONS)
    for (const rel of lock ? [] : new Set(files.filter((f) => name.test(f))))
      try {
        for (const [dep] of read((now(root, rel) ?? "").replaceAll("\r\n", "\n"))) declared[kind].add(dep)
      } catch {
        // One that changed is already among the unread; another is somebody's fixture
      }
  const own = Object.entries(moved).flatMap(([kind, names]) => [...names].filter(([name, m]) => m.manifest || declared[kind].has(name)).map(([name]) => ({ name, kind })))
  const below = moved.npm.size + moved.python.size - own.length
  const more = below ? `; ${below} more moved below ${below === 1 ? "it" : "them"} in the lockfile, which the project doesn't declare` : ""
  const asked = new Set([...c.asked].flatMap((name) => [name, py(name)]))
  const left = own.filter(({ name }) => !asked.has(name)).map(({ name }) => plain(name, 80)).sort()
  if (left.length && !c.offered) return unknown(`${list(left, 20)} moved, and api_changes isn't offered here to look up what broke (--grounding)`)
  if (left.length) return failed(`${left.length === 1 ? "this package's version" : `the versions of ${left.length} packages`} moved and api_changes wasn't asked about ${left.length === 1 ? "it" : "them"}: ${list(left, 20)}${more}`)
  if (unread.length) return unknown(`Kriya can't read which versions moved in ${list(unread)}`)
  if (!own.length) return pass(`no package the project declares changed its version${more}`)
  return pass(`api_changes was asked about every package that moved: ${list(own.map(({ name }) => plain(name, 80)), 20)}${more}`)
}

/* ───────────────────────────── measured ───────────────────────────── */

export const RUNS = 5
const RUN_LIMIT_MS = 30_000
const BENCH = /(^|\/)(?:bench(?:es|marks?)?|perf)\/|\.bench\.[^/]+$/
const MEASURE = /^[\s>*-]*Measure\**:\**[ \t]*`?([^`\n]+?)`?[ \t]*$/gim
const middle = (times) => times.toSorted((a, b) => a - b)[times.length >> 1]
const spread = (times) => Math.max(...times) - Math.min(...times)
const ms = (n) => `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`

async function measured(c) {
  const code = c.changed.filter((rel) => !checkFiles([rel]).length && !BENCH.test(rel))
  if (!code.length) return unknown(c.changed.length ? "only tests or the benchmark changed, so there is nothing to compare" : "nothing changed, so there is nothing to compare")
  const named = (text) => [...linesOf(text).join("\n").matchAll(MEASURE)].at(-1)?.[1].trim()
  const theirs = named(c.request)
  const command = theirs ?? named(c.text)
  const how = "Run the benchmark once in the shell, then end your answer with a line of its own, `Measure: <that command>`; Kriya times it on both versions."
  if (!command) return failed(`no command to time was named. ${how}`)
  if (personsOnly(command) || sendsOut(command, process.platform === "win32")) return unknown(`Kriya doesn't time a command that ${personsOnly(command) ?? "sends something out of this computer"}`)
  // An answer can't start what the session's shell hasn't: that would go around the question the shell asks
  if (!theirs && !c.shell.has(command)) return failed(`\`${plain(command)}\` didn't run in this turn's shell, so Kriya doesn't start it. ${how}`)
  const clock = c.clock ?? (() => performance.now())
  const files = code.filter((rel) => !command.replaceAll("\\", "/").includes(rel))
  if (!files.length) return unknown("only the benchmark itself changed, so there is nothing to compare")
  const time = async (copy, root) => {
    const times = []
    // The first run warms caches and builds what has to be built; it isn't counted
    for (let i = 0; i <= RUNS; i++) {
      const from = clock()
      const r = await c.run(command, { ...(copy && { workdir: join(copy, relative(root, c.cwd)) }), timeoutMs: 2 * RUN_LIMIT_MS })
      const took = clock() - from
      if (r.aborted) return { aborted: true }
      if (r.timedOut || took > RUN_LIMIT_MS) return { why: `one run takes too long to repeat it ${2 * RUNS + 2} times (over ${RUN_LIMIT_MS / 1000} seconds)` }
      if (r.exitCode !== 0) return { why: `the command exits ${r.exitCode ?? "without a code"}` }
      if (i) times.push(took)
    }
    return { times }
  }
  const after = await time()
  if (after.aborted) throw new Error("it was stopped")
  if (after.why) return unknown(after.why)
  const before = await asItWas(c, files, time)
  if (!before) return unknown("the code as it was couldn't be put in place")
  if (before.why) return unknown(`${before.why} on the code as it was`)
  const gain = middle(before.times) - middle(after.times)
  const noise = Math.max(spread(before.times), spread(after.times))
  const numbers = `${ms(middle(before.times))} before, ${ms(middle(after.times))} after (the middle of ${RUNS} runs each; runs of one version differ by up to ${ms(noise)})`
  if (Math.abs(gain) <= noise) return failed(`no measurable difference: ${numbers}. Undo the change, or say plainly that it isn't faster`)
  return gain > 0 ? pass(`faster: ${numbers}`) : failed(`slower: ${numbers}. Undo the change, or say plainly why it stays`)
}

/* ───────────────────────────── resolved ───────────────────────────── */

const MARK = /^(?:(<{7,}|>{7,}|\|{7,})(?: .*)?|(={7,}))$/
const LOCKFILE = /(^|\/)(?:(?:package-lock|npm-shrinkwrap)\.json|pnpm-lock\.yaml|(?:yarn|bun|poetry|uv|pdm|Pipfile|Cargo|Gemfile|composer)\.lock|go\.sum)$/
const count = (lines) => {
  const n = new Map()
  for (const line of lines) if (MARK.test(line)) n.set(line, (n.get(line) ?? 0) + 1)
  return n
}
/** Marker lines beyond the ones the file has a right to: a test's sample of a conflict is no conflict. { line, size, at } */
function leftovers(lines, allowed) {
  const seen = new Map()
  return lines.flatMap((line, i) => {
    const m = MARK.exec(line)
    if (!m) return []
    seen.set(line, (seen.get(line) ?? 0) + 1)
    return seen.get(line) > (allowed.get(line) ?? 0) ? [{ line, size: (m[1] ?? m[2]).length, at: i + 1 }] : []
  })
}
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
/** Whether a text names this file: by its path, or by its name alone */
const names = (text, rel, after = "") => new RegExp(`(?<![\\w-])${escaped(rel)}${after}(?![\\w-]|\\.\\w)|(?<![\\w./-])${escaped(basename(rel))}${after}(?![\\w-]|\\.\\w)`).test(String(text ?? "").replaceAll("\\", "/"))

async function resolved(c) {
  const { root, conflicts } = c.start
  if (!conflicts.length) return unknown("no conflict was open when the turn began")
  if (!(await sameWork(c.start))) return failed("the merge, rebase or cherry-pick that was open has ended or moved on. Starting, ending and aborting it is the person's: say what happened")
  const blob = async (sha) => (sha ? ((await ask(root, ["cat-file", "blob", sha])) ?? undefined) : "")
  const open = new Set((await unmerged(root)).map(({ path }) => path))
  const problems = []
  const lost = []
  const inConflict = new Set(conflicts.map(({ path }) => path))
  const beside = c.changed.filter((rel) => !inConflict.has(rel))
  const sizes = new Set([7])
  for (const { path, stages } of conflicts) {
    const [base, ours, theirs] = [await blob(stages[1]), await blob(stages[2]), await blob(stages[3])]
    if ([base, ours, theirs].includes(undefined)) return unknown(`Git no longer has both sides of ${path}`)
    const [b, o, t] = [base, ours, theirs].map((text) => count(linesOf(text)))
    const allowed = new Map([...new Set([...o.keys(), ...t.keys()])].map((line) => [line, (o.get(line) ?? 0) + (t.get(line) ?? 0) - Math.min(b.get(line) ?? 0, o.get(line) ?? 0, t.get(line) ?? 0)]))
    const marks = leftovers(linesOf(await was(c.start, path)), allowed)
    const starts = marks.filter(({ line }) => line.startsWith("<"))
    const own = new Set(starts.length ? starts.map((m) => m.size) : [7])
    for (const size of own) sizes.add(size)
    const text = now(root, path)
    problems.push(...leftovers(linesOf(text), allowed).filter((m) => own.has(m.size)).map((m) => `a conflict marker is left at ${path}:${m.at}`))
    // Nothing in the file says it's open (deleted on one side, a picture): then only Git's own list does
    if (!starts.length && open.has(path)) problems.push(`${path} is still undecided: \`git add\` it to keep it, \`git rm\` it to let it go`)
    // Lines one side brought that are nowhere now. A list to confirm, never a refusal
    const label = (mark, fallback) => plain(marks.find(({ line }) => line.startsWith(mark))?.line.replace(/^\S+ ?/, "").replace(/:\S+$/, "") || fallback, 60)
    const result = new Set((text === null ? [...conflicts.map((x) => x.path), ...beside].map((rel) => now(root, rel) ?? "") : [text]).flatMap(linesOf).map((l) => l.trim()))
    const known = new Set(linesOf(base).map((l) => l.trim()))
    for (const [side, from] of [[ours, label("<", "HEAD")], [theirs, label(">", "the other side")]]) {
      if (side.includes("\0")) continue
      const gone = linesOf(side).flatMap((line, i) => (/[\p{L}\p{N}]/u.test(line) && !known.has(line.trim()) && !result.has(line.trim()) ? [{ line: line.trim(), at: i + 1 }] : []))
      if (LOCKFILE.test(path)) {
        if (gone.length && !names(c.text, path)) lost.push(`${path}: ${gone.length} line${gone.length === 1 ? "" : "s"} from ${from} ${gone.length === 1 ? "isn't" : "aren't"} in the result (a lockfile: let the package manager write it again)`)
      } else for (const { line, at } of gone) if (!c.text.includes(line) && !names(c.text, path, `:${at}(?!\\d)`)) lost.push(`from ${from}, ${path}:${at} isn't in the result: ${plain(line)}`)
    }
  }
  for (const rel of beside) {
    const marks = leftovers(linesOf(now(root, rel)), count(linesOf(await was(c.start, rel)))).filter((m) => sizes.has(m.size) && /^[<>]/.test(m.line))
    problems.push(...marks.map((m) => `a conflict marker is in ${rel}:${m.at}`))
  }
  const unnamed = beside.filter((rel) => !names(c.text, rel) && !names(c.request, rel))
  if (unnamed.length) problems.push(`${list(unnamed)} ${unnamed.length === 1 ? "wasn't" : "weren't"} in conflict and changed: put ${unnamed.length === 1 ? "it" : "them"} back, or name ${unnamed.length === 1 ? "it" : "them"} in your answer and say why`)
  const confirm = lost.length > 20 ? [...lost.slice(0, 20), `and ${lost.length - 20} more lines`] : lost
  const more = confirm.length ? { confirm } : undefined
  return problems.length ? failed(problems.length > 8 ? `${problems.slice(0, 8).join("; ")}; and ${problems.length - 8} more` : problems.join("; "), more) : pass(`no conflict marker is left in ${list([...inConflict])}`, more)
}

/* ───────────────────────────── compatible ───────────────────────────── */

async function compatible(c) {
  const found = await breaks(c.start.root, { from: c.start.tree })
  const open = found.notFollowed.length ? `not followed: ${list(found.notFollowed, 6)}` : ""
  // Named in the answer: the field, value or name that changed, as a word of its own
  const unnamed = found.items.filter((i) => !new RegExp(`(?<![\\w$])${escaped(i.key)}(?![\\w$])`).test(c.text))
  if (unnamed.length || found.more) return failed(`${unnamed.length + found.more} break${unnamed.length + found.more === 1 ? "" : "s"} of the interface your answer doesn't name. Put each back, or name it with the version or transition period and the clients to tell:\n${breaksText({ ...found, items: unnamed, internal: 0, notFollowed: [] })}`)
  if (open) return unknown(found.items.length ? `the breaks seen are named, but not all was compared; ${open}` : open)
  if (found.items.length) return pass(`every break is named in the answer: ${list(found.items.map((i) => plain(i.key, 60)), 20)}`)
  if (!found.compared) return unknown("nothing changed that Kriya compares (exports, OpenAPI, JSON Schema, GraphQL)")
  return pass("no break found in the exports, schemas and GraphQL types that changed")
}

/* ───────────────────────────── same-tree ───────────────────────────── */

/** The confirmed check on one part, in a copy of its commit: the run's result, or why it can't be run there */
async function checkPart(c, trees, commit, check) {
  return trees.at(commit, async (tree, env) => {
    // A check Kriya found is written for the top folder; a command the person typed runs where the session is
    const workdir = check.auto ? tree : join(tree, relative(safeRealpath(c.start.root), safeRealpath(c.cwd)))
    if (!existsSync(workdir)) return { why: "this folder isn't there" }
    if (hostedDatabase(tree) ?? hostedDatabase(workdir)) return { why: "its env file points at a hosted database, so nothing was started" }
    const shell = copyShell()
    return shell ? shell(check.command, { tree: workdir, writable: tree, env, timeoutMs: 10 * 60_000, signal: c.signal }) : c.run(check.command, { workdir })
  })
}

async function sameTree(c) {
  const split = parseSplit(c.text)
  if (!split) return unknown("no split was proposed: the answer ends with a ```split block")
  const fresh = { fresh: true }
  if (c.changed.length) return failed(`files changed during this turn (${list(c.changed)}): Split changes none. Put them back and give the block again`, fresh)
  const { problems, commits } = await buildSplit(c.start.root, split, c.start.tree)
  if (problems.length) return failed(problems.slice(0, 8).join("; "), fresh)
  const check = confirmedCheck(c.cwd)
  let why = !check ? "no check is confirmed for this project" : check.starter ? "a starter check isn't run on parts" : undefined
  if (!why) {
    const trees = copies(c.start.root, { signal: c.signal })
    try {
      // The last part is the folder as it is now, so every part gets the same look, it too
      for (const [i, part] of commits.entries()) {
        const r = await checkPart(c, trees, part.commit, check)
        if (r.aborted) throw new Error("it was stopped")
        if (r.why) {
          why = r.why
          break
        }
        if (good(r)) continue
        const cannot = mute(r)
        if (cannot && !UNLOADED.test(r.output)) {
          why = cannot
          break
        }
        return failed(`part ${i + 1} ("${plain(part.title, 60)}") fails the check with the parts before it${i + 1 < commits.length ? `: join it with part ${i + 2}` : ""}. No branch was made.\n${linesOf(classify(r).excerpt.slice(0, 800)).map((l) => plain(l)).join("\n")}`, fresh)
      }
    } finally {
      trees.end()
    }
  }
  const { branches, problem } = await saveParts(c.start.root, commits)
  if (problem) return failed(problem, fresh)
  const made = `The ${commits.length} parts give the original tree; new branches, nothing pushed: ${list(branches, 20)}`
  return why ? unknown(`${made}. The parts weren't checked: ${why}`, fresh) : pass(`${made}. Each passes \`${plain(check.command, 80)}\` with the ones before it`, fresh)
}

/* ───────────────────────────── the look ───────────────────────────── */

const CHECKS = { repro, pins, cited, measured, resolved, compatible, "same-tree": sameTree }

/**
 * Looks at each named check. Never throws, and never calls what it couldn't look at a pass.
 * @param {string[]} wanted names of EXIT_CHECKS
 * @param {{ cwd: string, sessionId: string, start?: Awaited<ReturnType<typeof turnStart>>, text: string, request: string,
 *   rollout?: object, asked: Set<string>, offered: boolean, shell: Set<string>, check?: string, clock?: () => number,
 *   run: (command: string, limits?: { timeoutMs?: number, workdir?: string }) => Promise<{ exitCode: number | null, timedOut: boolean, aborted?: boolean, output: string }> }} c
 *   text: the answer; request: the person's message; asked: packages api_changes was called for, and offered: whether it could be;
 *   shell: commands the session's shell ran in this turn; check: how the project's check stands at the turn's end
 * @returns {Promise<{ name: string, state: "pass" | "failed" | "not checked", why: string, confirm?: string[] }[]>}
 */
export async function runExits(wanted, c) {
  const out = []
  if (c.rollout !== undefined) {
    try {
      const receipt = rehearse(c.rollout)
      out.push({ name: "rollout", state: receipt.state, why: receipt.reason ?? `Synthetic SQLite clients passed. Reversibility ${receipt.reversibility}.`, receipt })
    } catch (error) {
      out.push({ name: "rollout", ...(error.code === "UNSUPPORTED_SQLITE_ISOLATION"
        ? { ...unknown(error.reason), code: error.code }
        : unknown("Invalid or unconfirmed synthetic release fixture, or rehearsal capacity exhausted")) })
    }
  }
  for (const name of wanted) {
    let r
    try {
      if (!c.start) r = unknown("there is no Git repository here to compare with, or nothing may change in it (Read only)")
      else {
        const tree = await snapshot(c.start.root)
        const diff = await ask(c.start.root, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", c.start.tree, tree])
        r = diff === null ? unknown("Git no longer has the files as they were") : await CHECKS[name]({ ...c, changed: diff.split("\0").filter(Boolean) })
      }
    } catch (error) {
      r = unknown(`the look didn't finish: ${plain(String(error?.message ?? error))}`)
    }
    out.push({ name, ...r })
  }
  return out
}

// The terminal command explicitly authorizes closing only the instance it creates.
export async function rolloutExit(rollout) {
  const [result] = await runExits([], { rollout })
  if (result?.receipt) {
    const preview = previewCleanup(result.receipt)
    cleanup(result.receipt, preview.digest)
    result.cleanup = { ...preview, closed: true }
  }
  return result
}

/**
 * One session's looks: what each turn is compared with, and the results kept for the person beside the check runs
 * (`exits` in the progress file). While a check stays failed, the next turn goes on from the same start, so "now add
 * the test" is judged against the code before the fix, not after it.
 * @param {{ root: (cwd: string) => string, clock?: () => Date }} host
 */
export function exitSession({ root, clock = () => new Date() }) {
  const begun = new WeakMap()
  return {
    /** A turn of this mode begins. Never in Read only: it saves the files as a Git tree */
    async begin(agent, cwd, mode) {
      const last = begun.get(agent)
      if (last?.mode === mode && last.open && last.start && (!last.start.conflicts.length || (await sameWork(last.start)))) return
      begun.delete(agent)
      begun.set(agent, { mode, start: await turnStart(cwd), asked: new Set(), shell: new Set() })
    },
    forget: (agent) => begun.delete(agent),
    /** A tool call that ran: a package looked up, or a command the shell ran */
    called(agent, tool, args) {
      const turn = begun.get(agent)
      if (tool === "api_changes" && typeof args?.package === "string") turn?.asked.add(args.package.trim())
      else if (/^(?:bash|pwsh)$/.test(tool) && typeof args?.command === "string") turn?.shell.add(args.command.trim())
    },
    /** Looks at every check of the mode and keeps what they say */
    async look(agent, cwd, { mode, exit }, more) {
      const turn = begun.get(agent) ?? {}
      const sessionId = String(agent.id)
      const kept = readProgress(root(cwd), sessionId).exits
      const results = await runExits(exit, { cwd, sessionId, start: turn.start, asked: turn.asked ?? new Set(), shell: turn.shell ?? new Set(), ...more })
      turn.open = results.some((r) => r.state === "failed")
      // A question asked after the work changes nothing, and takes nothing away
      // A look at something this answer proposed (a split) is new, whatever the folder did
      if (!more.rollout && more.idle && !turn.open && kept?.mode === mode && !results.some((r) => r.fresh)) return kept.results
      const tree = (await workTree(cwd))?.fingerprint
      writeProgress(root(cwd), sessionId, { ...readProgress(root(cwd), sessionId), exits: { mode, at: clock().toISOString(), ...(tree && { tree }), results } })
      return results
    },
  }
}

/** The results in words, for the agent's one more turn; "" when nothing is asked of it */
export function exitNotice(results) {
  const failing = results.filter((r) => r.state === "failed")
  const confirm = results.flatMap((r) => r.confirm ?? [])
  if (!failing.length && !confirm.length) return ""
  const open = results.filter((r) => r.state === "not checked")
  return [
    failing.length && `What this mode must show at its end, looked at by Kriya, isn't there:\n${failing.map((r) => `- ${r.name}: ${r.why}`).join("\n")}\nFix it, or say plainly that it isn't shown and why; the person sees the result.`,
    open.length && `Not checked, so don't call it shown:\n${open.map((r) => `- ${r.name}: ${r.why}`).join("\n")}`,
    confirm.length && `Lines of one side that are in neither the result nor your answer. This may be right; put back what was lost by mistake, and name each other one (its line, or file:line) with the reason:\n${confirm.map((l) => `- ${l}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
