import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"

import { snapshot, trackedRoot } from "./checkpoints.js"
import { copies } from "./copies.js"
import { visible } from "./expectations.js"
import { git } from "./git.js"
import { tokenize } from "./named.js"
import { kriyaHome } from "./paths.js"
import { importGraph, targetedTests } from "./recon.js"
import { isTest } from "./sentinel.js"
import { ladder } from "./strict.js"
import { VerifyError } from "./verify.js"

// Would the tests notice (Harness 4.0 H4-34; `kriya verify mutants`, or asked of kriya_verify after a pass, under
// gates)? A few small wrong changes to the changed lines, each tried on the tests that use them, in a throwaway copy.
// A change the tests still pass with is shown. A finding only: it never touches a verdict or the person's files, and a
// shown change may be one that can't matter.
//
// shortcut: four kinds of change, in JavaScript, TypeScript and Python, read from tokens; only targeted tests (vitest,
// jest, node --test, pytest) are run. Add a kind or a runner when real gaps get through.

export class MutantsError extends VerifyError {}

const MAX_TRIES = 12
const MAX_SHOWN = 5
const BUDGET_MS = 5 * 60_000
const CODE = /\.(?:[cm]?[jt]s|[jt]sx|py)$/
const FLIP = { "<": "<=", "<=": "<", ">": ">=", ">=": ">", "===": "!==", "!==": "===", "==": "!=", "!=": "==" }
const JOIN = { "&&": "||", "||": "&&", and: "or", or: "and" }

/** The new side's line numbers that the change added or rewrote, by file */
export async function changedLines(root, from, to) {
  const { code, stdout } = await git(["diff-tree", "-r", "-p", "-U0", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", from, to], { cwd: root })
  if (code !== 0) throw new MutantsError("git couldn't read the changed lines.")
  const out = new Map()
  let file
  for (const line of stdout.split("\n")) {
    if (line.startsWith("+++ ")) file = line.startsWith("+++ b/") ? line.slice(6).replace(/\t$/, "") : undefined
    const hunk = file && /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk) continue
    if (!out.has(file)) out.set(file, new Set())
    for (let n = Number(hunk[1]), end = n + Number(hunk[2] ?? 1); n < end; n++) out.get(file).add(n)
  }
  return out
}

/** The small wrong changes a file's changed lines allow: { at, length, to, line, was, kind } */
export function mutations(rel, text, lines) {
  const py = rel.endsWith(".py")
  const tokens = tokenize(text, py)
  const out = []
  const add = (i, kind, to, end = i) => {
    const at = tokens[i].at
    const length = tokens[end].at + tokens[end].t.length - at
    if (!py && /^\s*(?:import|export\s+\*|export\s*\{)/.test(text.split("\n")[tokens[i].line - 1] ?? "")) return
    out.push({ at, length, to, line: tokens[i].line, column: at - text.lastIndexOf("\n", at - 1) - 1, was: text.slice(at, at + length), kind })
  }
  tokens.forEach(({ t, at, line }, i) => {
    if (!lines.has(line) || text.slice(at, at + t.length) !== t) return
    // A `<` of a generic or a tag has no space on either side
    if (Object.hasOwn(FLIP, t) && (!/^[<>]$/.test(t) || (/\s/.test(text[at - 1] ?? "") && /\s/.test(text[at + 1] ?? "")))) add(i, "compare", FLIP[t])
    else if (Object.hasOwn(JOIN, t) && (py === /^(?:and|or)$/.test(t))) add(i, "join", JOIN[t])
    else if (/^\d+$/.test(t) && t.length < 10 && !/^0\d/.test(t)) add(i, "number", String(Number(t) + 1))
    else if (t === "if" && !py && tokens[i + 1]?.t === "(") {
      let depth = 0
      let k = i + 1
      for (; k < tokens.length; k++) {
        if (tokens[k].t === "(") depth++
        else if (tokens[k].t === ")" && --depth === 0) break
      }
      // The whole condition, on this line
      if (k < tokens.length && k > i + 2 && tokens[k].line === line && !/^(?:true|false)$/.test(tokens[i + 2].t)) add(i + 2, "condition", "false", k - 1)
    } else if ((t === "if" || t === "elif") && py && tokens[i].first) {
      let k = i + 1
      for (let depth = 0; k < tokens.length && tokens[k].line === line && !(depth === 0 && tokens[k].t === ":"); k++) depth += /^[([{]$/.test(tokens[k].t) ? 1 : /^[)\]}]$/.test(tokens[k].t) ? -1 : 0
      if (k > i + 1 && tokens[k]?.t === ":" && tokens[k].line === line && !/^(?:True|False)$/.test(tokens[i + 1].t)) add(i + 1, "condition", "False", k - 1)
    }
  })
  return out
}

/** At most `max` of them, taking each kind and each file in turn */
function chosen(found, max) {
  const groups = new Map()
  for (const m of found) {
    const key = `${m.kind} ${m.file}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(m)
  }
  const out = []
  const lists = [...groups.values()]
  for (let i = 0; out.length < max && lists.some((l) => l[i]); i++) for (const l of lists) if (l[i] && out.length < max) out.push(l[i])
  return out
}

/** What changed since `from` and the small wrong changes it allows. Runs nothing of the project */
async function changes(cwd, from) {
  const tracked = await trackedRoot(cwd)
  if (!tracked || tracked.shadow) throw new MutantsError("The mutation check needs a git repository.")
  const root = tracked.root
  const head = await git(["rev-parse", "--verify", "-q", `${from}^{commit}`], { cwd: root })
  if (head.code !== 0 || String(from).startsWith("-")) throw new MutantsError(`There's no commit ${String(from).slice(0, 60)} to compare with.`)
  const tree = await snapshot(root)
  const lines = await changedLines(root, head.stdout.trim(), tree)
  const files = [...lines.keys()].filter((f) => CODE.test(f) && !isTest(f) && !f.endsWith(".d.ts"))
  const found = []
  for (const file of files) {
    const at = join(root, file)
    let text
    try {
      if (!lstatSync(at).isFile() || lstatSync(at).size > 1_000_000) continue
      text = readFileSync(at, "utf8")
    } catch {
      continue
    }
    found.push(...mutations(file, text, lines.get(file)).map((m) => ({ ...m, file })))
  }
  return { root, head, tree, files, found }
}

/** Whether there is anything on the changed lines to try */
export const mutable = async (cwd) => (await changes(cwd, "HEAD")).found.length > 0

/**
 * @param {{ cwd: string, from?: string, home?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal, budgetMs?: number, now?: () => number,
 *   run: (command: string, where: { workdir: string, tree: string, env: Record<string, string>, timeoutMs: number }) => Promise<{ exitCode: number | null, timedOut: boolean, aborted?: boolean, output: string }> }} input
 * @returns {Promise<{ outcome: "clean" | "survivors" | "can't tell" | "not checked", why?: string, survivors: { file: string, line: number, was: string, to: string }[], tried: number, caught: number, notTried: number, tests: string[] }>}
 */
export async function mutants({ cwd, from = "HEAD", run, home = kriyaHome(), env = process.env, signal, budgetMs = BUDGET_MS, now = Date.now }) {
  const { root, head, tree, files, found } = await changes(cwd, from)
  const none = { survivors: [], tried: 0, caught: 0, notTried: 0, tests: [] }
  const unchecked = (why) => ({ outcome: "not checked", why, ...none })
  if (!found.length) return unchecked("no changed line in JavaScript, TypeScript or Python has anything these small changes apply to")
  const tests = targetedTests(root, files, importGraph(root))
  const commands = ladder(root, files, tests, [], process.platform, { top: root }).filter((r) => r.level === 3).map((r) => r.command)
  if (!commands.length) return { ...unchecked("no tests that use the changed files were found (vitest, jest, node --test or pytest)"), tests }

  // The working tree as a commit of its own, on no branch, for the copy
  const made = await git(["-c", "user.name=Kriya", "-c", "user.email=kriya@localhost", "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", head.stdout.trim(), "-m", "kriya: mutation check"], { cwd: root })
  if (made.code !== 0) throw new MutantsError("git couldn't make the throwaway copy's commit.")
  const deadline = now() + budgetMs
  const stopped = () => {
    if (signal?.aborted) throw new MutantsError("The mutation check was stopped.")
  }
  const trees = copies(root, { home, env, signal })
  try {
    return await trees.at(made.stdout.trim(), async (copy, extra) => {
      /** The targeted tests once: "pass", "fail", or "time" when the budget ran out */
      const test = async (limit) => {
        for (const command of commands) {
          stopped()
          const left = deadline - now()
          if (left <= 0) return "time"
          const r = await run(command, { workdir: copy, tree: copy, env: extra, timeoutMs: Math.min(limit, left) })
          if (r.aborted) throw new MutantsError("The mutation check was stopped.")
          if (r.timedOut) return limit >= left ? "time" : "fail"
          if (r.exitCode !== 0) return "fail"
        }
        return "pass"
      }
      const started = now()
      const first = await test(budgetMs)
      const slow = now() - started
      const second = first === "time" ? "time" : await test(budgetMs)
      const cant = (why) => ({ outcome: "can't tell", why, ...none, tests })
      if (first === "time" || second === "time") return cant("the tests take longer than the check's five minutes")
      if (first !== second) return cant("the tests gave both answers with nothing changed: they are flaky")
      if (first === "fail") return cant("the tests fail with nothing changed")

      const list = chosen(found, MAX_TRIES)
      const survivors = []
      let tried = 0
      let caught = 0
      for (const m of list) {
        const file = join(copy, m.file)
        // Only ever a plain file inside the copy: a link could lead back into the person's folder
        const inside = relative(realpathSync(copy), realpathSync(file))
        if (!lstatSync(file).isFile() || inside.startsWith("..") || isAbsolute(inside)) continue
        const text = readFileSync(file, "utf8")
        // By line and column: the copy may be checked out with other line ends than the person's file (core.autocrlf)
        const at = text.split("\n").slice(0, m.line - 1).reduce((n, l) => n + l.length + 1, 0) + m.column
        if (text.slice(at, at + m.length) !== m.was) continue
        writeFileSync(file, text.slice(0, at) + m.to + text.slice(at + m.length))
        let result
        try {
          // Far slower than with nothing changed is the change being noticed (a loop that no longer ends)
          result = await test(slow * 5 + 30_000)
        } finally {
          writeFileSync(file, text)
        }
        if (result === "time") break
        tried++
        if (result === "fail") caught++
        else survivors.push({ file: m.file, line: m.line, was: m.was, to: m.to })
      }
      // Nothing tried is nothing known, never "clean"
      if (!tried) return { ...cant("none of the changes could be tried in the throwaway copy"), notTried: found.length }
      return { outcome: survivors.length ? "survivors" : "clean", survivors, tried, caught, notTried: found.length - tried, tests }
    })
  } finally {
    trees.end()
  }
}

/** The finding in words */
export function mutantsText(r) {
  if (r.outcome === "not checked") return `Changed-line check: not checked, ${r.why}.`
  if (r.outcome === "can't tell") return `Changed-line check: can't tell, ${r.why}.`
  const out = [`Changed-line check: ${r.tried} small wrong change${r.tried === 1 ? "" : "s"} to the changed lines, ${r.caught} noticed by the tests.`]
  if (r.survivors.length) {
    out.push("The tests still passed with:")
    for (const s of r.survivors.slice(0, MAX_SHOWN)) out.push(`- ${s.file}:${s.line} \`${visible(s.was)}\` changed to \`${visible(s.to)}\``)
    if (r.survivors.length > MAX_SHOWN) out.push(`- and ${r.survivors.length - MAX_SHOWN} more`)
    out.push("Some of these may be equivalent (a change that can't affect behaviour). This is a finding, not a verdict.")
  }
  if (r.notTried > 0) out.push(`${r.notTried} other place${r.notTried === 1 ? "" : "s"} weren't tried (at most ${MAX_TRIES}, within five minutes).`)
  return out.join("\n")
}
