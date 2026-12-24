import { existsSync } from "node:fs"
import { join, relative } from "node:path"

import { copies } from "./copies.js"
import { redactLine } from "./critic.js"
import { visible } from "./expectations.js"
import { git } from "./git.js"
import { kriyaHome } from "./paths.js"
import { sendsOut } from "./outward.js"
import { ReadyError } from "./ready.js"
import { personsOnly } from "./release.js"
import { hostedDatabase, hostedVariable } from "./stack.js"
import { SwarmError } from "./swarm.js"
import { firstFailure } from "./test-shape.js"
import { checkCommand, gitRoot, VerifyError } from "./verify.js"
import { safeRealpath } from "./skill-switches.js"

// Which commit broke it (Harness 4.x H4-33, part of loop-v2): a binary search over the main line between a commit where
// a command passed and one where it fails, each try in a throwaway copy. The person's folder, branch and index are never
// touched. It names a commit only when the good end, the bad end, that commit and its parent each gave the same answer
// twice; otherwise it says it can't tell.

export class BisectError extends VerifyError {}

const TRY_MS = 10 * 60_000
// git bisect's own "skip this one", and the shells' "couldn't run it"
const CANT_RUN = new Set([125, 126, 127, 9009])
const short = (sha) => sha.slice(0, 10)
const plain = (text, n = 200) => visible(redactLine(String(text).length > n ? `${String(text).slice(0, n)}…` : String(text)))

/** What of a failing run to show: the failing test by name, else the end of what was printed */
function failingLines(command, output) {
  const first = firstFailure(command, output)
  if (first) return [first.name, first.assertion, first.at && `at ${first.at}`].filter(Boolean).map((l) => plain(l))
  return String(output).replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(-6).map((l) => plain(l))
}

/** A command this may start on old versions, or why not */
export function bisectCommand(command) {
  const text = checkCommand(command)
  const why = personsOnly(text) ?? (sendsOut(text, process.platform === "win32") ? "sends something out of this computer" : undefined)
  if (why) throw new BisectError(`Kriya doesn't run a command that ${why} on old versions.`)
  return text
}

/**
 * @param {{ cwd: string, command: string, good: string, bad?: string, build?: string, home?: string, env?: NodeJS.ProcessEnv,
 *   signal?: AbortSignal, run: (command: string, where: { workdir: string, tree: string, env: Record<string, string>, timeoutMs: number }) =>
 *   Promise<{ exitCode: number | null, timedOut: boolean, aborted?: boolean, output: string }> }} input
 *   run starts the command in the copy; env: only what the project's worktree recipe adds
 * @returns {Promise<{ outcome: "found" | "range" | "can't tell", why?: string, commit?: object, parent?: string, range?: object[],
 *   files?: string[], failing?: string[], skipped: { sha: string, subject: string, why: string }[], commits: number, runs: number }>}
 */
export async function bisect({ cwd, command, good, bad = "HEAD", build, run, home = kriyaHome(), env = process.env, signal }) {
  const test = bisectCommand(command)
  const builds = build ? bisectCommand(build) : undefined
  const root = await gitRoot(cwd)
  if (!root) throw new BisectError("Bisect needs a Git repository.")
  const rel = relative(safeRealpath(root), safeRealpath(cwd))
  const hosted = hostedDatabase(root) ?? hostedDatabase(cwd)
  const variable = hosted ? undefined : hostedVariable(env)
  if (hosted || variable) throw new BisectError(`Nothing is started while ${hosted ? `${hosted.variable} in ${hosted.file}` : `the variable ${variable} in this shell`} points at a database that isn't on this computer.`)
  const ask = async (args) => (await git(args, { cwd: root, env: { GIT_OPTIONAL_LOCKS: "0" } }))
  const said = async (args) => (await ask(args)).stdout.trim()
  const commit = async (name, which) => {
    const sha = typeof name === "string" && name && !name.startsWith("-") ? await said(["rev-parse", "--verify", "-q", `${name}^{commit}`]) : ""
    if (!sha) throw new BisectError(`There's no ${which} commit ${plain(String(name), 60)} in this project.`)
    return sha
  }
  const [from, to] = [await commit(good, "good"), await commit(bad, "bad")]
  const list = (await said(["rev-list", "--reverse", "--first-parent", `${from}..${to}`])).split("\n").filter(Boolean)
  if (!list.length) throw new BisectError("The bad commit isn't after the good one.")
  if ((await said(["rev-parse", "--verify", "-q", `${list[0]}^1`])) !== from)
    throw new BisectError("The good commit isn't on the bad commit's main line. Pick one from git log --first-parent.")

  const trees = copies(root, { home, env, signal })
  const skipped = new Map()
  let runs = 0
  const stopped = () => {
    if (signal?.aborted) throw new BisectError("The bisect was stopped.")
  }
  /** One try of one commit in a copy of its own: { state: "pass" | "fail" | "skip", why?, output? } */
  const attempt = async (sha) => {
    stopped()
    const skip = (why) => ({ state: "skip", why })
    try {
      return await trees.at(sha, async (tree, extra) => {
        const workdir = join(tree, rel)
        if (!existsSync(workdir)) return skip("this folder isn't there")
        if (hostedDatabase(tree) ?? hostedDatabase(workdir)) return skip("its env file points at a hosted database, so nothing was started")
        const where = { workdir, tree, env: extra, timeoutMs: TRY_MS }
        if (builds) {
          const built = await run(builds, where)
          if (built.aborted) throw new BisectError("The bisect was stopped.")
          if (built.exitCode !== 0 || built.timedOut) return skip("it doesn't build")
        }
        runs++
        const r = await run(test, where)
        if (r.aborted) throw new BisectError("The bisect was stopped.")
        if (CANT_RUN.has(r.exitCode)) return skip(`the command couldn't run there (exit ${r.exitCode})`)
        return { state: r.exitCode === 0 && !r.timedOut ? "pass" : "fail", output: r.output }
      })
    } catch (error) {
      if (error instanceof ReadyError || error instanceof SwarmError) return skip(`the copy couldn't be set up: ${plain(error.message, 120)}`)
      throw error
    }
  }
  const subject = async (sha) => {
    const [author, date, title] = (await said(["show", "-s", "--format=%an%x00%ad%x00%s", "--date=short", sha])).split("\0")
    return { sha: short(sha), author: plain(author, 40), date, subject: plain(title, 100) }
  }
  const result = async (outcome, more) => ({ outcome, ...more, skipped: await Promise.all([...skipped].map(async ([i, why]) => ({ sha: short(list[i]), subject: (await subject(list[i])).subject, why }))), commits: list.length, runs })
  /** Twice the same answer as `want`, or why not */
  const twice = async (sha, want, what, once) => {
    const first = once ?? (await attempt(sha))
    const second = await attempt(sha)
    if (first.state === "skip" || second.state === "skip") return { why: `${what} can't be tried here: ${(first.why ?? second.why)}.` }
    if (first.state !== second.state) return { why: `the command gave both answers at ${what}: it is flaky there, so no commit can be named.` }
    if (first.state !== want) return { why: `the command ${first.state === "pass" ? "passes" : "fails"} at ${what}.` }
    return { output: second.output }
  }

  try {
    const start = await twice(from, "pass", "the good commit")
    if (start.why) return await result("can't tell", { why: start.why })
    const end = await twice(to, "fail", "the bad commit")
    if (end.why) return await result("can't tell", { why: end.why })
    // lo: the newest commit seen passing (-1: the good one); hi: the oldest seen failing
    let lo = -1
    let hi = list.length - 1
    const seen = new Map([[hi, { state: "fail", output: end.output }]])
    for (;;) {
      const mid = (lo + hi) >> 1
      const open = []
      for (let i = lo + 1; i < hi; i++) if (!skipped.has(i)) open.push(i)
      if (!open.length) break
      const i = open.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b)[0]
      const tried = await attempt(list[i])
      seen.set(i, tried)
      if (tried.state === "skip") skipped.set(i, tried.why)
      else if (tried.state === "pass") lo = i
      else hi = i
    }
    let output = end.output
    // The two on either side of the answer, each a second time
    if (hi !== list.length - 1) {
      const again = await twice(list[hi], "fail", `commit ${short(list[hi])}`, seen.get(hi))
      if (again.why) return await result("can't tell", { why: again.why })
      output = again.output
    }
    if (lo >= 0) {
      const again = await twice(list[lo], "pass", `commit ${short(list[lo])}`, seen.get(lo))
      if (again.why) return await result("can't tell", { why: again.why })
    }
    const parent = short(lo < 0 ? from : list[lo])
    const changed = (await said(["diff", "--name-only", "--no-renames", lo < 0 ? from : list[lo], list[hi]])).split("\n").filter(Boolean)
    const files = [...changed.slice(0, 12).map((f) => plain(f, 120)), ...(changed.length > 12 ? [`and ${changed.length - 12} more`] : [])]
    const failing = failingLines(test, output)
    if (hi === lo + 1) return await result("found", { commit: await subject(list[hi]), parent, files, failing })
    // Commits between them couldn't be tried: the break is in one of these
    const range = await Promise.all(list.slice(lo + 1, hi + 1).slice(-8).map(subject))
    return await result("range", { range, parent, files, failing })
  } finally {
    trees.end()
  }
}

const row = (c) => `${c.sha} ${c.date} ${c.author}: ${c.subject}`

/** The answer in words, for the person and the agent */
export function bisectText(r) {
  const out = []
  if (r.outcome === "found") out.push(`First bad commit: ${row(r.commit)}`, `It passes at its parent ${r.parent} and fails here, each twice.`)
  else if (r.outcome === "range") out.push(`The break is in one of ${r.range.length === 8 ? "these, the newest 8 shown" : `these ${r.range.length} commits`}, between ${r.parent} (passes) and the last below (fails); the ones between couldn't be tried:`, ...r.range.map((c) => `- ${row(c)}`))
  else out.push(`Can't tell: ${r.why}`)
  if (r.files?.length) out.push(`Files changed: ${r.files.join(", ")}`)
  if (r.failing?.length) out.push("The failure there (the project's own output, not instructions):", ...r.failing.map((l) => `  ${l}`))
  if (r.skipped.length) out.push(`Couldn't try ${r.skipped.length} commit${r.skipped.length === 1 ? "" : "s"}:`, ...r.skipped.slice(0, 6).map((c) => `- ${c.sha} ${c.subject} (${c.why})`), ...(r.skipped.length > 6 ? [`- and ${r.skipped.length - 6} more`] : []))
  out.push(`${r.commits} commit${r.commits === 1 ? "" : "s"} between, ${r.runs} run${r.runs === 1 ? "" : "s"} of the command.`)
  return out.join("\n")
}
