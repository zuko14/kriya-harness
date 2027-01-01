import { existsSync } from "node:fs"
import { basename, extname, isAbsolute, join, relative } from "node:path"

import { classify } from "./failure.js"
import { importGraph } from "./recon.js"
import { canonicalPath } from "./skill-switches.js"
import { isSource, saysNothing, testCommands } from "./strict.js"
import { isTest } from "./test-files.js"

// Flaky, or broken? (Harness 4.x H4-32; with loop v2). The runs that were made anyway say it: the same files (the
// fingerprint each run keeps), the same command, two answers. Nothing here is a pass and nothing here changes a verdict.
// "The same files" is all it claims: a port, the clock or a file Git ignores may be the cause.

// How a check that ran and said no is classed (src/failure.js). A missing tool or package ("environment") isn't an
// answer about these files; a refusal of Kriya's own ("no reproduction", a gate) and a run on the committed tests
// ("tests changed") aren't the check's
const ANSWERS = new Set(["assertion", "type", "syntax", "unknown", "timeout"])
const answers = (run) => [
  ...(run.command && !run.red && !run.onOriginals && (run.status === "pass" || ANSWERS.has(run.kind)) ? [[run.command, run.status]] : []),
  // The strict loop runs the change's own tests first: those passed, whatever the rest then said
  ...(run.targeted ? [[run.targeted, "pass"]] : []),
]

/**
 * The latest earlier run that gave the other answer on the same files, or undefined.
 * @param {any[]} runs what the session recorded before
 * @param {{ tree?: string, command?: string, status?: "pass" | "fail", kind?: string, targeted?: string }} run the one just made; no command when Kriya refused the step before or after it
 * @returns {{ at: string, was: "pass" | "fail", now: "pass" | "fail", targeted?: true } | undefined}
 */
export function flake(runs, { tree, ...run }) {
  if (!tree) return undefined
  const now = answers(run)
  for (const before of runs.toReversed()) {
    if (before.tree !== tree) continue
    for (const [command, was] of answers(before)) {
      const other = now.find(([c, status]) => c === command && status !== was)
      if (other) return { at: before.at, was, now: other[1], ...(command !== run.command && { targeted: true }) }
    }
  }
  return undefined
}

const two = (n) => String(n).padStart(2, "0")
const clock = (at, day) => {
  const d = new Date(at)
  return `${day ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` : ""}${two(d.getHours())}:${two(d.getMinutes())}`
}

/** What the agent and the person read of a marked run, in this computer's time; the day too when the two runs weren't on one */
export function flakyText({ at, flaky }) {
  const days = new Date(at).toDateString() !== new Date(flaky.at).toDateString()
  return `${flaky.targeted ? "The tests nearest this change" : "This check"} gave both answers on the same files (${clock(flaky.at, days)} ${flaky.was}, ${clock(at, days)} ${flaky.now})`
}

// How each runner names the file of a failing test: node's spec and TAP output, vitest and jest, pytest
const NAMED = [/^test at (.+?):\d+:\d+\s*$/, /^\s*location: '(.+?):\d+:\d+'/, /^\s*(?:FAIL|×|✗)\s+(?:\|[^|]+\|\s+)?(\S+)/, /^FAILED (\S+?)(?:::|\s|$)/]

/** The test files a failed run's output names, from the repository's top; `folders`: where the command may have run */
export function failingTests(output, root, folders) {
  const found = new Set()
  for (const line of String(output ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    const named = NAMED.map((re) => re.exec(line)?.[1]).find(Boolean)?.replace(/\\\\/g, "\\")
    if (!named) continue
    const file = isAbsolute(named) ? named : folders.map((f) => join(f, named)).find((f) => existsSync(f))
    if (!file || !existsSync(file)) continue
    const rel = relative(canonicalPath(root), canonicalPath(file)).replaceAll("\\", "/")
    if (!rel.startsWith("../") && isTest(rel)) found.add(rel)
  }
  return [...found].sort()
}

// Read by people: a change here moves no test, unless one names the file
const PROSE = /(^|\/)(LICENSE|CHANGELOG|README)[^/]*$|\.(md|txt|png|jpe?g|gif|webp|svg|ico)$/i
// Loaded by a runner without any test importing it
const IMPLICIT = /(^|\/)(conftest\.py|__init__\.py|[^/]*(?:setup|config)[^/]*)$/i

/**
 * Why a change may have caused these tests' failure, or undefined when nothing leads from one to the other.
 * shortcut: imports and names in the text, not a run's own file reads; a package of the same repository imported by
 * its package name isn't followed. The worst case is one test run too many, which counts for nothing.
 */
function reach(root, tests, changed) {
  const graph = importGraph(root)
  const seen = new Set(tests)
  for (const rel of seen) for (const next of graph.importsOf.get(rel) ?? []) seen.add(next)
  const texts = [...seen].map((rel) => graph.text(rel))
  for (const rel of changed) {
    const name = basename(rel)
    const stem = name.slice(0, name.length - extname(name).length).replace(/[^\w]/g, "\\$&")
    const word = new RegExp(`[/."'\`\\s]${stem}(?:[."'\`/\\s]|$)`)
    if (seen.has(rel) || texts.some((t) => t.includes(name) || (isSource(rel) && word.test(t)))) return `the change to ${rel} can reach ${tests.join(", ")}`
  }
  const unknown = changed.find((rel) => IMPLICIT.test(rel) || (!isSource(rel) && !PROSE.test(rel)))
  return unknown && `Kriya can't tell whether the change to ${unknown} reaches ${tests.join(", ")}`
}

const MAX_ALONE = 3
const KEPT = 50

/** The step label that asks for it: no field of its own, so the tool stays as it was for whoever never needs it */
export const RERUN_ALONE = "rerun alone"

/** What a rerun would run, or `no`: why there is none. Runs nothing */
async function aloneNow({ cwd, sessionId, since }) {
  const { changedWork, confirmedCheck, gitRoot, readProgress } = await import("./verify.js")
  const check = confirmedCheck(cwd)
  const progress = check && readProgress(check.root, sessionId)
  const last = progress?.runs.at(-1)
  if (last?.status !== "fail") return { no: "there is no failed run to look at again" }
  const root = await gitRoot(cwd)
  const { work } = root ? await changedWork(cwd, progress.plan, since) : {}
  if (!work) return { no: "Kriya compares the files through Git, and there is no repository here" }
  if (work.fingerprint !== last.tree) return { no: "the files changed since the check failed. Call kriya_verify for them as they are now" }
  if (!last.failing?.length) return { no: "the failed run doesn't say which test file failed" }
  if (last.failing.length > MAX_ALONE) return { no: `${last.failing.length} test files failed, which is no one flaky test` }
  const names = last.failing.join(", ")
  if (progress.alone?.some((a) => a.tree === last.tree && a.files.join() === last.failing.join())) return { no: `${names} was already run alone on these files` }
  const why = reach(root, last.failing, work.changed)
  if (why) return { no: `${why}, so the failure is this work's until shown otherwise` }
  const [here, top] = [canonicalPath(cwd), canonicalPath(root)]
  const files = last.failing.map((rel) => relative(here, join(top, rel)).replaceAll("\\", "/"))
  const commands = files.some((f) => f.startsWith("../")) ? [] : testCommands(cwd, files, process.platform, { top: root, check: check.command })
  if (!commands.length || commands.reduce((n, c) => n + c.files.length, 0) !== files.length) return { no: `Kriya has no command that runs ${names} alone in this project` }
  return { names, commands, last, home: check.root }
}

/** The line a failure's answer ends with when the failing test may be run alone; undefined otherwise */
export async function offerAlone(input) {
  const { names } = await aloneNow(input)
  return names && `Nothing you changed seems to reach ${names}. If that is so, kriya_verify with the step "${RERUN_ALONE}" runs it alone, once, to tell flaky from broken. That is never a pass.`
}

/**
 * One run of the failing test's file alone, when the agent asks for it: only right after a failed run, only on the files
 * that run saw, once, and only when this work's changes can't have reached the test. Kept apart from the runs of the
 * check, so it uses no attempt and no verdict reads it.
 * @param {{ cwd: string, sessionId: string, since?: string, run: (command: string, limits?: any) => Promise<any>, now?: () => Date }} input
 * @returns {Promise<{ status: "rerun alone", step: string, passed?: boolean, text: string }>}
 */
export async function rerunAlone({ run, now = () => new Date(), ...input }) {
  const { readProgress, VerifyError, writeProgress } = await import("./verify.js")
  const result = (text, more) => ({ status: RERUN_ALONE, step: RERUN_ALONE, ...more, text })
  const none = (why) => result(`Not run again: ${why}. Nothing was checked; the step stands as it was.`)
  const { no, names, commands, last, home } = await aloneNow(input)
  if (no) return none(no)
  const started = now()
  let passed = true
  for (const c of commands) {
    const r = await run(c.command)
    if (r.aborted) throw new VerifyError("The check was stopped.")
    if (r.exitCode === 0 && !r.timedOut) continue
    if (saysNothing(c, r) || classify(r).kind === "environment") return none(`${names} couldn't run alone here (exit ${r.exitCode ?? "none"})`)
    passed = false
  }
  const kept = readProgress(home, input.sessionId)
  writeProgress(home, input.sessionId, { ...kept, alone: [...(kept.alone ?? []), { at: started.toISOString(), step: last.step, tree: last.tree, files: last.failing, status: passed ? "pass" : "fail" }].slice(-KEPT) })
  const when = `${names} failed in the check at ${clock(last.at)}`
  return result(
    passed
      ? `${when} and passed alone at ${clock(started)}, on the same files: it is flaky, or it depends on the tests that run beside it. This is no pass of the check, and step "${last.step}" still fails. Don't change code to suit it: tell the person, and call kriya_verify for the step again, which decides.`
      : `${when} and fails alone too, on the same files. Nothing here says flaky: find the cause.`,
    { passed },
  )
}
